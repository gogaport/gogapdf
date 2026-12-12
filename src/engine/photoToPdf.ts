import { PDFDocument, PDFFont, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { FontFamily, TextBlock } from '../types/editor';
import {
  createInpaintPatch,
  detectUnderline,
  hexToRgb,
  isVisuallyBold,
  measureVisualBoldness,
  rgbToHex,
  sampleBoxColors,
  type VisualBoldMetrics,
} from './backgroundPatch';
import {
  calibrateFontAndSpacing,
  ensureBrowserFontLoaded,
  loadFontBytes,
  resolveFontKey,
  type FontKey,
} from './fontManager';
import { groupBlocksIntoParagraphs } from './textGrouping';

export interface Point2D {
  /** Normalized 0..1 x coordinate */
  x: number;
  /** Normalized 0..1 y coordinate */
  y: number;
}

/** [topLeft, topRight, bottomRight, bottomLeft] in normalized 0..1 coordinates */
export type QuadCorners = [Point2D, Point2D, Point2D, Point2D];

export type PhotoPdfMode = 'digital' | 'clean-scan';

export interface PhotoPageDraft {
  id: string;
  fileName: string;
  canvas: HTMLCanvasElement;
  previewUrl: string;
  corners: QuadCorners;
  autoDetected: boolean;
}

export interface PhotoBuildProgress {
  pageIndex: number;
  totalPages: number;
  stage: 'warp' | 'enhance' | 'ocr-init' | 'ocr-lang' | 'ocr-run' | 'build';
  progress: number; // 0..1 overall
}

export interface PhotoBuildResult {
  pdfBytes: Uint8Array;
  fileName: string;
  /** Pre-populated editable OCR blocks when mode === 'clean-scan' */
  preloadedBlocks?: Record<number, TextBlock[]>;
  recognizedLinesCount: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function fullFrameCorners(): QuadCorners {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

/**
 * Load a photo file onto an HTMLCanvasElement, applying EXIF orientation automatically
 * and capping the longest side to `maxDim` so high-res smartphone photos stay fast and crisp.
 */
export async function loadPhotoToCanvas(
  file: File,
  maxDim = 2400
): Promise<HTMLCanvasElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      const scale = Math.min(1, maxDim / Math.max(1, bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas 2D unavailable');
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      return canvas;
    } catch {
      // Fall back to HTMLImageElement below
    }
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image'));
    el.src = dataUrl;
  });

  const scale = Math.min(1, maxDim / Math.max(1, img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

/**
 * Rotate a canvas by +90° or -90° cleanly.
 */
export function rotateCanvas90(
  src: HTMLCanvasElement,
  clockwise: boolean
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = src.height;
  out.height = src.width;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return src;
  ctx.save();
  if (clockwise) {
    ctx.translate(out.width, 0);
    ctx.rotate(Math.PI / 2);
  } else {
    ctx.translate(0, out.height);
    ctx.rotate(-Math.PI / 2);
  }
  ctx.drawImage(src, 0, 0);
  ctx.restore();
  return out;
}

/**
 * Automatically detect the 4 corners of a photographed white/light A4 sheet against a desk/surface.
 * Returns normalized 0..1 corners `[TL, TR, BR, BL]` and whether a distinct sheet contour was detected.
 * If the image is already a tightly cropped document/scan, returns the full frame cleanly.
 */
export function detectDocumentQuad(
  srcCanvas: HTMLCanvasElement
): { corners: QuadCorners; detected: boolean } {
  const fallback = { corners: fullFrameCorners(), detected: false };
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  if (sw < 40 || sh < 40) return fallback;

  // Work on a compact downscaled copy for instant (<25ms) computer vision
  const scale = Math.min(1, 320 / Math.max(sw, sh));
  const w = Math.max(32, Math.round(sw * scale));
  const h = Math.max(32, Math.round(sh * scale));

  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallback;
  ctx.drawImage(srcCanvas, 0, 0, w, h);

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(0, 0, w, h);
  } catch {
    return fallback;
  }
  const d = imgData.data;

  // Compute paper-ness score per pixel: bright & neutral (low chroma) scores highest
  const scores = new Uint8Array(w * h);
  const hist = new Int32Array(256);
  let borderBrightCount = 0;
  let borderTotal = 0;

  for (let y = 0; y < h; y++) {
    const isBorderY = y < 3 || y >= h - 3;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r = d[idx];
      const g = d[idx + 1];
      const b = d[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const sc = clamp(Math.round(lum - sat * 0.6), 0, 255);
      scores[y * w + x] = sc;
      hist[sc]++;

      if (isBorderY || x < 3 || x >= w - 3) {
        borderTotal++;
        if (sc >= 195) borderBrightCount++;
      }
    }
  }

  // If >82% of the outer border is already bright white paper, the photo is already cropped cleanly
  if (borderTotal > 0 && borderBrightCount / borderTotal > 0.82) {
    return fallback;
  }

  // Otsu threshold on paper-ness histogram to separate white sheet from darker/colored background
  const totalPx = w * h;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumB = 0;
  let wB = 0;
  // Accumulate dark background bins [0..39] BEFORE scanning candidate thresholds [40..234]!
  for (let i = 0; i < 40; i++) {
    wB += hist[i];
    sumB += i * hist[i];
  }
  let maxVar = -1;
  let thresh = 140;

  for (let t = 40; t < 235; t++) {
    wB += hist[t];
    sumB += t * hist[t];
    if (wB === 0) continue;
    const wF = totalPx - wB;
    if (wF === 0) break;
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      thresh = t;
    }
  }

  // Ensure meaningful contrast separation between paper and background
  const safeThresh = clamp(thresh, 95, 220);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < totalPx; i++) {
    mask[i] = scores[i] >= safeThresh ? 1 : 0;
  }

  // Morphological close (dilate x2 -> erode x2) to fill dark text blocks inside the sheet
  const morph = (src: Uint8Array, isDilate: boolean): Uint8Array => {
    const out = new Uint8Array(w * h);
    const target = isDilate ? 1 : 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (
          src[i] === target ||
          src[i - 1] === target ||
          src[i + 1] === target ||
          src[i - w] === target ||
          src[i + w] === target ||
          src[i - w - 1] === target ||
          src[i - w + 1] === target ||
          src[i + w - 1] === target ||
          src[i + w + 1] === target
        ) {
          out[i] = target;
        } else {
          out[i] = 1 - target;
        }
      }
    }
    return out;
  };

  let cleaned = morph(mask, true);
  cleaned = morph(cleaned, true);
  cleaned = morph(cleaned, false);
  cleaned = morph(cleaned, false);

  // Connected-component labeling to find the largest bright sheet region
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let bestPixels: number[] = [];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const start = y * w + x;
      if (!cleaned[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      const comp: number[] = [];

      while (head < tail) {
        const cur = queue[head++];
        comp.push(cur);
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx > 0 && cleaned[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (cx + 1 < w && cleaned[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (cy > 0 && cleaned[cur - w] && !visited[cur - w]) {
          visited[cur - w] = 1;
          queue[tail++] = cur - w;
        }
        if (cy + 1 < h && cleaned[cur + w] && !visited[cur + w]) {
          visited[cur + w] = 1;
          queue[tail++] = cur + w;
        }
      }

      if (comp.length > bestPixels.length) {
        bestPixels = comp;
      }
    }
  }

  const areaRatio = bestPixels.length / totalPx;
  if (areaRatio < 0.16 || areaRatio > 0.94) {
    return fallback;
  }

  // Find the 4 extreme corners of the detected sheet component via diagonal projections
  let tlX = w, tlY = h, minSum = Infinity;
  let brX = 0, brY = 0, maxSum = -Infinity;
  let trX = 0, trY = h, maxDiff = -Infinity;
  let blX = w, blY = 0, minDiff = Infinity;

  for (let i = 0; i < bestPixels.length; i++) {
    const p = bestPixels[i];
    const x = p % w;
    const y = (p - x) / w;
    const sum = x + y;
    const diff = x - y;
    if (sum < minSum) {
      minSum = sum;
      tlX = x;
      tlY = y;
    }
    if (sum > maxSum) {
      maxSum = sum;
      brX = x;
      brY = y;
    }
    if (diff > maxDiff) {
      maxDiff = diff;
      trX = x;
      trY = y;
    }
    if (diff < minDiff) {
      minDiff = diff;
      blX = x;
      blY = y;
    }
  }

  const corners: QuadCorners = [
    { x: clamp(tlX / (w - 1), 0, 1), y: clamp(tlY / (h - 1), 0, 1) },
    { x: clamp(trX / (w - 1), 0, 1), y: clamp(trY / (h - 1), 0, 1) },
    { x: clamp(brX / (w - 1), 0, 1), y: clamp(brY / (h - 1), 0, 1) },
    { x: clamp(blX / (w - 1), 0, 1), y: clamp(blY / (h - 1), 0, 1) },
  ];

  // Validate convexity and minimum edge sizes
  const cross = (a: Point2D, b: Point2D, c: Point2D) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    if (cross(a, b, c) <= 0.005) return fallback;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.2) return fallback;
  }

  // Shoelace area check
  let quadArea = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    quadArea += a.x * b.y - b.x * a.y;
  }
  quadArea = Math.abs(quadArea) / 2;
  if (quadArea < 0.16) return fallback;

  // Slightly inset corners (0.55%) toward the quad centroid so the perspective warp
  // stays cleanly inside the white paper and never pulls in a dark 1-2px desk hairline!
  const cx = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
  const cy = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
  const inset = 0.0055;
  const cleanCorners: QuadCorners = [
    { x: corners[0].x + (cx - corners[0].x) * inset, y: corners[0].y + (cy - corners[0].y) * inset },
    { x: corners[1].x + (cx - corners[1].x) * inset, y: corners[1].y + (cy - corners[1].y) * inset },
    { x: corners[2].x + (cx - corners[2].x) * inset, y: corners[2].y + (cy - corners[2].y) * inset },
    { x: corners[3].x + (cx - corners[3].x) * inset, y: corners[3].y + (cy - corners[3].y) * inset },
  ];

  return { corners: cleanCorners, detected: true };
}

/**
 * Solve 8x8 linear system Ax = b via Gaussian elimination with partial pivoting
 * to compute exact projective homography mapping 4 destination corners -> 4 source corners.
 */
function computeHomography(
  dstPts: Array<[number, number]>,
  srcPts: Array<[number, number]>
): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const [x, y] = dstPts[i];
    const [u, v] = srcPts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(A[r][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) return null;
    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow], A[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }

    const pivot = A[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = A[r][col] / pivot;
      for (let c = col; c < n; c++) {
        A[r][c] -= factor * A[col][c];
      }
      b[r] -= factor * b[col];
    }
  }

  const h = new Array<number>(9).fill(0);
  h[8] = 1;
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let c = r + 1; c < n; c++) {
      sum -= A[r][c] * h[c];
    }
    h[r] = sum / A[r][r];
  }
  return h;
}

/**
 * Perspective-warp the selected 4-corner sheet region onto a crisp upright A4 canvas
 * (~200 DPI: 1654×2339 portrait or 2339×1654 landscape) using bilinear interpolation.
 */
