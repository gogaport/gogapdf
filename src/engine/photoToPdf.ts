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

  // 1. Estimate smooth local paper illumination on a 1/16 downscaled grid using max-filter (morphological dilation)
  // so dark ink text never pulls down the estimated paper brightness!
  const bw = Math.max(24, Math.round(w / 16));
  const bh = Math.max(24, Math.round(h / 16));
  const bgSmall = document.createElement('canvas');
  bgSmall.width = bw;
  bgSmall.height = bh;
  const bgSmallCtx = bgSmall.getContext('2d', { willReadFrequently: true })!;
  bgSmallCtx.drawImage(warpedCanvas, 0, 0, bw, bh);
  const smallImg = bgSmallCtx.getImageData(0, 0, bw, bh);
  const sd = smallImg.data;

  // 3x3 max filter x2 passes -> removes text strokes, preserves local shadow gradients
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

  // Smooth box blur pass so illumination transitions seamlessly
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

    // Illumination-normalized RGB (white paper -> ~255, shadows removed, ink colors preserved)
    let nr = (srcPixels[i] / bgR) * 255;
    let ng = (srcPixels[i + 1] / bgG) * 255;
    let nb = (srcPixels[i + 2] / bgB) * 255;

    // Gentle paper-white snap & dark-ink contrast stretch
    const minC = Math.min(nr, ng, nb);
    const maxC = Math.max(nr, ng, nb);
    if (minC > 224 && maxC - minC < 26) {
      nr = 255;
      ng = 255;
      nb = 255;
    } else {
      // Stretch [22..236] -> [0..255] softly so text looks laser-crisp without destroying colors
      nr = clamp(((nr - 18) / 218) * 255, 0, 255);
      ng = clamp(((ng - 18) / 218) * 255, 0, 255);
      nb = clamp(((nb - 18) / 218) * 255, 0, 255);
    }

    cd[i] = nr;
    cd[i + 1] = ng;
    cd[i + 2] = nb;
    cd[i + 3] = 255;

    // OCR canvas: crisp high-contrast grayscale (ideal for Tesseract LSTM)
    const gray = 0.299 * nr + 0.587 * ng + 0.114 * nb;
    const boosted = gray > 218 ? 255 : gray < 95 ? Math.max(0, gray * 0.72) : clamp(((gray - 85) / 133) * 255, 0, 255);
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
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
  color: string;
}

interface ExtractedGraphic {
  x: number;
  y: number;
  width: number;
  height: number;
  pngBytes: Uint8Array;
}

interface DetectedRulesResult {
  rules: VectorRule[];
  rawMask: Uint8Array;
  lineConsumed: Uint8Array;
  gw: number;
  gh: number;
}

/**
 * Detect continuous horizontal and vertical vector rules (table borders, dividers, signature lines)
 * BEFORE running OCR so we can erase them cleanly from the OCR canvas (preventing table borders
 * from corrupting cell text recognition!) while keeping them as crisp PDF vector lines.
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
      if (r < 215 || g < 215 || b < 215) {
        rawMask[gy * gw + gx] = 1;
      }
    }
  }

  const rules: VectorRule[] = [];

  const sampleRuleColor = (sx0: number, sy0: number, sx1: number, sy1: number): string => {
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = clamp(Math.round(sx0 + (sx1 - sx0) * t), 0, w - 1);
      const py = clamp(Math.round(sy0 + (sy1 - sy0) * t), 0, h - 1);
      const idx = (py * w + px) * 4;
      if (imgData[idx] < 220 || imgData[idx + 1] < 220 || imgData[idx + 2] < 220) {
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

  // Helper: verify a candidate rule is a genuine neutral line (not a colored stamp arc)
  const isNeutralRuleColor = (hex: string): boolean => {
    const { r, g, b } = hexToRgb(hex);
    return Math.max(r, g, b) - Math.min(r, g, b) < 55;
  };

  // 1. Detect continuous horizontal table lines / dividers BEFORE text masking so table borders
  // adjacent to text survive 100% intact! Strict continuity (gap <= 1) + clean top/bottom bands
  // guarantee text lines are NEVER falsely detected as rules.
  const minHorizLen = Math.max(70, Math.round(gw * 0.1));
  interface RawSeg { start: number; end: number; pos: number; thickness: number }
  const hSegs: RawSeg[] = [];

  for (let gy = borderMargin; gy < gh - borderMargin; gy++) {
    let runStart = -1;
    let gap = 0;
    for (let gx = borderMargin; gx < gw - borderMargin; gx++) {
      if (rawMask[gy * gw + gx]) {
        if (runStart === -1) runStart = gx;
        gap = 0;
      } else if (runStart !== -1) {
        gap++;
        if (gap > 1) {
          const runEnd = gx - gap;
          if (runEnd - runStart >= minHorizLen) {
            hSegs.push({ start: runStart, end: runEnd, pos: gy, thickness: 1 });
          }
          runStart = -1;
          gap = 0;
        }
      }
    }
    if (runStart !== -1 && gw - borderMargin - 1 - runStart >= minHorizLen) {
      hSegs.push({ start: runStart, end: gw - borderMargin - 1, pos: gy, thickness: 1 });
    }
  }

  // Merge vertically adjacent horizontal line segments into crisp vector rules
  const mergedH: RawSeg[] = [];
  for (const seg of hSegs) {
    const match = mergedH.find(
      (m) =>
        Math.abs(seg.pos - (m.pos + m.thickness - 1)) <= 2 &&
        Math.abs(m.start - seg.start) <= 12 &&
        Math.abs(m.end - seg.end) <= 12
    );
    if (match) {
      match.start = Math.min(match.start, seg.start);
      match.end = Math.max(match.end, seg.end);
      match.thickness = Math.max(match.thickness, seg.pos - match.pos + 1);
    } else {
      mergedH.push({ ...seg });
    }
  }
  for (const m of mergedH) {
    if (m.thickness > 5) continue;
    // Reject text x-height slices: a real horizontal rule has mostly white space 3 grid rows above & below
    const span = Math.max(1, m.end - m.start + 1);
    const aboveY = Math.max(0, m.pos - 3);
    const belowY = Math.min(gh - 1, m.pos + m.thickness + 2);
    let aboveInk = 0;
    let belowInk = 0;
    for (let gx = m.start; gx <= m.end; gx++) {
      if (rawMask[aboveY * gw + gx]) aboveInk++;
      if (rawMask[belowY * gw + gx]) belowInk++;
    }
    if (aboveInk / span > 0.35 || belowInk / span > 0.35) continue;

    const midY = (m.pos + (m.thickness - 1) / 2) * 2;
    const x1 = m.start * 2;
    const x2 = m.end * 2;
    const ruleColor = sampleRuleColor(x1, midY, x2, midY);
    if (!isNeutralRuleColor(ruleColor)) continue;

    rules.push({
      x1: x1 * pxToPt,
      y1: midY * pxToPt,
      x2: x2 * pxToPt,
      y2: midY * pxToPt,
      thickness: clamp(m.thickness * 2 * pxToPt, 0.55, 2.2),
      color: ruleColor,
    });
    for (let gy = Math.max(0, m.pos - 2); gy <= Math.min(gh - 1, m.pos + m.thickness + 1); gy++) {
      for (let gx = m.start; gx <= m.end; gx++) {
        lineConsumed[gy * gw + gx] = 1;
      }
    }
  }

  // 2. Detect continuous vertical lines (table column borders) BEFORE text masking
  // Require >= 5.5% page height & neutral ink so curved colored stamp rings never match!
  const minVertLen = Math.max(62, Math.round(gh * 0.055));
  const vSegs: RawSeg[] = [];
  for (let gx = borderMargin; gx < gw - borderMargin; gx++) {
    let runStart = -1;
    let gap = 0;
    for (let gy = borderMargin; gy < gh - borderMargin; gy++) {
      if (rawMask[gy * gw + gx]) {
        if (runStart === -1) runStart = gy;
        gap = 0;
      } else if (runStart !== -1) {
        gap++;
        if (gap > 1) {
          const runEnd = gy - gap;
          if (runEnd - runStart >= minVertLen) {
            vSegs.push({ start: runStart, end: runEnd, pos: gx, thickness: 1 });
          }
          runStart = -1;
          gap = 0;
        }
      }
    }
    if (runStart !== -1 && gh - borderMargin - 1 - runStart >= minVertLen) {
      vSegs.push({ start: runStart, end: gh - borderMargin - 1, pos: gx, thickness: 1 });
    }
  }

  const mergedV: RawSeg[] = [];
  for (const seg of vSegs) {
    const match = mergedV.find(
      (m) =>
        Math.abs(seg.pos - (m.pos + m.thickness - 1)) <= 2 &&
        Math.abs(m.start - seg.start) <= 12 &&
        Math.abs(m.end - seg.end) <= 12
    );
    if (match) {
      match.start = Math.min(match.start, seg.start);
      match.end = Math.max(match.end, seg.end);
      match.thickness = Math.max(match.thickness, seg.pos - match.pos + 1);
    } else {
      mergedV.push({ ...seg });
    }
  }
  for (const m of mergedV) {
    if (m.thickness > 5) continue;
    const span = Math.max(1, m.end - m.start + 1);
    const leftX = Math.max(0, m.pos - 3);
    const rightX = Math.min(gw - 1, m.pos + m.thickness + 2);
    let leftInk = 0;
    let rightInk = 0;
    for (let gy = m.start; gy <= m.end; gy++) {
      if (rawMask[gy * gw + leftX]) leftInk++;
      if (rawMask[gy * gw + rightX]) rightInk++;
    }
    if (leftInk / span > 0.35 || rightInk / span > 0.35) continue;

    const midX = (m.pos + (m.thickness - 1) / 2) * 2;
    const y1 = m.start * 2;
    const y2 = m.end * 2;
    const ruleColor = sampleRuleColor(midX, y1, midX, y2);
    if (!isNeutralRuleColor(ruleColor)) continue;

    rules.push({
      x1: midX * pxToPt,
      y1: y1 * pxToPt,
      x2: midX * pxToPt,
      y2: y2 * pxToPt,
      thickness: clamp(m.thickness * 2 * pxToPt, 0.55, 2.2),
      color: ruleColor,
    });
    for (let gx = Math.max(0, m.pos - 2); gx <= Math.min(gw - 1, m.pos + m.thickness + 1); gx++) {
      for (let gy = m.start; gy <= m.end; gy++) {
        lineConsumed[gy * gw + gx] = 1;
      }
    }
  }

  return { rules, rawMask, lineConsumed, gw, gh };
}

/**
 * Paint white over detected table borders & horizontal dividers on the OCR-only canvas
 * BEFORE running Tesseract so table lines never merge into adjacent text or corrupt cell recognition!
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
  ctx.lineCap = 'square';
  for (const rule of rules) {
    ctx.lineWidth = Math.max(8, rule.thickness * renderScale + 6);
    ctx.beginPath();
    ctx.moveTo(rule.x1 * renderScale, rule.y1 * renderScale);
    ctx.lineTo(rule.x2 * renderScale, rule.y2 * renderScale);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Extract non-text, non-line graphic regions (stamps, logos, signatures, QR codes)
 * from the cleaned white-paper A4 canvas while excluding all OCR text boxes and vector rules.
 */