export function warpPerspectiveToA4(
  srcCanvas: HTMLCanvasElement,
  corners: QuadCorners
): { canvas: HTMLCanvasElement; isLandscape: boolean } {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;

  const srcPts: Array<[number, number]> = corners.map((p) => [
    p.x * (sw - 1),
    p.y * (sh - 1),
  ]);

  // Estimate real sheet aspect ratio from average horizontal vs vertical edge lengths
  const topW = Math.hypot(srcPts[1][0] - srcPts[0][0], srcPts[1][1] - srcPts[0][1]);
  const botW = Math.hypot(srcPts[2][0] - srcPts[3][0], srcPts[2][1] - srcPts[3][1]);
  const leftH = Math.hypot(srcPts[3][0] - srcPts[0][0], srcPts[3][1] - srcPts[0][1]);
  const rightH = Math.hypot(srcPts[2][0] - srcPts[1][0], srcPts[2][1] - srcPts[1][1]);
  const avgW = (topW + botW) / 2;
  const avgH = (leftH + rightH) / 2;
  const isLandscape = avgW > avgH * 1.08;

  // Standard A4 @ 200 DPI (exact 1 : sqrt(2) aspect ratio)
  const outW = isLandscape ? 2339 : 1654;
  const outH = isLandscape ? 1654 : 2339;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx || !srcCtx) return { canvas: srcCanvas, isLandscape };

  // Fast path if corners are practically the full frame
  const isFullFrame =
    corners[0].x <= 0.005 &&
    corners[0].y <= 0.005 &&
    corners[1].x >= 0.995 &&
    corners[1].y <= 0.005 &&
    corners[2].x >= 0.995 &&
    corners[2].y >= 0.995 &&
    corners[3].x <= 0.005 &&
    corners[3].y >= 0.995;

  if (isFullFrame) {
    outCtx.fillStyle = '#ffffff';
    outCtx.fillRect(0, 0, outW, outH);
    outCtx.drawImage(srcCanvas, 0, 0, outW, outH);
    return { canvas: outCanvas, isLandscape };
  }

  const dstPts: Array<[number, number]> = [
    [0, 0],
    [outW - 1, 0],
    [outW - 1, outH - 1],
    [0, outH - 1],
  ];
  const H = computeHomography(dstPts, srcPts);
  if (!H) {
    outCtx.drawImage(srcCanvas, 0, 0, outW, outH);
    return { canvas: outCanvas, isLandscape };
  }

  const srcData = srcCtx.getImageData(0, 0, sw, sh).data;
  const outImg = outCtx.createImageData(outW, outH);
  const dstData = outImg.data;

  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;
  const maxSx = sw - 1;
  const maxSy = sh - 1;

  for (let y = 0; y < outH; y++) {
    const numXBase = h1 * y + h2;
    const numYBase = h4 * y + h5;
    const denBase = h7 * y + h8;
    const rowOff = y * outW;

    for (let x = 0; x < outW; x++) {
      const wInv = 1 / (h6 * x + denBase);
      const sx = (h0 * x + numXBase) * wInv;
      const sy = (h3 * x + numYBase) * wInv;

      const dIdx = (rowOff + x) * 4;
      if (sx < 0 || sy < 0 || sx > maxSx || sy > maxSy) {
        dstData[dIdx] = 255;
        dstData[dIdx + 1] = 255;
        dstData[dIdx + 2] = 255;
        dstData[dIdx + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(maxSx, x0 + 1);
      const y1 = Math.min(maxSy, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;

      dstData[dIdx] =
        srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      dstData[dIdx + 1] =
        srcData[i00 + 1] * w00 +
        srcData[i10 + 1] * w10 +
        srcData[i01 + 1] * w01 +
        srcData[i11 + 1] * w11;
      dstData[dIdx + 2] =
        srcData[i00 + 2] * w00 +
        srcData[i10 + 2] * w10 +
        srcData[i01 + 2] * w01 +
        srcData[i11 + 2] * w11;
      dstData[dIdx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return { canvas: outCanvas, isLandscape };
}

/**
 * Adaptive local illumination normalization & shadow removal:
 * Removes uneven phone-camera lighting, warm/cool white-balance tint, and gray paper shadows
 * while keeping crisp true-color text, blue stamps, logos, and signatures intact!
 * Returns both a pure-white true-color canvas AND a high-contrast OCR-tuned canvas.
 */
export function enhanceDocumentImage(
  warpedCanvas: HTMLCanvasElement
): { cleanColorCanvas: HTMLCanvasElement; ocrCanvas: HTMLCanvasElement } {
  const w = warpedCanvas.width;
  const h = warpedCanvas.height;
  const srcCtx = warpedCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) {
    return { cleanColorCanvas: warpedCanvas, ocrCanvas: warpedCanvas };
  }

  // 1. Estimate smooth local paper illumination on a 1/14 downscaled grid using max-filter (morphological dilation)
  // so dark ink text & QR modules never pull down paper brightness while paper shadows & folds smooth out cleanly!
  const bw = Math.max(28, Math.round(w / 14));
  const bh = Math.max(28, Math.round(h / 14));
  const bgSmall = document.createElement('canvas');
  bgSmall.width = bw;
  bgSmall.height = bh;
  const bgSmallCtx = bgSmall.getContext('2d', { willReadFrequently: true })!;
  bgSmallCtx.drawImage(warpedCanvas, 0, 0, bw, bh);
  const smallImg = bgSmallCtx.getImageData(0, 0, bw, bh);
  const sd = smallImg.data;

  // 3x3 max filter x2 passes -> removes text strokes & QR modules while preserving local shadow gradients
  const dilatePass = (input: Uint8ClampedArray): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(input.length);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        let mr = 0, mg = 0, mb = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = clamp(y + dy, 0, bh - 1);
          for (let dx = -1; dx <= 1; dx++) {
            const nx = clamp(x + dx, 0, bw - 1);
            const idx = (ny * bw + nx) * 4;
            if (input[idx] > mr) mr = input[idx];
            if (input[idx + 1] > mg) mg = input[idx + 1];
            if (input[idx + 2] > mb) mb = input[idx + 2];
          }
        }
        const oi = (y * bw + x) * 4;
        out[oi] = mr;
        out[oi + 1] = mg;
        out[oi + 2] = mb;
        out[oi + 3] = 255;
      }
    }
    return out;
  };

  // Smooth 5x5 box blur pass so illumination transitions seamlessly without blotching along creases
  const blurPass = (input: Uint8ClampedArray): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(input.length);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        let sr = 0, sg = 0, sb = 0, cnt = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = clamp(y + dy, 0, bh - 1);
          for (let dx = -2; dx <= 2; dx++) {
            const nx = clamp(x + dx, 0, bw - 1);
            const idx = (ny * bw + nx) * 4;
            sr += input[idx];
            sg += input[idx + 1];
            sb += input[idx + 2];
            cnt++;
          }
        }
        const oi = (y * bw + x) * 4;
        out[oi] = Math.round(sr / cnt);
        out[oi + 1] = Math.round(sg / cnt);
        out[oi + 2] = Math.round(sb / cnt);
        out[oi + 3] = 255;
      }
    }
    return out;
  };

  let bgData = dilatePass(sd);
  bgData = dilatePass(bgData);
  bgData = blurPass(bgData);
  bgData = blurPass(bgData);
  smallImg.data.set(bgData);
  bgSmallCtx.putImageData(smallImg, 0, 0);

  // Upscale smooth illumination map back to full A4 resolution
  const bgFull = document.createElement('canvas');
  bgFull.width = w;
  bgFull.height = h;
  const bgFullCtx = bgFull.getContext('2d', { willReadFrequently: true })!;
  bgFullCtx.imageSmoothingEnabled = true;
  bgFullCtx.imageSmoothingQuality = 'high';
  bgFullCtx.drawImage(bgSmall, 0, 0, w, h);

  const srcPixels = srcCtx.getImageData(0, 0, w, h).data;
  const bgPixels = bgFullCtx.getImageData(0, 0, w, h).data;

  const cleanColorCanvas = document.createElement('canvas');
  cleanColorCanvas.width = w;
  cleanColorCanvas.height = h;
  const cleanCtx = cleanColorCanvas.getContext('2d', { willReadFrequently: true })!;
  const cleanImg = cleanCtx.createImageData(w, h);
  const cd = cleanImg.data;

  const ocrCanvas = document.createElement('canvas');
  ocrCanvas.width = w;
  ocrCanvas.height = h;
  const ocrCtx = ocrCanvas.getContext('2d', { willReadFrequently: true })!;
  const ocrImg = ocrCtx.createImageData(w, h);
  const od = ocrImg.data;

  const len = w * h * 4;
  for (let i = 0; i < len; i += 4) {
    const bgR = Math.max(40, bgPixels[i]);
    const bgG = Math.max(40, bgPixels[i + 1]);
    const bgB = Math.max(40, bgPixels[i + 2]);

    // Illumination-normalized RGB (white paper -> ~255, shadows & fold gradients removed, colors preserved)
    let nr = (srcPixels[i] / bgR) * 255;
    let ng = (srcPixels[i + 1] / bgG) * 255;
    let nb = (srcPixels[i + 2] / bgB) * 255;

    // Gentle paper-white snap & dark-ink contrast stretch (preserve light-gray links & captions!)
    const minC = Math.min(nr, ng, nb);
    const maxC = Math.max(nr, ng, nb);
    if (minC > 232 && maxC - minC < 22) {
      nr = 255;
      ng = 255;
      nb = 255;
    } else {
      nr = clamp(((nr - 16) / 220) * 255, 0, 255);
      ng = clamp(((ng - 16) / 220) * 255, 0, 255);
      nb = clamp(((nb - 16) / 220) * 255, 0, 255);
    }

    cd[i] = nr;
    cd[i + 1] = ng;
    cd[i + 2] = nb;
    cd[i + 3] = 255;

    // OCR canvas: balanced anti-aliased grayscale (sharp dark ink + readable light-gray links!)
    const gray = 0.299 * nr + 0.587 * ng + 0.114 * nb;
    const boosted =
      gray >= 230
        ? 255
        : Math.round(Math.pow(clamp((gray - 48) / 182, 0, 1), 1.48) * 255);
    od[i] = boosted;
    od[i + 1] = boosted;
    od[i + 2] = boosted;
    od[i + 3] = 255;
  }

  cleanCtx.putImageData(cleanImg, 0, 0);
  ocrCtx.putImageData(ocrImg, 0, 0);

  // Clean outer 10px (~3.5pt / 1.2mm) paper edge frame so residual dark desk hairlines
  // along the perspective crop boundary never create phantom `|` OCR blocks or gray borders
  const trimPx = Math.min(10, Math.floor(Math.min(w, h) * 0.008));
  if (trimPx > 0) {
    for (const targetCtx of [cleanCtx, ocrCtx]) {
      targetCtx.fillStyle = '#ffffff';
      targetCtx.fillRect(0, 0, w, trimPx);
      targetCtx.fillRect(0, h - trimPx, w, trimPx);
      targetCtx.fillRect(0, 0, trimPx, h);
      targetCtx.fillRect(w - trimPx, 0, trimPx, h);
    }
  }

  return { cleanColorCanvas, ocrCanvas };
}

interface VectorRule {
  orientation: 'h' | 'v';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
  color: string;
  /** Exact traced pixel path(s) on the warped sheet for clean curved-line erasure from ocrCanvas */
  tracesPx: Array<Array<{ x: number; y: number }>>;
}

interface ExtractedGraphic {
  x: number;
  y: number;
  width: number;
  height: number;
  pngBytes: Uint8Array;
  bboxPx: { x0: number; y0: number; x1: number; y1: number };
}

interface DetectedRulesResult {
  rules: VectorRule[];
  rawMask: Uint8Array;
  lineConsumed: Uint8Array;
  gw: number;
  gh: number;
}

/**
 * Detect continuous horizontal and vertical vector rules (table borders, box frames, dividers,
 * signature lines) BEFORE running OCR using a slope-tolerant curved-line follower:
 *  - Tracks gently bent/folded paper lines end-to-end without breaking at creases!
 *  - Erases the EXACT curved trace on ocrCanvas so zero line fragments trigger OCR hallucinations.
 *  - Straightens each rule to exact horizontal/vertical PDF vectors and snaps nearby H/V endpoints
 *    into crisp 90° closed rectangles & table intersections!
 */