async function extractNonTextGraphics(
  cleanCanvas: HTMLCanvasElement,
  pxToPt: number,
  detectedRules: DetectedRulesResult,
  textBoxesPx: Array<{ x0: number; y0: number; x1: number; y1: number }>
): Promise<ExtractedGraphic[]> {
  const w = cleanCanvas.width;
  const h = cleanCanvas.height;
  const { rawMask, lineConsumed, gw, gh } = detectedRules;
  if (gw === 0 || gh === 0) return [];

  // Mask out OCR text boxes from a working copy for non-text graphic discovery
  const mask = new Uint8Array(rawMask);
  for (const tb of textBoxesPx) {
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
      });

      if (graphics.length >= 16) break; // safety cap
    }
  }

  return graphics;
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
    // True bold headings/cells have >= 23% thicker stems than regular body text on the same photo
    if (visual.stemRatio >= pageBaselineStem * 1.23) return true;
    // Larger title lines (>= 1.25x body size) with moderately heavier strokes are also bold
    if (fontSize >= medianBodyFs * 1.25 && visual.stemRatio >= pageBaselineStem * 1.1) return true;
    return false;
  }
  return isVisuallyBold(visual, pageBaselineStem);
}

/**
 * Normalize minor OCR bounding-box height jitter across lines of the same visual size
 * (e.g., 10.0, 10.5, 11.0, 10.5 -> uniform 10.5pt) so paragraphs look publication-crisp
 * and automatically group into single editable paragraphs when opened in gogaPDF!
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
    if (line.fontSize <= anchor * 1.15 && line.fontSize - anchor <= 1.6) {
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

      // 2.5 Detect vector table borders/dividers BEFORE OCR and erase them from the OCR-only canvas
      // so black table gridlines never merge with cell text or distort bounding-box heights!
      const detectedRules = detectVectorRules(cleanColorCanvas, pxToPt);
      eraseRulesFromOcrCanvas(ocrCanvas, detectedRules.rules, renderScale);

      // 3. OCR on high-contrast, rule-free enhanced A4 canvas
      const ocrResult = await worker.recognize(ocrCanvas, {}, { blocks: true, text: true });
      const blocksData = ocrResult.data.blocks ?? [];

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

            // Split a single Tesseract line into separate table columns whenever there's a wide horizontal gap!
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

              // Use cap-height above baseline (immune to descenders like 'p'/'g'/'y' AND table borders!)
              const wordHeightPt = seg.wordMedH * pxToPt;
              const hasCapOrAsc = /[A-ZА-ЯЁ0-9bdfhkltб]/.test(text);
              const hasDesc = /[gjpqyруфцщд]/.test(text);
              let rawFs: number;
              if (lineBaselinePt !== null && hasCapOrAsc && baselineY - y >= 4) {
                rawFs = (baselineY - y) / 0.76;
              } else if (hasCapOrAsc && hasDesc) {
                rawFs = wordHeightPt * 0.82;
              } else if (hasCapOrAsc) {
                rawFs = wordHeightPt * 1.02;
              } else {
                rawFs = wordHeightPt * 1.2;
              }
              if (
                line.rowAttributes?.row_height &&
                line.rowAttributes.row_height > 4 &&
                line.rowAttributes.row_height < seg.wordMedH * 1.45
              ) {
                const rowAttrFs = line.rowAttributes.row_height * pxToPt * 0.96;
                rawFs = Math.min(rawFs, rowAttrFs * 1.15);
              }
              const fontSize = Math.max(6.5, Math.min(48, Math.round(rawFs * 2) / 2));

              const colors = sampleBoxColors(cleanColorCanvas, renderScale, x, y, width, height);
              const visual = measureVisualBoldness(
                cleanColorCanvas,
                renderScale,
                x,
                y,
                width,
                height,
                fontSize,
                colors.bgColor,
                colors.textColor
              );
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
                visual,
                underline: ul.underlined,
                underlineOffset: ul.underlined ? ul.offset : undefined,
                underlineThickness: ul.underlined ? ul.thickness : undefined,
                rawBboxPx: { x0: seg.x0, y0: seg.y0, x1: seg.x1, y1: seg.y1 },
              });
            }
          }
        }
      }

      recognizedLinesCount += detectedLines.length;

      // Normalize minor per-line OCR height jitter so paragraphs share uniform typographic sizes
      normalizePhotoFontSizes(detectedLines);

      // Determine page-wide median body font size and baseline regular stroke thickness
      const bodySizes = detectedLines
        .map((l) => l.fontSize)
        .sort((a, b) => a - b);
      const medianBodyFs =
        bodySizes.length > 0 ? bodySizes[Math.floor(bodySizes.length * 0.45)] : 11;

      const stems = detectedLines
        .filter((l) => l.visual.samples >= 6 && l.visual.stemRatio > 0.04)
        .map((l) => l.visual.stemRatio)
        .sort((a, b) => a - b);
      const pageBaselineStem =
        stems.length >= 3 ? stems[Math.floor(stems.length * 0.25)] : undefined;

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

        // 1. Extract & draw non-text graphics (logos, blue stamps, signatures) and pre-detected vector rules
        const graphics = await extractNonTextGraphics(
          cleanColorCanvas,
          pxToPt,
          detectedRules,
          detectedLines.map((l) => l.rawBboxPx)
        );

        for (const gfx of graphics) {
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

          // Fit-check fontSize gently ONLY if text would overflow its measured column or page edge
          let finalFs = l.fontSize;
          if (safeText.length >= 2) {
            const naturalW = activeFont.widthOfTextAtSize(safeText, finalFs);
            const maxAllowedW = Math.min(l.width * 1.12, pageW - drawX - 8);
            if (naturalW > maxAllowedW && maxAllowedW > 8) {
              finalFs = Math.max(
                6.5,
                Math.round(((finalFs * maxAllowedW) / naturalW) * 2) / 2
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