function detectVectorRules(
  cleanCanvas: HTMLCanvasElement,
  pxToPt: number
): DetectedRulesResult {
  const w = cleanCanvas.width;
  const h = cleanCanvas.height;
  const gw = Math.floor(w / 2);
  const gh = Math.floor(h / 2);
  const rawMask = new Uint8Array(gw * gh);
  const lineConsumed = new Uint8Array(gw * gh);
  const ctx = cleanCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { rules: [], rawMask, lineConsumed, gw, gh };

  const imgData = ctx.getImageData(0, 0, w, h).data;
  const borderMargin = 6;

  for (let gy = borderMargin; gy < gh - borderMargin; gy++) {
    const sy = gy * 2;
    for (let gx = borderMargin; gx < gw - borderMargin; gx++) {
      const sx = gx * 2;
      const idx = (sy * w + sx) * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      // Pixel is ink/graphic if meaningfully darker or more colored than white paper
      if (r < 218 || g < 218 || b < 218) {
        rawMask[gy * gw + gx] = 1;
      }
    }
  }

  const isNeutralRuleColor = (hex: string): boolean => {
    const { r, g, b } = hexToRgb(hex);
    return Math.max(r, g, b) - Math.min(r, g, b) < 55;
  };

  const sampleTraceColor = (pts: Array<{ x: number; y: number }>): string => {
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const step = Math.max(1, Math.floor(pts.length / 20));
    for (let i = 0; i < pts.length; i += step) {
      const px = clamp(Math.round(pts[i].x), 0, w - 1);
      const py = clamp(Math.round(pts[i].y), 0, h - 1);
      const idx = (py * w + px) * 4;
      if (imgData[idx] < 222 || imgData[idx + 1] < 222 || imgData[idx + 2] < 222) {
        rs.push(imgData[idx]);
        gs.push(imgData[idx + 1]);
        bs.push(imgData[idx + 2]);
      }
    }
    if (rs.length === 0) return '#374151';
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = Math.floor(rs.length / 2);
    return rgbToHex(rs[mid], gs[mid], bs[mid]);
  };

  // --- 1. HORIZONTAL CURVED-LINE FOLLOWER ---
  // Candidate horizontal rule pixel: ink pixel whose vertical ink run thickness is thin (1..5 grid cells)
  const hCand = new Uint8Array(gw * gh);
  const hThick = new Uint8Array(gw * gh);
  for (let gx = borderMargin; gx < gw - borderMargin; gx++) {
    let gy = borderMargin;
    while (gy < gh - borderMargin) {
      if (!rawMask[gy * gw + gx]) {
        gy++;
        continue;
      }
      const start = gy;
      while (gy < gh - borderMargin && rawMask[gy * gw + gx]) gy++;
      const thick = gy - start;
      if (thick >= 1 && thick <= 5) {
        const midY = Math.floor((start + gy - 1) / 2);
        hCand[midY * gw + gx] = 1;
        hThick[midY * gw + gx] = thick;
      }
    }
  }

  const hVisited = new Uint8Array(gw * gh);
  const minHorizSpan = Math.max(62, Math.round(gw * 0.085));
  const rawHRules: VectorRule[] = [];

  for (let gy = borderMargin; gy < gh - borderMargin; gy++) {
    for (let gx = borderMargin; gx < gw - borderMargin; gx++) {
      if (!hCand[gy * gw + gx] || hVisited[gy * gw + gx]) continue;

      const trace: Array<{ gx: number; gy: number; thick: number }> = [
        { gx, gy, thick: hThick[gy * gw + gx] || 1 },
      ];
      hVisited[gy * gw + gx] = 1;
      let curY = gy;
      let gap = 0;

      for (let nx = gx + 1; nx < gw - borderMargin; nx++) {
        let foundY = -1;
        const deltas = gap === 0 ? [0, -1, 1] : [0, -1, 1, -2, 2];
        for (const dy of deltas) {
          const ty = curY + dy;
          if (ty >= borderMargin && ty < gh - borderMargin && hCand[ty * gw + nx]) {
            foundY = ty;
            break;
          }
        }
        if (foundY !== -1) {
          curY = foundY;
          gap = 0;
          trace.push({ gx: nx, gy: curY, thick: hThick[curY * gw + nx] || 1 });
          for (let my = Math.max(0, curY - 2); my <= Math.min(gh - 1, curY + 2); my++) {
            hVisited[my * gw + nx] = 1;
          }
        } else {
          gap++;
          if (gap > 3) break;
        }
      }

      if (trace.length < minHorizSpan * 0.7) continue;
      const startX = trace[0].gx;
      const endX = trace[trace.length - 1].gx;
      const span = endX - startX;
      if (span < minHorizSpan) continue;

      // Verify gentle curvature & reject text underlines / text x-height slices:
      // a text underline has letters directly in rows [p.gy-6 .. p.gy-2] (>50% of columns have ink!),
      // whereas a genuine divider / table border has a clean white padding gap above AND below!
      let minY = gh;
      let maxY = 0;
      let aboveBandInk = 0;
      let belowBandInk = 0;
      for (const p of trace) {
        if (p.gy < minY) minY = p.gy;
        if (p.gy > maxY) maxY = p.gy;
        let hasAbove = false;
        for (let dy = 3; dy <= 6; dy++) {
          const ay = p.gy - dy;
          if (ay >= 0 && rawMask[ay * gw + p.gx]) {
            hasAbove = true;
            break;
          }
        }
        let hasBelow = false;
        for (let dy = 3; dy <= 6; dy++) {
          const by = p.gy + dy;
          if (by < gh && rawMask[by * gw + p.gx]) {
            hasBelow = true;
            break;
          }
        }
        if (hasAbove) aboveBandInk++;
        if (hasBelow) belowBandInk++;
      }
      if (maxY - minY > Math.max(18, span * 0.065)) continue;
      if (aboveBandInk / trace.length > 0.28 || belowBandInk / trace.length > 0.28) continue;

      const tracePx = trace.map((p) => ({ x: p.gx * 2, y: p.gy * 2 }));
      const ruleColor = sampleTraceColor(tracePx);
      if (!isNeutralRuleColor(ruleColor)) continue;

      const ys = trace.map((p) => p.gy).sort((a, b) => a - b);
      const medY = ys[Math.floor(ys.length / 2)];
      const thicks = trace.map((p) => p.thick).sort((a, b) => a - b);
      const medThick = thicks[Math.floor(thicks.length / 2)] || 1;

      rawHRules.push({
        orientation: 'h',
        x1: startX * 2 * pxToPt,
        y1: medY * 2 * pxToPt,
        x2: endX * 2 * pxToPt,
        y2: medY * 2 * pxToPt,
        thickness: clamp(medThick * 2 * pxToPt, 0.55, 2.0),
        color: ruleColor,
        tracesPx: [tracePx],
      });

      for (const p of trace) {
        for (let my = Math.max(0, p.gy - 3); my <= Math.min(gh - 1, p.gy + 3); my++) {
          lineConsumed[my * gw + p.gx] = 1;
        }
      }
    }
  }

  // Merge collinear horizontal rules broken by a brief crease highlight or shadow gap
  rawHRules.sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
  const mergedHRules: VectorRule[] = [];
  for (const r of rawHRules) {
    const match = mergedHRules.find(
      (m) =>
        Math.abs(m.y1 - r.y1) <= 12 &&
        r.x1 <= m.x2 + 42 &&
        r.x2 >= m.x1 - 42
    );
    if (match) {
      const w1 = Math.max(1, match.x2 - match.x1);
      const w2 = Math.max(1, r.x2 - r.x1);
      const avgY = (match.y1 * w1 + r.y1 * w2) / (w1 + w2);
      match.x1 = Math.min(match.x1, r.x1);
      match.x2 = Math.max(match.x2, r.x2);
      match.y1 = avgY;
      match.y2 = avgY;
      match.thickness = Math.max(match.thickness, r.thickness);
      match.tracesPx.push(...r.tracesPx);
    } else {
      mergedHRules.push({ ...r, tracesPx: [...r.tracesPx] });
    }
  }

  // --- 2. VERTICAL CURVED-LINE FOLLOWER ---
  const vCand = new Uint8Array(gw * gh);
  const vThick = new Uint8Array(gw * gh);
  for (let gy = borderMargin; gy < gh - borderMargin; gy++) {
    let gx = borderMargin;
    while (gx < gw - borderMargin) {
      if (!rawMask[gy * gw + gx]) {
        gx++;
        continue;
      }
      const start = gx;
      while (gx < gw - borderMargin && rawMask[gy * gw + gx]) gx++;
      const thick = gx - start;
      if (thick >= 1 && thick <= 5) {
        const midX = Math.floor((start + gx - 1) / 2);
        vCand[gy * gw + midX] = 1;
        vThick[gy * gw + midX] = thick;
      }
    }
  }

  const vVisited = new Uint8Array(gw * gh);
  const minVertSpan = Math.max(52, Math.round(gh * 0.055));
  const rawVRules: VectorRule[] = [];

  for (let gx = borderMargin; gx < gw - borderMargin; gx++) {
    for (let gy = borderMargin; gy < gh - borderMargin; gy++) {
      if (!vCand[gy * gw + gx] || vVisited[gy * gw + gx]) continue;

      const trace: Array<{ gx: number; gy: number; thick: number }> = [
        { gx, gy, thick: vThick[gy * gw + gx] || 1 },
      ];
      vVisited[gy * gw + gx] = 1;
      let curX = gx;
      let gap = 0;

      for (let ny = gy + 1; ny < gh - borderMargin; ny++) {
        let foundX = -1;
        const deltas = gap === 0 ? [0, -1, 1] : [0, -1, 1, -2, 2];
        for (const dx of deltas) {
          const tx = curX + dx;
          if (tx >= borderMargin && tx < gw - borderMargin && vCand[ny * gw + tx]) {
            foundX = tx;
            break;
          }
        }
        if (foundX !== -1) {
          curX = foundX;
          gap = 0;
          trace.push({ gx: curX, gy: ny, thick: vThick[ny * gw + curX] || 1 });
          for (let mx = Math.max(0, curX - 2); mx <= Math.min(gw - 1, curX + 2); mx++) {
            vVisited[ny * gw + mx] = 1;
          }
        } else {
          gap++;
          if (gap > 3) break;
        }
      }

      if (trace.length < minVertSpan * 0.7) continue;
      const startY = trace[0].gy;
      const endY = trace[trace.length - 1].gy;
      const span = endY - startY;
      if (span < minVertSpan) continue;

      let minX = gw;
      let maxX = 0;
      let leftInk = 0;
      let rightInk = 0;
      for (const p of trace) {
        if (p.gx < minX) minX = p.gx;
        if (p.gx > maxX) maxX = p.gx;
        const lx = Math.max(0, p.gx - 4);
        const rx = Math.min(gw - 1, p.gx + 4);
        if (rawMask[p.gy * gw + lx]) leftInk++;
        if (rawMask[p.gy * gw + rx]) rightInk++;
      }
      if (maxX - minX > Math.max(16, span * 0.065)) continue;
      if (leftInk / trace.length > 0.34 || rightInk / trace.length > 0.34) continue;

      const tracePx = trace.map((p) => ({ x: p.gx * 2, y: p.gy * 2 }));
      const ruleColor = sampleTraceColor(tracePx);
      if (!isNeutralRuleColor(ruleColor)) continue;

      const xs = trace.map((p) => p.gx).sort((a, b) => a - b);
      const medX = xs[Math.floor(xs.length / 2)];
      const thicks = trace.map((p) => p.thick).sort((a, b) => a - b);
      const medThick = thicks[Math.floor(thicks.length / 2)] || 1;

      rawVRules.push({
        orientation: 'v',
        x1: medX * 2 * pxToPt,
        y1: startY * 2 * pxToPt,
        x2: medX * 2 * pxToPt,
        y2: endY * 2 * pxToPt,
        thickness: clamp(medThick * 2 * pxToPt, 0.55, 2.0),
        color: ruleColor,
        tracesPx: [tracePx],
      });

      for (const p of trace) {
        for (let mx = Math.max(0, p.gx - 3); mx <= Math.min(gw - 1, p.gx + 3); mx++) {
          lineConsumed[p.gy * gw + mx] = 1;
        }
      }
    }
  }

  rawVRules.sort((a, b) => a.x1 - b.x1 || a.y1 - b.y1);
  const mergedVRules: VectorRule[] = [];
  for (const r of rawVRules) {
    const match = mergedVRules.find(
      (m) =>
        Math.abs(m.x1 - r.x1) <= 10 &&
        r.y1 <= m.y2 + 32 &&
        r.y2 >= m.y1 - 32
    );
    if (match) {
      const h1 = Math.max(1, match.y2 - match.y1);
      const h2 = Math.max(1, r.y2 - r.y1);
      const avgX = (match.x1 * h1 + r.x1 * h2) / (h1 + h2);
      match.x1 = avgX;
      match.x2 = avgX;
      match.y1 = Math.min(match.y1, r.y1);
      match.y2 = Math.max(match.y2, r.y2);
      match.thickness = Math.max(match.thickness, r.thickness);
      match.tracesPx.push(...r.tracesPx);
    } else {
      mergedVRules.push({ ...r, tracesPx: [...r.tracesPx] });
    }
  }

  // --- 3. ARCHITECTURAL 90° CORNER SNAPPING ---
  // Snap nearby horizontal & vertical rule endpoints so boxes & tables have crisp closed 90° corners!
  const snapDistPt = 16;
  for (const hr of mergedHRules) {
    for (const vr of mergedVRules) {
      if (hr.y1 >= vr.y1 - snapDistPt && hr.y1 <= vr.y2 + snapDistPt) {
        if (Math.abs(hr.x1 - vr.x1) <= snapDistPt) {
          hr.x1 = vr.x1;
          if (Math.abs(hr.y1 - vr.y1) <= snapDistPt) vr.y1 = hr.y1;
          if (Math.abs(hr.y1 - vr.y2) <= snapDistPt) vr.y2 = hr.y1;
        }
        if (Math.abs(hr.x2 - vr.x1) <= snapDistPt) {
          hr.x2 = vr.x1;
          if (Math.abs(hr.y1 - vr.y1) <= snapDistPt) vr.y1 = hr.y1;
          if (Math.abs(hr.y1 - vr.y2) <= snapDistPt) vr.y2 = hr.y1;
        }
      }
    }
  }

  // Filter out tiny stray disconnected horizontal flecks (< 60pt) that aren't part of a box/table
  const finalHRules = mergedHRules.filter((hr) => {
    const len = hr.x2 - hr.x1;
    if (len >= 60) return true;
    return mergedVRules.some(
      (vr) =>
        (Math.abs(hr.x1 - vr.x1) <= 2 || Math.abs(hr.x2 - vr.x1) <= 2) &&
        hr.y1 >= vr.y1 - 2 &&
        hr.y1 <= vr.y2 + 2
    );
  });

  return {
    rules: [...finalHRules, ...mergedVRules],
    rawMask,
    lineConsumed,
    gw,
    gh,
  };
}

/**
 * Paint pure white along the EXACT traced curved rule paths on the OCR-only canvas
 * BEFORE running Tesseract so folded/curved table borders & dividers never trigger
 * OCR hallucinations (like `- HOHO OHHHEHH`) or corrupt adjacent text boxes!
 */
function eraseRulesFromOcrCanvas(
  ocrCanvas: HTMLCanvasElement,
  rules: VectorRule[],
  renderScale: number
): void {
  if (rules.length === 0) return;
  const ctx = ocrCanvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const rule of rules) {
    ctx.lineWidth = Math.max(10, rule.thickness * renderScale + 7);
    for (const trace of rule.tracesPx) {
      if (trace.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(trace[0].x, trace[0].y);
      // Subsample every 3rd point for smooth fast erasing along the exact curved line
      for (let i = 3; i < trace.length; i += 3) {
        ctx.lineTo(trace[i].x, trace[i].y);
      }
      const last = trace[trace.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Detect QR codes, 2D matrices, 1D barcodes, and compact enclosed logos (like circular emblems)
 * BEFORE running Tesseract OCR! Masking them out of `ocrCanvas` prevents Tesseract from shredding
 * QR codes into gibberish text while preserving them as razor-sharp, 100% scannable PDF graphics.
 */
async function detectPreOcrGraphics(
  cleanCanvas: HTMLCanvasElement,
  pxToPt: number,
  detectedRules: DetectedRulesResult
): Promise<ExtractedGraphic[]> {
  const w = cleanCanvas.width;
  const h = cleanCanvas.height;
  const { rawMask, lineConsumed, gw, gh } = detectedRules;
  if (gw < 20 || gh < 20) return [];

  const noRuleMask = new Uint8Array(gw * gh);
  for (let i = 0; i < gw * gh; i++) {
    noRuleMask[i] = rawMask[i] && !lineConsumed[i] ? 1 : 0;
  }

  const claimed = new Uint8Array(gw * gh);
  const candidates: Array<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    isQrOrBarcode: boolean;
  }> = [];

  const dilateGrid = (src: Uint8Array, radius: number): Uint8Array => {
    const tmp = new Uint8Array(gw * gh);
    const out = new Uint8Array(gw * gh);
    // Separable horizontal + vertical dilation -> O(N) fast!
    for (let y = 0; y < gh; y++) {
      const off = y * gw;
      let run = 0;
      for (let x = 0; x < gw; x++) {
        if (src[off + x]) run = radius + 1;
        if (run > 0) {
          tmp[off + x] = 1;
          run--;
        }
      }
      run = 0;
      for (let x = gw - 1; x >= 0; x--) {
        if (src[off + x]) run = radius + 1;
        if (run > 0) {
          tmp[off + x] = 1;
          run--;
        }
      }
    }
    for (let x = 0; x < gw; x++) {
      let run = 0;
      for (let y = 0; y < gh; y++) {
        if (tmp[y * gw + x]) run = radius + 1;
        if (run > 0) {
          out[y * gw + x] = 1;
          run--;
        }
      }
      run = 0;
      for (let y = gh - 1; y >= 0; y--) {
        if (tmp[y * gw + x]) run = radius + 1;
        if (run > 0) {
          out[y * gw + x] = 1;
          run--;
        }
      }
    }
    return out;
  };

  const inspectBoxMetrics = (minX: number, minY: number, maxX: number, maxY: number) => {
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    let inkCount = 0;
    let totalHTrans = 0;
    let maxBlankRows = 0;
    let curBlank = 0;
    let topEdgeInk = 0;
    let botEdgeInk = 0;
    let leftEdgeInk = 0;
    let rightEdgeInk = 0;
    let centerInk = 0;

    const topBand = minY + Math.max(1, Math.floor(bh * 0.2));
    const botBand = maxY - Math.max(1, Math.floor(bh * 0.2));
    const leftBand = minX + Math.max(1, Math.floor(bw * 0.2));
    const rightBand = maxX - Math.max(1, Math.floor(bw * 0.2));
    const cX0 = minX + Math.floor(bw * 0.28);
    const cX1 = maxX - Math.floor(bw * 0.28);
    const cY0 = minY + Math.floor(bh * 0.28);
    const cY1 = maxY - Math.floor(bh * 0.28);

    for (let y = minY; y <= maxY; y++) {
      let rowInk = 0;
      let prev = 0;
      let rowTrans = 0;
      const off = y * gw;
      for (let x = minX; x <= maxX; x++) {
        const v = noRuleMask[off + x];
        if (v) {
          rowInk++;
          inkCount++;
          if (y <= topBand) topEdgeInk++;
          if (y >= botBand) botEdgeInk++;
          if (x <= leftBand) leftEdgeInk++;
          if (x >= rightBand) rightEdgeInk++;
          if (x >= cX0 && x <= cX1 && y >= cY0 && y <= cY1) centerInk++;
        }
        if (v !== prev) {
          rowTrans++;
          prev = v;
        }
      }
      totalHTrans += rowTrans;
      if (rowInk === 0) {
        curBlank++;
        if (curBlank > maxBlankRows) maxBlankRows = curBlank;
      } else {
        curBlank = 0;
      }
    }

    let totalVTrans = 0;
    let inkCols = 0;
    let fullBarCols = 0;
    for (let x = minX; x <= maxX; x++) {
      let prev = 0;
      let colTrans = 0;
      let colInk = 0;
      for (let y = minY; y <= maxY; y++) {
        const v = noRuleMask[y * gw + x];
        if (v) colInk++;
        if (v !== prev) {
          colTrans++;
          prev = v;
        }
      }
      if (colInk > 0) {
        inkCols++;
        if (colInk >= bh * 0.72 && colTrans <= 4) fullBarCols++;
      }
      totalVTrans += colTrans;
    }

    return {
      inkCount,
      inkDensity: inkCount / Math.max(1, bw * bh),
      avgHTrans: totalHTrans / Math.max(1, bh),
      avgVTrans: totalVTrans / Math.max(1, bw),
      maxBlankRows,
      hasAll4Borders: topEdgeInk >= 4 && botEdgeInk >= 4 && leftEdgeInk >= 4 && rightEdgeInk >= 4,
      centerInk,
      fullHeightBarRatio: inkCols > 0 ? fullBarCols / inkCols : 0,
    };
  };

  // --- PASS 1: QR Codes, 2D DataMatrix & 1D Barcodes (small r=3 grid = 6px dilation) ---
  // Text line spacing is >= 10-25px, so text lines stay thin horizontal strips while QR modules
  // and barcode bars fuse into one solid dense block!
  const dilQr = dilateGrid(noRuleMask, 3);
  const vis1 = new Uint8Array(gw * gh);
  const queue = new Int32Array(gw * gh);

  for (let gy = 4; gy < gh - 4; gy++) {
    for (let gx = 4; gx < gw - 4; gx++) {
      const start = gy * gw + gx;
      if (!dilQr[start] || vis1[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      vis1[start] = 1;
      let minX = gx, maxX = gx, minY = gy, maxY = gy;

      while (head < tail) {
        const cur = queue[head++];
        const x = cur % gw;
        const y = (cur - x) / gw;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x > 0 && dilQr[cur - 1] && !vis1[cur - 1]) {
          vis1[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (x + 1 < gw && dilQr[cur + 1] && !vis1[cur + 1]) {
          vis1[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (y > 0 && dilQr[cur - gw] && !vis1[cur - gw]) {
          vis1[cur - gw] = 1;
          queue[tail++] = cur - gw;
        }
        if (y + 1 < gh && dilQr[cur + gw] && !vis1[cur + gw]) {
          vis1[cur + gw] = 1;
          queue[tail++] = cur + gw;
        }
      }

      // Trim dilation halo back to actual ink bounds
      const tMinX = clamp(minX + 3, 0, gw - 1);
      const tMaxX = clamp(maxX - 3, 0, gw - 1);
      const tMinY = clamp(minY + 3, 0, gh - 1);
      const tMaxY = clamp(maxY - 3, 0, gh - 1);
      if (tMaxX <= tMinX || tMaxY <= tMinY) continue;

      const bwPx = (tMaxX - tMinX + 1) * 2;
      const bhPx = (tMaxY - tMinY + 1) * 2;
      if (bwPx < 64 || bhPx < 44) continue;
      if (bwPx > w * 0.78 && bhPx > h * 0.78) continue;

      const aspect = bwPx / bhPx;
      const m = inspectBoxMetrics(tMinX, tMinY, tMaxX, tMaxY);

      const isQr =
        bwPx >= 72 &&
        bhPx >= 72 &&
        aspect >= 0.72 &&
        aspect <= 1.38 &&
        m.inkDensity >= 0.22 &&
        m.inkDensity <= 0.78 &&
        m.avgHTrans >= 8 &&
        m.avgVTrans >= 8 &&
        m.maxBlankRows <= Math.max(4, (tMaxY - tMinY + 1) * 0.12);

      // True 1D barcodes consist of straight full-height vertical bars (fullHeightBarRatio >= 0.70),
      // which cleanly separates them from large heading words like "Confirmation"!
      const isBarcode =
        bwPx >= 110 &&
        bhPx >= 48 &&
        aspect >= 1.5 &&
        aspect <= 8.5 &&
        m.inkDensity >= 0.26 &&
        m.inkDensity <= 0.78 &&
        m.avgHTrans >= 18 &&
        m.avgVTrans <= m.avgHTrans * 0.22 &&
        m.fullHeightBarRatio >= 0.7 &&
        m.maxBlankRows <= 2;

      if (isQr || isBarcode) {
        candidates.push({
          x0: clamp(tMinX * 2 - 4, 0, w - 1),
          y0: clamp(tMinY * 2 - 4, 0, h - 1),
          x1: clamp((tMaxX + 1) * 2 + 4, 0, w),
          y1: clamp((tMaxY + 1) * 2 + 4, 0, h),
          isQrOrBarcode: true,
        });
        for (let y = Math.max(0, tMinY - 2); y <= Math.min(gh - 1, tMaxY + 2); y++) {
          for (let x = Math.max(0, tMinX - 2); x <= Math.min(gw - 1, tMaxX + 2); x++) {
            claimed[y * gw + x] = 1;
          }
        }
      }
    }
  }

  // --- PASS 2: Compact Enclosed Logos & Badges (e.g., circular `(vfs.)` emblem) ---
  // Uses tiny r=1 (2px) dilation so circular emblems stay intact without grabbing adjacent text!
  const dilLogo = dilateGrid(noRuleMask, 1);
  const vis2 = new Uint8Array(gw * gh);

  for (let gy = 4; gy < gh - 4; gy++) {
    for (let gx = 4; gx < gw - 4; gx++) {
      const start = gy * gw + gx;
      if (!dilLogo[start] || vis2[start] || claimed[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      vis2[start] = 1;
      let minX = gx, maxX = gx, minY = gy, maxY = gy;

      while (head < tail) {
        const cur = queue[head++];
        const x = cur % gw;
        const y = (cur - x) / gw;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x > 0 && dilLogo[cur - 1] && !vis2[cur - 1] && !claimed[cur - 1]) {
          vis2[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (x + 1 < gw && dilLogo[cur + 1] && !vis2[cur + 1] && !claimed[cur + 1]) {
          vis2[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (y > 0 && dilLogo[cur - gw] && !vis2[cur - gw] && !claimed[cur - gw]) {
          vis2[cur - gw] = 1;
          queue[tail++] = cur - gw;
        }
        if (y + 1 < gh && dilLogo[cur + gw] && !vis2[cur + gw] && !claimed[cur + gw]) {
          vis2[cur + gw] = 1;
          queue[tail++] = cur + gw;
        }
      }

      const tMinX = clamp(minX + 1, 0, gw - 1);
      const tMaxX = clamp(maxX - 1, 0, gw - 1);
      const tMinY = clamp(minY + 1, 0, gh - 1);
      const tMaxY = clamp(maxY - 1, 0, gh - 1);
      if (tMaxX <= tMinX || tMaxY <= tMinY) continue;

      const bwPx = (tMaxX - tMinX + 1) * 2;
      const bhPx = (tMaxY - tMinY + 1) * 2;
      // Compact enclosed emblem: 56..175px square-ish (leaves large >180px hollow stamps for editable inner text!)
      if (bwPx < 56 || bhPx < 56 || bwPx > 175 || bhPx > 175) continue;
      const aspect = bwPx / bhPx;
      if (aspect < 0.72 || aspect > 1.42) continue;

      const m = inspectBoxMetrics(tMinX, tMinY, tMaxX, tMaxY);
      if (
        m.hasAll4Borders &&
        m.inkCount >= 70 &&
        m.centerInk >= 8 &&
        m.inkDensity >= 0.09 &&
        m.maxBlankRows <= Math.max(6, (tMaxY - tMinY + 1) * 0.24)
      ) {
        candidates.push({
          x0: clamp(tMinX * 2 - 4, 0, w - 1),
          y0: clamp(tMinY * 2 - 4, 0, h - 1),
          x1: clamp((tMaxX + 1) * 2 + 4, 0, w),
          y1: clamp((tMaxY + 1) * 2 + 4, 0, h),
          isQrOrBarcode: false,
        });
        for (let y = Math.max(0, tMinY - 2); y <= Math.min(gh - 1, tMaxY + 2); y++) {
          for (let x = Math.max(0, tMinX - 2); x <= Math.min(gw - 1, tMaxX + 2); x++) {
            claimed[y * gw + x] = 1;
          }
        }
      }
    }
  }

  // Render each pre-OCR graphic into a crisp transparent PNG
  const graphics: ExtractedGraphic[] = [];
  for (const c of candidates.slice(0, 12)) {
    const swCrop = Math.max(4, c.x1 - c.x0);
    const shCrop = Math.max(4, c.y1 - c.y0);
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = swCrop;
    cropCanvas.height = shCrop;
    const cropCtx = cropCanvas.getContext('2d');
    if (!cropCtx) continue;
    cropCtx.drawImage(cleanCanvas, c.x0, c.y0, swCrop, shCrop, 0, 0, swCrop, shCrop);
    const cropImg = cropCtx.getImageData(0, 0, swCrop, shCrop);
    const cd = cropImg.data;

    for (let i = 0; i < cd.length; i += 4) {
      const r = cd[i], g = cd[i + 1], b = cd[i + 2];
      const minC = Math.min(r, g, b);
      const maxC = Math.max(r, g, b);
      if (c.isQrOrBarcode) {
        // Crisp high-contrast black-on-transparent binarization so QR codes scan 100% reliably!
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        if (gray > 168) {
          cd[i] = 255;
          cd[i + 1] = 255;
          cd[i + 2] = 255;
          cd[i + 3] = 0;
        } else if (gray < 120) {
          cd[i] = 0;
          cd[i + 1] = 0;
          cd[i + 2] = 0;
          cd[i + 3] = 255;
        } else {
          // Smooth 1px anti-aliased edge for crisp vector-like QR modules
          const alpha = Math.round(((168 - gray) / 48) * 255);
          cd[i] = 0;
          cd[i + 1] = 0;
          cd[i + 2] = 0;
          cd[i + 3] = alpha;
        }
      } else {
        if (minC >= 232 && maxC - minC < 18) {
          cd[i + 3] = 0;
        } else if (minC >= 200 && maxC - minC < 22) {
          cd[i + 3] = Math.round(((232 - minC) / 32) * 255);
        }
      }
    }

    cropCtx.putImageData(cropImg, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      cropCanvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (!blob) continue;
    const pngBytes = new Uint8Array(await blob.arrayBuffer());
    graphics.push({
      x: c.x0 * pxToPt,
      y: c.y0 * pxToPt,
      width: swCrop * pxToPt,
      height: shCrop * pxToPt,
      pngBytes,
      bboxPx: { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 },
    });
  }

  return graphics;
}

/**
 * Paint pure white over all pre-OCR graphics (QR codes, barcodes, compact logos) on `ocrCanvas`
 * so Tesseract never tries to read them as text!
 */
function eraseGraphicsFromOcrCanvas(
  ocrCanvas: HTMLCanvasElement,
  graphics: ExtractedGraphic[]
): void {
  if (graphics.length === 0) return;
  const ctx = ocrCanvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.fillStyle = '#ffffff';
  for (const g of graphics) {
    const pad = 6;
    ctx.fillRect(
      Math.max(0, g.bboxPx.x0 - pad),
      Math.max(0, g.bboxPx.y0 - pad),
      g.bboxPx.x1 - g.bboxPx.x0 + pad * 2,
      g.bboxPx.y1 - g.bboxPx.y0 + pad * 2
    );
  }
  ctx.restore();
}

/**
 * Extract remaining non-text, non-line graphic regions (large stamps, signatures, diagrams)
 * from the cleaned white-paper A4 canvas while excluding all OCR text boxes, vector rules,
 * and already-extracted pre-OCR graphics.
 */
async function extractNonTextGraphics(
  cleanCanvas: HTMLCanvasElement,
  pxToPt: number,
  detectedRules: DetectedRulesResult,
  textBoxesPx: Array<{ x0: number; y0: number; x1: number; y1: number }>,
  preOcrBoxesPx: Array<{ x0: number; y0: number; x1: number; y1: number }> = []
): Promise<ExtractedGraphic[]> {
  const w = cleanCanvas.width;
  const h = cleanCanvas.height;
  const { rawMask, lineConsumed, gw, gh } = detectedRules;
  if (gw === 0 || gh === 0) return [];

  // Mask out OCR text boxes and already-extracted pre-OCR graphics
  const mask = new Uint8Array(rawMask);
  for (const tb of [...textBoxesPx, ...preOcrBoxesPx]) {
    const x0 = clamp(Math.floor(tb.x0 / 2) - 2, 0, gw - 1);
    const y0 = clamp(Math.floor(tb.y0 / 2) - 2, 0, gh - 1);
    const x1 = clamp(Math.ceil(tb.x1 / 2) + 2, 0, gw - 1);
    const y1 = clamp(Math.ceil(tb.y1 / 2) + 2, 0, gh - 1);
    for (let gy = y0; gy <= y1; gy++) {
      const off = gy * gw;
      for (let gx = x0; gx <= x1; gx++) {
        mask[off + gx] = 0;
      }
    }
  }

  // 3. Extract remaining non-text, non-line graphics (stamps, logos, signatures, QR codes)
  const cw = Math.floor(gw / 2);
  const ch = Math.floor(gh / 2);
  const gMask = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      let hasInk = 0;
      for (let dy = 0; dy < 2 && !hasInk; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const gi = (cy * 2 + dy) * gw + (cx * 2 + dx);
          if (mask[gi] && !lineConsumed[gi]) {
            hasInk = 1;
            break;
          }
        }
      }
      gMask[cy * cw + cx] = hasInk;
    }
  }

  // Dilate by 2 grid cells (~8px) so stamp rings/signature strokes group into one clean object
  const dilated = new Uint8Array(cw * ch);
  for (let cy = 2; cy < ch - 2; cy++) {
    for (let cx = 2; cx < cw - 2; cx++) {
      if (!gMask[cy * cw + cx]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          dilated[(cy + dy) * cw + (cx + dx)] = 1;
        }
      }
    }
  }

  const visited = new Uint8Array(cw * ch);
  const q = new Int32Array(cw * ch);
  const graphics: ExtractedGraphic[] = [];

  for (let cy = 2; cy < ch - 2; cy++) {
    for (let cx = 2; cx < cw - 2; cx++) {
      const start = cy * cw + cx;
      if (!dilated[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      q[tail++] = start;
      visited[start] = 1;
      let minX = cx, maxX = cx, minY = cy, maxY = cy;
      let realInkCount = 0;

      while (head < tail) {
        const cur = q[head++];
        const x = cur % cw;
        const y = (cur - x) / cw;
        if (gMask[cur]) realInkCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        if (x > 0 && dilated[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          q[tail++] = cur - 1;
        }
        if (x + 1 < cw && dilated[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          q[tail++] = cur + 1;
        }
        if (y > 0 && dilated[cur - cw] && !visited[cur - cw]) {
          visited[cur - cw] = 1;
          q[tail++] = cur - cw;
        }
        if (y + 1 < ch && dilated[cur + cw] && !visited[cur + cw]) {
          visited[cur + cw] = 1;
          q[tail++] = cur + cw;
        }
      }

      const bwPx = (maxX - minX + 1) * 4;
      const bhPx = (maxY - minY + 1) * 4;
      // Skip tiny scan dust / stray dots or huge full-page noise
      if (bwPx < 28 || bhPx < 28 || realInkCount < 24) continue;
      if (bwPx > w * 0.85 && bhPx > h * 0.85) continue;
      if (minX <= 3 || minY <= 3 || maxX >= cw - 4 || maxY >= ch - 4) {
        if (bwPx < 48 || bhPx < 48) continue;
      }

      const sx = clamp(minX * 4, 0, w - 1);
      const sy = clamp(minY * 4, 0, h - 1);
      const swCrop = clamp(bwPx, 4, w - sx);
      const shCrop = clamp(bhPx, 4, h - sy);

      // Extract with clean white-to-transparent alpha AND erase any overlapping OCR text boxes
      // so text inside stamps/logos renders ONLY as crisp editable vector text with zero doubling!
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = swCrop;
      cropCanvas.height = shCrop;
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) continue;
      cropCtx.drawImage(cleanCanvas, sx, sy, swCrop, shCrop, 0, 0, swCrop, shCrop);
      const cropImg = cropCtx.getImageData(0, 0, swCrop, shCrop);
      const cd = cropImg.data;
      for (let i = 0; i < cd.length; i += 4) {
        const r = cd[i], g = cd[i + 1], b = cd[i + 2];
        const minC = Math.min(r, g, b);
        const maxC = Math.max(r, g, b);
        if (minC >= 235 && maxC - minC < 18) {
          cd[i + 3] = 0;
        } else if (minC >= 205 && maxC - minC < 22) {
          cd[i + 3] = Math.round(((235 - minC) / 30) * 255);
        }
      }
      // Clear any recognized OCR text boxes inside this graphic (e.g. "APPROVED" inside a blue stamp)
      for (const tb of textBoxesPx) {
        const lx0 = clamp(Math.floor(tb.x0 - sx) - 2, 0, swCrop - 1);
        const ly0 = clamp(Math.floor(tb.y0 - sy) - 2, 0, shCrop - 1);
        const lx1 = clamp(Math.ceil(tb.x1 - sx) + 2, 0, swCrop - 1);
        const ly1 = clamp(Math.ceil(tb.y1 - sy) + 2, 0, shCrop - 1);
        if (lx1 <= lx0 || ly1 <= ly0) continue;
        if (tb.x1 < sx || tb.x0 > sx + swCrop || tb.y1 < sy || tb.y0 > sy + shCrop) continue;
        for (let py = ly0; py <= ly1; py++) {
          for (let px = lx0; px <= lx1; px++) {
            cd[(py * swCrop + px) * 4 + 3] = 0;
          }
        }
      }
      cropCtx.putImageData(cropImg, 0, 0);

      const blob = await new Promise<Blob | null>((resolve) =>
        cropCanvas.toBlob((b) => resolve(b), 'image/png')
      );
      if (!blob) continue;
      const pngBytes = new Uint8Array(await blob.arrayBuffer());

      graphics.push({
        x: sx * pxToPt,
        y: sy * pxToPt,
        width: swCrop * pxToPt,
        height: shCrop * pxToPt,
        pngBytes,
        bboxPx: { x0: sx, y0: sy, x1: sx + swCrop, y1: sy + shCrop },
      });

      if (graphics.length >= 16) break; // safety cap
    }
  }

  return graphics;
}

/**
 * Measure the exact vertical ink span inside a segment bbox on `cleanColorCanvas`
 * so font size is immune to Tesseract bounding-box padding jitter across columns!
 */
function measureInkCapHeightPt(
  cleanCanvas: HTMLCanvasElement,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  text: string,
  pxToPt: number
): number | null {
  const w = cleanCanvas.width;
  const h = cleanCanvas.height;
  const ctx = cleanCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const sx = clamp(Math.floor(x0), 0, w - 1);
  const sy = clamp(Math.floor(y0), 0, h - 1);
  const sw = clamp(Math.ceil(x1) - sx, 1, w - sx);
  const sh = clamp(Math.ceil(y1) - sy, 1, h - sy);
  if (sw < 3 || sh < 4) return null;

  const data = ctx.getImageData(sx, sy, sw, sh).data;
  // Count ink pixels per row inside the segment and ignore isolated 1px noise rows
  const rowCounts = new Int32Array(sh);
  for (let py = 0; py < sh; py++) {
    let cnt = 0;
    for (let px = 0; px < sw; px++) {
      const i = (py * sw + px) * 4;
      if (data[i] < 195 || data[i + 1] < 195 || data[i + 2] < 195) cnt++;
    }
    rowCounts[py] = cnt;
  }
  const minRowInk = Math.max(1, Math.min(3, Math.floor(sw * 0.015)));
  let topInk = -1;
  let botInk = -1;
  for (let py = 0; py < sh; py++) {
    if (rowCounts[py] >= minRowInk) {
      topInk = py;
      break;
    }
  }
  for (let py = sh - 1; py >= 0; py--) {
    if (rowCounts[py] >= minRowInk) {
      botInk = py;
      break;
    }
  }
  if (topInk === -1 || botInk <= topInk + 2) return null;

  const inkH = (botInk - topInk + 1) * pxToPt;
  const hasCapOrAsc = /[A-ZА-ЯЁ0-9bdfhkltб()\[\]\/]/.test(text);
  const hasDesc = /[gjpqyруфцщд,();]/.test(text);
  if (hasCapOrAsc && hasDesc) return inkH / 0.96;
  if (hasCapOrAsc) return inkH / 0.74;
  return inkH / 0.55;
}

/**
 * Snap horizontally non-overlapping columns on the same visual row (e.g. form fields & table rows
 * slightly bowed by a physical paper fold) onto their shared median baselineY so the reconstructed
 * electronic PDF looks 100% flat and level!
 */
function alignPhotoRowBaselines<
  T extends { x: number; width: number; baselineY: number; fontSize: number }
>(lines: T[]): void {
  if (lines.length < 2) return;
  const ordered = [...lines].sort((a, b) => a.baselineY - b.baselineY);
  const rows: T[][] = [];

  for (const item of ordered) {
    let placed = false;
    for (let r = rows.length - 1; r >= Math.max(0, rows.length - 4); r--) {
      const row = rows[r];
      const refY = row[0].baselineY;
      const refFs = row[0].fontSize;
      const tol = Math.max(5.5, Math.min(refFs, item.fontSize) * 0.65);
      if (Math.abs(item.baselineY - refY) > tol) continue;
      if (Math.max(refFs, item.fontSize) / Math.max(1, Math.min(refFs, item.fontSize)) > 1.4) {
        continue;
      }
      // Must NOT overlap horizontally with any item already in this row
      const overlaps = row.some(
        (other) =>
          item.x < other.x + other.width - 2 && item.x + item.width > other.x + 2
      );
      if (!overlaps) {
        row.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) {
      rows.push([item]);
    }
  }

  for (const row of rows) {
    if (row.length < 2) continue;
    const ys = row.map((i) => i.baselineY).sort((a, b) => a - b);
    const medY = ys[Math.floor(ys.length / 2)];
    for (const item of row) {
      item.baselineY = medY;
    }
  }
}

/**
 * Relative stroke-thickness bold detector tailored for photographed & perspective-warped A4 sheets:
 * camera blur and upscaling thicken thin stems slightly across the whole sheet, so we compare each
 * line's visual stem ratio against the page's lower-quartile regular body stem ratio!
 */
function isPhotoLineBold(
  visual: VisualBoldMetrics,
  pageBaselineStem: number | undefined,
  fontSize: number,
  medianBodyFs: number
): boolean {
  if (visual.samples < 4) return fontSize >= medianBodyFs * 1.38;
  if (pageBaselineStem !== undefined && pageBaselineStem > 0.04) {
    // True bold headings/cells have >= 26% thicker stems than regular body text on the same photo
    if (visual.stemRatio >= pageBaselineStem * 1.26) return true;
    // Larger title lines (>= 1.25x body size) with moderately heavier strokes are also bold
    if (fontSize >= medianBodyFs * 1.25 && visual.stemRatio >= pageBaselineStem * 1.12) return true;
    return false;
  }
  return isVisuallyBold(visual, pageBaselineStem);
}

/**
 * Normalize minor OCR bounding-box height jitter across lines of the same visual size
 * (e.g., 9.5, 10.0, 10.5, 11.0 -> uniform 10.5pt) so form values & paragraphs share crisp uniform
 * typography and automatically group into single editable paragraphs when opened in gogaPDF!
 */
function normalizePhotoFontSizes<T extends { fontSize: number; text: string }>(lines: T[]): void {
  if (lines.length < 2) return;
  const sorted = [...lines].sort((a, b) => a.fontSize - b.fontSize);
  const clusters: T[][] = [];
  for (const line of sorted) {
    const cur = clusters[clusters.length - 1];
    if (!cur) {
      clusters.push([line]);
      continue;
    }
    const anchor = cur[0].fontSize;
    if (line.fontSize <= anchor * 1.18 && line.fontSize - anchor <= 2.0) {
      cur.push(line);
    } else {
      clusters.push([line]);
    }
  }
  for (const cluster of clusters) {
    if (cluster.length < 2) continue;
    // Weighted median by character count so long body lines anchor the cluster size
    const weighted: number[] = [];
    for (const item of cluster) {
      const w = clamp(Math.ceil(item.text.length / 8), 1, 8);
      for (let i = 0; i < w; i++) weighted.push(item.fontSize);
    }
    weighted.sort((a, b) => a - b);
    const med = weighted[Math.floor(weighted.length / 2)];
    const snapped = Math.round(med * 2) / 2;
    for (const item of cluster) {
      item.fontSize = snapped;
    }
  }
}

function sanitizeForPdfFont(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/\t/g, '  ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200d\ufeff]/g, '');
}

/**
 * Convert one or more photographed physical A4 sheets into a ready-to-edit electronic PDF!
 *
 * Modes:
 *  - `'digital'` (default): Reconstructs a pure white A4 vector PDF with real selectable/editable
 *    embedded Cyrillic+Latin TTF fonts, preserved font sizes/boldness/colors/underlines/paragraphs,
 *    crisp vector table lines, and cleanly extracted stamps/logos/signatures.
 *    Opens directly in gogaPDF as a native digital PDF where every paragraph/line is editable!
 *  - `'clean-scan'`: Perspective-corrected, shadow-removed A4 scan PDF with pre-recognized
 *    editable OCR blocks & seamless inpainting patches ready immediately on open.
 */
export async function buildEditablePdfFromPhotos(
  drafts: PhotoPageDraft[],
  mode: PhotoPdfMode,
  onProgress?: (ev: PhotoBuildProgress) => void
): Promise<PhotoBuildResult> {
  if (drafts.length === 0) {
    throw new Error('No photos provided');
  }

  const totalPages = drafts.length;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const fontCache = new Map<FontKey, { font: PDFFont; charset: Set<number> }>();
  const getPdfFont = async (
    family: FontFamily,
    bold: boolean,
    italic: boolean
  ): Promise<{ font: PDFFont; charset: Set<number> }> => {
    const key = resolveFontKey(family, bold, italic);
    const cached = fontCache.get(key);
    if (cached) return cached;
    const bytes = await loadFontBytes(key);
    const font = await pdfDoc.embedFont(bytes, { subset: true });
    const entry = { font, charset: new Set(font.getCharacterSet()) };
    fontCache.set(key, entry);
    return entry;
  };

  // Preload browser fonts for accurate width/spacing calibration
  await Promise.all([
    ensureBrowserFontLoaded('modern', false, false),
    ensureBrowserFontLoaded('modern', true, false),
    ensureBrowserFontLoaded('arial', false, false),
    ensureBrowserFontLoaded('arial', true, false),
    ensureBrowserFontLoaded('times', false, false),
    ensureBrowserFontLoaded('times', true, false),
  ]);

  onProgress?.({
    pageIndex: 0,
    totalPages,
    stage: 'ocr-init',
    progress: 0.04,
  });

  const Tesseract = await import('tesseract.js');
  let activePageIdx = 0;

  const worker = await Tesseract.createWorker(['rus', 'eng'], Tesseract.OEM.LSTM_ONLY, {
    logger: (m) => {
      if (!onProgress) return;
      const st = (m.status || '').toLowerCase();
      const pageBase = activePageIdx / totalPages;
      const pageSpan = 1 / totalPages;
      if (st.includes('loading tesseract') || st.includes('initializing tesseract')) {
        onProgress({
          pageIndex: activePageIdx,
          totalPages,
          stage: 'ocr-init',
          progress: 0.05 + m.progress * 0.12,
        });
      } else if (st.includes('loading language') || st.includes('initializing api')) {
        onProgress({
          pageIndex: activePageIdx,
          totalPages,
          stage: 'ocr-lang',
          progress: 0.17 + m.progress * 0.18,
        });
      } else if (st.includes('recognizing text')) {
        onProgress({
          pageIndex: activePageIdx,
          totalPages,
          stage: 'ocr-run',
          progress: clamp(0.35 + (pageBase + m.progress * pageSpan * 0.85) * 0.6, 0.35, 0.95),
        });
      }
    },
  });

  const preloadedBlocks: Record<number, TextBlock[]> = {};
  let recognizedLinesCount = 0;

  try {
    for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
      activePageIdx = pageIdx;
      const draft = drafts[pageIdx];
      const pageBaseProgress = 0.35 + (pageIdx / totalPages) * 0.6;

      // 1. Perspective warp to crisp A4
      onProgress?.({
        pageIndex: pageIdx,
        totalPages,
        stage: 'warp',
        progress: Math.min(0.92, pageBaseProgress),
      });
      const { canvas: warpedCanvas, isLandscape } = warpPerspectiveToA4(
        draft.canvas,
        draft.corners
      );

      // 2. Illumination & shadow removal
      onProgress?.({
        pageIndex: pageIdx,
        totalPages,
        stage: 'enhance',
        progress: Math.min(0.93, pageBaseProgress + 0.03),
      });
      const { cleanColorCanvas, ocrCanvas } = enhanceDocumentImage(warpedCanvas);

      // Standard A4 dimensions in PDF points
      const pageW = isLandscape ? 841.89 : 595.28;
      const pageH = isLandscape ? 595.28 : 841.89;
      const renderScale = cleanColorCanvas.width / pageW;
      const pxToPt = 1 / renderScale;

      // 2.5 Detect vector table borders/dividers & pre-OCR graphics (QR codes, barcodes, compact logos)
      // BEFORE OCR and erase both cleanly from the OCR-only canvas so Tesseract never shreds QR codes
      // or hallucinates text on folded divider lines!
      const detectedRules = detectVectorRules(cleanColorCanvas, pxToPt);
      eraseRulesFromOcrCanvas(ocrCanvas, detectedRules.rules, renderScale);
      const preOcrGraphics = await detectPreOcrGraphics(cleanColorCanvas, pxToPt, detectedRules);
      eraseGraphicsFromOcrCanvas(ocrCanvas, preOcrGraphics);

      // 3. OCR on high-contrast, rule-free, QR-free enhanced A4 canvas
      let ocrResult = await worker.recognize(ocrCanvas, {}, { blocks: true, text: true });
      let blocksData = ocrResult.data.blocks ?? [];

      // Smart script check: if the page is clearly English (many confident Latin words, zero confident
      // Cyrillic words) yet `rus+eng` hallucinated stray Cyrillic characters (e.g. `ОЧГ` for `our`),
      // run a fast English-only pass for crisp 100% Latin accuracy!
      let confidentLatin = 0;
      let confidentCyrillic = 0;
      let hasAnyCyrillic = false;
      for (const blk of blocksData) {
        for (const par of blk.paragraphs ?? []) {
          for (const ln of par.lines ?? []) {
            for (const wd of ln.words ?? []) {
              const wt = (wd.text || '').trim();
              if (/[А-Яа-яЁё]/.test(wt)) {
                hasAnyCyrillic = true;
                if (/[А-Яа-яЁё]{3,}/.test(wt) && wd.confidence >= 58) confidentCyrillic++;
              } else if (/[A-Za-z]{3,}/.test(wt) && wd.confidence >= 58) {
                confidentLatin++;
              }
            }
          }
        }
      }
      if (
        confidentLatin >= 8 &&
        hasAnyCyrillic &&
        confidentCyrillic <= Math.max(2, Math.floor(confidentLatin * 0.1))
      ) {
        const engWorker = await Tesseract.createWorker(['eng'], Tesseract.OEM.LSTM_ONLY);
        try {
          ocrResult = await engWorker.recognize(ocrCanvas, {}, { blocks: true, text: true });
          blocksData = ocrResult.data.blocks ?? [];
        } finally {
          await engWorker.terminate();
        }
      }

      interface DetectedPhotoLine {
        text: string;
        x: number;
        y: number;
        width: number;
        height: number;
        baselineY: number;
        fontSize: number;
        textColor: string;
        bgColor: string;
        visual: VisualBoldMetrics;
        underline: boolean;
        underlineOffset?: number;
        underlineThickness?: number;
        rawBboxPx: { x0: number; y0: number; x1: number; y1: number };
      }

      const detectedLines: DetectedPhotoLine[] = [];

      const isRuleOrGraphicNoise = (
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        confidence: number
      ): boolean => {
        // Reject any segment overlapping a pre-OCR graphic (QR code / compact logo)
        for (const g of preOcrGraphics) {
          const ix = Math.max(0, Math.min(x1, g.bboxPx.x1) - Math.max(x0, g.bboxPx.x0));
          const iy = Math.max(0, Math.min(y1, g.bboxPx.y1) - Math.max(y0, g.bboxPx.y0));
          const area = Math.max(1, (x1 - x0) * (y1 - y0));
          if ((ix * iy) / area > 0.25) return true;
        }
        // Reject hallucinations sitting directly on top of an erased horizontal/vertical rule
        const gx0 = clamp(Math.floor(x0 / 2), 0, detectedRules.gw - 1);
        const gy0 = clamp(Math.floor(y0 / 2), 0, detectedRules.gh - 1);
        const gx1 = clamp(Math.ceil(x1 / 2), 0, detectedRules.gw - 1);
        const gy1 = clamp(Math.ceil(y1 / 2), 0, detectedRules.gh - 1);
        let rawInk = 0;
        let ruleInk = 0;
        for (let gy = gy0; gy <= gy1; gy++) {
          const off = gy * detectedRules.gw;
          for (let gx = gx0; gx <= gx1; gx++) {
            if (detectedRules.rawMask[off + gx]) {
              rawInk++;
              if (detectedRules.lineConsumed[off + gx]) ruleInk++;
            }
          }
        }
        if (rawInk > 0 && ruleInk / rawInk > 0.5 && confidence < 78) return true;
        return false;
      };

      for (const block of blocksData) {
        for (const paragraph of block.paragraphs ?? []) {
          for (const line of paragraph.lines ?? []) {
            const rawWords = (line.words ?? []).filter((w) => {
              const wt = sanitizeForPdfFont((w.text || '').trim());
              if (!wt) return false;
              // Drop table vertical-bar artifacts (`|`, `[`, `]`) with low confidence
              if (/^[|¦\[\]]+$/.test(wt) && w.confidence < 75) return false;
              return true;
            });

            // Split a single Tesseract line into separate table/form columns whenever there's a wide gap!
            type WordLike = (typeof rawWords)[number];
            const wordGroups: WordLike[][] = [];
            if (rawWords.length > 0) {
              const wordHeights = rawWords
                .map((w) => Math.max(4, w.bbox.y1 - w.bbox.y0))
                .sort((a, b) => a - b);
              const medWordH = wordHeights[Math.floor(wordHeights.length / 2)] || 20;
              const colGapThresholdPx = Math.max(medWordH * 2.1, 36);

              for (const w of rawWords) {
                const curGroup = wordGroups[wordGroups.length - 1];
                if (!curGroup) {
                  wordGroups.push([w]);
                } else {
                  const prevW = curGroup[curGroup.length - 1];
                  const gapPx = w.bbox.x0 - prevW.bbox.x1;
                  if (gapPx > colGapThresholdPx) {
                    wordGroups.push([w]);
                  } else {
                    curGroup.push(w);
                  }
                }
              }
            }

            const segments: Array<{
              text: string;
              confidence: number;
              x0: number;
              y0: number;
              x1: number;
              y1: number;
              wordMedH: number;
            }> =
              wordGroups.length > 0
                ? wordGroups.map((grp) => {
                    const text = sanitizeForPdfFont(
                      grp.map((w) => w.text.trim()).join(' ').replace(/\s+/g, ' ').trim()
                    );
                    const avgConf =
                      grp.reduce((s, w) => s + w.confidence, 0) / grp.length;
                    const x0 = Math.min(...grp.map((w) => w.bbox.x0));
                    const y0 = Math.min(...grp.map((w) => w.bbox.y0));
                    const x1 = Math.max(...grp.map((w) => w.bbox.x1));
                    const y1 = Math.max(...grp.map((w) => w.bbox.y1));
                    const whs = grp
                      .map((w) => Math.max(4, w.bbox.y1 - w.bbox.y0))
                      .sort((a, b) => a - b);
                    const wordMedH = whs[Math.floor(whs.length / 2)] || (y1 - y0);
                    return { text, confidence: avgConf, x0, y0, x1, y1, wordMedH };
                  })
                : [
                    {
                      text: sanitizeForPdfFont((line.text || '').replace(/\s+/g, ' ').trim()),
                      confidence: line.confidence,
                      x0: line.bbox.x0,
                      y0: line.bbox.y0,
                      x1: line.bbox.x1,
                      y1: line.bbox.y1,
                      wordMedH: line.bbox.y1 - line.bbox.y0,
                    },
                  ];

            const lineBaselinePt = line.baseline?.has_baseline
              ? ((line.baseline.y0 + line.baseline.y1) / 2) * pxToPt
              : null;

            for (const seg of segments) {
              const text = seg.text;
              if (!text) continue;
              // Reject pure border/rule/punctuation noise (e.g. `|`, `___`, `—`, `[]`)
              if (/^[|¦\[\]_—–\-.,:;!'`~\\\/]+$/.test(text)) continue;
              if (seg.confidence < 35 && text.length < 3) continue;
              if (seg.confidence < 25 && !/[A-Za-zА-Яа-яЁё0-9]{2,}/.test(text)) continue;
              if (isRuleOrGraphicNoise(seg.x0, seg.y0, seg.x1, seg.y1, seg.confidence)) continue;

              const x = seg.x0 * pxToPt;
              const y = seg.y0 * pxToPt;
              const width = Math.max(6, (seg.x1 - seg.x0) * pxToPt);
              const height = Math.max(6, (seg.y1 - seg.y0) * pxToPt);
              if (height > pageH * 0.22 || width > pageW * 0.96) continue;
              // Reject tiny 1-2 char specks clinging to the outer 2% paper edge
              if (
                text.length <= 2 &&
                (x < pageW * 0.02 || x + width > pageW * 0.98 || y < pageH * 0.015 || y + height > pageH * 0.985)
              ) {
                continue;
              }

              const baselineY =
                lineBaselinePt !== null &&
                lineBaselinePt >= y + height * 0.45 &&
                lineBaselinePt <= y + height * 1.15
                  ? lineBaselinePt
                  : y + height * 0.82;

              // Measure pixel-exact ink cap height (immune to Tesseract bbox padding jitter!)
              const inkFs = measureInkCapHeightPt(
                cleanColorCanvas,
                seg.x0,
                seg.y0,
                seg.x1,
                seg.y1,
                text,
                pxToPt
              );
              const wordHeightPt = seg.wordMedH * pxToPt;
              const hasCapOrAsc = /[A-ZА-ЯЁ0-9bdfhkltб]/.test(text);
              const hasDesc = /[gjpqyруфцщд]/.test(text);
              let fallbackFs: number;
              if (lineBaselinePt !== null && hasCapOrAsc && baselineY - y >= 4) {
                fallbackFs = (baselineY - y) / 0.76;
              } else if (hasCapOrAsc && hasDesc) {
                fallbackFs = wordHeightPt * 0.82;
              } else if (hasCapOrAsc) {
                fallbackFs = wordHeightPt * 1.02;
              } else {
                fallbackFs = wordHeightPt * 1.2;
              }
              const rawFs =
                inkFs !== null && inkFs >= 5.5 && inkFs <= 52
                  ? inkFs
                  : fallbackFs;
              const fontSize = Math.max(6.5, Math.min(48, Math.round(rawFs * 2) / 2));

              const colors = sampleBoxColors(cleanColorCanvas, renderScale, x, y, width, height);
              const ul = detectUnderline(
                cleanColorCanvas,
                renderScale,
                x,
                baselineY,
                width,
                fontSize,
                0,
                colors.bgColor,
                colors.textColor,
                1,
                0,
                0,
                1
              );

              detectedLines.push({
                text,
                x,
                y,
                width,
                height,
                baselineY,
                fontSize,
                textColor: colors.textColor,
                bgColor: colors.bgColor,
                visual: { stemRatio: 0, inkDensity: 0, samples: 0 },
                underline: ul.underlined,
                underlineOffset: ul.underlined ? ul.offset : undefined,
                underlineThickness: ul.underlined ? ul.thickness : undefined,
                rawBboxPx: { x0: seg.x0, y0: seg.y0, x1: seg.x1, y1: seg.y1 },
              });
            }
          }
        }
      }

      // 0. Deduplicate any overlapping duplicate OCR boxes (keep the wider/longer segment)
      for (let i = detectedLines.length - 1; i >= 0; i--) {
        const a = detectedLines[i];
        const areaA = Math.max(1, a.width * a.height);
        let duplicate = false;
        for (let j = 0; j < detectedLines.length; j++) {
          if (i === j) continue;
          const b = detectedLines[j];
          const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
          const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
          if (ix <= 0 || iy <= 0) continue;
          const overlapRatio = (ix * iy) / areaA;
          if (overlapRatio > 0.45 && (b.text.length > a.text.length || (b.text.length === a.text.length && j < i))) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) detectedLines.splice(i, 1);
      }

      recognizedLinesCount += detectedLines.length;

      // 1. Normalize minor per-line height jitter so equal-level fields & paragraphs share uniform sizes
      normalizePhotoFontSizes(detectedLines);

      // 2. Measure visual stroke thickness AFTER font-size normalization so identical-weight fields
      //    always use the exact same fontSize denominator!
      for (const l of detectedLines) {
        l.visual = measureVisualBoldness(
          cleanColorCanvas,
          renderScale,
          l.x,
          l.y,
          l.width,
          l.height,
          l.fontSize,
          l.bgColor,
          l.textColor
        );
      }

      // 3. Snap horizontally non-overlapping columns on the same visual row to a crisp level baseline
      if (mode === 'digital') {
        alignPhotoRowBaselines(detectedLines);
      }

      // Determine page-wide median body font size and baseline regular stroke thickness
      const bodySizes = detectedLines
        .map((l) => l.fontSize)
        .sort((a, b) => a - b);
      const medianBodyFs =
        bodySizes.length > 0 ? bodySizes[Math.floor(bodySizes.length * 0.45)] : 11;

      const bodyStems = detectedLines
        .filter(
          (l) =>
            l.visual.samples >= 6 &&
            l.visual.stemRatio > 0.04 &&
            l.fontSize <= medianBodyFs * 1.25
        )
        .map((l) => l.visual.stemRatio)
        .sort((a, b) => a - b);
      const allStems = detectedLines
        .filter((l) => l.visual.samples >= 6 && l.visual.stemRatio > 0.04)
        .map((l) => l.visual.stemRatio)
        .sort((a, b) => a - b);
      const refStems = bodyStems.length >= 3 ? bodyStems : allStems;
      const pageBaselineStem =
        refStems.length >= 3 ? refStems[Math.floor(refStems.length * 0.45)] : undefined;

      onProgress?.({
        pageIndex: pageIdx,
        totalPages,
        stage: 'build',
        progress: Math.min(0.98, 0.35 + ((pageIdx + 0.9) / totalPages) * 0.6),
      });

      const page = pdfDoc.addPage([pageW, pageH]);

      if (mode === 'digital') {
        // Pure white A4 electronic document page
        page.drawRectangle({
          x: 0,
          y: 0,
          width: pageW,
          height: pageH,
          color: rgb(1, 1, 1),
        });

        // 1. Draw pre-OCR graphics (QR codes, barcodes, logos) + remaining post-OCR graphics (stamps, signatures)
        const postGraphics = await extractNonTextGraphics(
          cleanColorCanvas,
          pxToPt,
          detectedRules,
          detectedLines.map((l) => l.rawBboxPx),
          preOcrGraphics.map((g) => g.bboxPx)
        );
        const allGraphics = [...preOcrGraphics, ...postGraphics];

        for (const gfx of allGraphics) {
          try {
            const img = await pdfDoc.embedPng(gfx.pngBytes);
            page.drawImage(img, {
              x: gfx.x,
              y: pageH - (gfx.y + gfx.height),
              width: gfx.width,
              height: gfx.height,
            });
          } catch {
            // Skip malformed graphic
          }
        }

        for (const rule of detectedRules.rules) {
          const { r, g, b } = hexToRgb(rule.color);
          page.drawLine({
            start: { x: rule.x1, y: pageH - rule.y1 },
            end: { x: rule.x2, y: pageH - rule.y2 },
            thickness: rule.thickness,
            color: rgb(r / 255, g / 255, b / 255),
          });
        }

        // 2. Draw all recognized lines as crisp selectable/editable embedded vector TTF text
        // Using Noto Sans ('modern') for crisp unified Latin + Cyrillic + symbol (№, €, ₽) typography
        // with natural kerning (zero artificial letter-stretching!)
        const fallbackReg = await getPdfFont('modern', false, false);
        const fallbackBold = await getPdfFont('modern', true, false);

        for (const l of detectedLines) {
          const detectedBold = isPhotoLineBold(
            l.visual,
            pageBaselineStem,
            l.fontSize,
            medianBodyFs
          );
          const fontEntry = detectedBold ? fallbackBold : fallbackReg;
          const { r, g, b } = hexToRgb(l.textColor);
          const color = rgb(r / 255, g / 255, b / 255);
          const drawX = clamp(l.x, 4, pageW - 12);
          const pdfBaselineY = clamp(pageH - l.baselineY, 4, pageH - 4);

          let safeText = '';
          for (const ch of l.text) {
            const cp = ch.codePointAt(0);
            if (cp !== undefined && fontEntry.charset.has(cp)) {
              safeText += ch;
            }
          }

          const activeFont = fontEntry.font;

          // Fit-check fontSize strictly so text NEVER overflows its original column width or right margin!
          let finalFs = l.fontSize;
          if (safeText.length >= 2) {
            const naturalW = activeFont.widthOfTextAtSize(safeText, finalFs);
            const maxAllowedW = Math.min(l.width * 1.03, pageW - drawX - 16);
            if (naturalW > maxAllowedW && maxAllowedW > 8) {
              finalFs = Math.max(
                6.0,
                Math.floor(((finalFs * maxAllowedW) / naturalW) * 4) / 4
              );
            }
          }

          const finalNaturalW =
            safeText.length > 0 ? activeFont.widthOfTextAtSize(safeText, finalFs) : 0;

          if (safeText.length > 0) {
            page.drawText(safeText, {
              x: drawX,
              y: pdfBaselineY,
              size: finalFs,
              font: activeFont,
              color,
            });
          }

          if (l.underline && safeText.length > 0) {
            const ulOffset = l.underlineOffset ?? finalFs * 0.13;
            const ulThick = l.underlineThickness ?? Math.max(0.55, finalFs * 0.072);
            page.drawRectangle({
              x: drawX,
              y: pdfBaselineY - ulOffset - ulThick / 2,
              width: Math.min(l.width, finalNaturalW || l.width),
              height: ulThick,
              color,
            });
          }
        }
      } else {
        // 'clean-scan' mode: embed the crisp shadow-removed A4 sheet + preload editable OCR blocks
        const jpegBlob = await new Promise<Blob>((resolve, reject) =>
          cleanColorCanvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error('Failed to encode scan'))),
            'image/jpeg',
            0.92
          )
        );
        const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
        const embeddedImg = await pdfDoc.embedJpg(jpegBytes);
        page.drawImage(embeddedImg, {
          x: 0,
          y: 0,
          width: pageW,
          height: pageH,
        });

        const lineBlocks: TextBlock[] = detectedLines.map((l, idx) => {
          const detectedBold = isPhotoLineBold(
            l.visual,
            pageBaselineStem,
            l.fontSize,
            medianBodyFs
          );
          const calibrated = calibrateFontAndSpacing(
            l.text,
            l.width,
            l.fontSize,
            'modern',
            'unknown',
            detectedBold,
            false
          );
          const inpaintDataUrl = createInpaintPatch(
            cleanColorCanvas,
            renderScale,
            l.x,
            l.y,
            l.width,
            l.height
          );

          return {
            id: `photo-p${pageIdx}-${idx}-${Math.round(l.x)}-${Math.round(l.y)}`,
            pageIndex: pageIdx,
            source: 'ocr',
            origX: l.x,
            origY: l.y,
            origWidth: l.width,
            origHeight: l.height,
            origBaselineX: l.x,
            origBaselineY: l.baselineY,
            origCoverRects: [
              {
                x: Math.max(0, l.x - 0.5),
                y: Math.max(0, l.y - 0.35),
                width: l.width + 1.0,
                height: l.height + 0.7,
              },
            ],
            rotation: 0,
            origText: l.text,
            origFontSize: l.fontSize,
            origFontFamily: calibrated.fontFamily,
            origFontWeight: detectedBold ? 700 : 400,
            origBold: detectedBold,
            origItalic: false,
            origUnderline: l.underline,
            underlineOffset: l.underlineOffset,
            underlineThickness: l.underlineThickness,
            origColor: l.textColor,
            origBgColor: l.bgColor,
            origLetterSpacing: calibrated.letterSpacing,
            isTexturedBg: false,
            text: l.text,
            x: l.x,
            y: l.y,
            width: l.width,
            height: l.height,
            fontSize: l.fontSize,
            fontFamily: calibrated.fontFamily,
            fontWeight: detectedBold ? 700 : 400,
            bold: detectedBold,
            italic: false,
            underline: l.underline,
            color: l.textColor,
            letterSpacing: calibrated.letterSpacing,
            coverMode: inpaintDataUrl ? 'inpaint' : 'auto-solid',
            coverColor: l.bgColor,
            inpaintDataUrl,
            isModified: false,
            isDeleted: false,
          };
        });

        preloadedBlocks[pageIdx] = groupBlocksIntoParagraphs(
          lineBlocks,
          cleanColorCanvas,
          renderScale
        );
      }
    }
  } finally {
    await worker.terminate();
  }

  onProgress?.({
    pageIndex: totalPages - 1,
    totalPages,
    stage: 'build',
    progress: 1,
  });

  const pdfBytes = await pdfDoc.save();
  const baseName = drafts[0].fileName.replace(/\.[^.]+$/, '') || 'scanned-a4';

  return {
    pdfBytes,
    fileName: `${baseName}-a4.pdf`,
    preloadedBlocks: mode === 'clean-scan' ? preloadedBlocks : undefined,
    recognizedLinesCount,
  };
}
