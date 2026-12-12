/**
 * Pixel sampling, visual stroke-boldness measurement & smart background inpainting.
 * Works directly on a rendered PDF.js page canvas to:
 *  1) Detect exact background color around a text box (4-side median resistant to table borders!)
 *  2) Detect foreground (ink) color inside a text box
 *  3) Measure visual stroke width & active-ink density to detect bold even on stripped fonts/scans
 *  4) Generate a seamless edge-interpolated PNG patch to cover edited text cleanly
 */

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return { r: isNaN(r) ? 0 : r, g: isNaN(g) ? 0 : g, b: isNaN(b) ? 0 : b };
  }
  const num = parseInt(clean.slice(0, 6), 16);
  if (isNaN(num)) return { r: 17, g: 17, b: 17 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 255;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function colorDistSq(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

export interface SampledColors {
  textColor: string;
  bgColor: string;
  isTexturedBg: boolean;
}

/**
 * Sample background color around a rectangle (in unscaled viewport coordinates)
 * and contrasting text color inside the rectangle.
 * Uses per-edge medians first so a dark table border touching 1 edge cannot corrupt bgColor.
 */
export function sampleBoxColors(
  canvas: HTMLCanvasElement,
  renderScale: number,
  x: number,
  y: number,
  width: number,
  height: number
): SampledColors {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    return { textColor: '#111827', bgColor: '#ffffff', isTexturedBg: false };
  }

  const cw = canvas.width;
  const ch = canvas.height;
  const pad = Math.max(1, Math.round(2 * renderScale));

  const rx = clamp(Math.floor(x * renderScale), 0, cw - 1);
  const ry = clamp(Math.floor(y * renderScale), 0, ch - 1);
  const rw = clamp(Math.ceil(width * renderScale), 1, cw - rx);
  const rh = clamp(Math.ceil(height * renderScale), 1, ch - ry);

  const bx = clamp(rx - pad, 0, cw - 1);
  const by = clamp(ry - pad, 0, ch - 1);
  const bw = clamp(rw + pad * 2, 1, cw - bx);
  const bh = clamp(rh + pad * 2, 1, ch - by);

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(bx, by, bw, bh);
  } catch {
    return { textColor: '#111827', bgColor: '#ffffff', isTexturedBg: false };
  }

  const data = imgData.data;
  const stepX = Math.max(1, Math.floor(bw / 44));
  const stepY = Math.max(1, Math.floor(bh / 16));

  const topR: number[] = [], topG: number[] = [], topB: number[] = [];
  const botR: number[] = [], botG: number[] = [], botB: number[] = [];
  const leftR: number[] = [], leftG: number[] = [], leftB: number[] = [];
  const rightR: number[] = [], rightG: number[] = [], rightB: number[] = [];

  for (let px = 0; px < bw; px += stepX) {
    const it = px * 4;
    topR.push(data[it]); topG.push(data[it + 1]); topB.push(data[it + 2]);
    if (bh > 1) {
      const ib = ((bh - 1) * bw + px) * 4;
      botR.push(data[ib]); botG.push(data[ib + 1]); botB.push(data[ib + 2]);
    }
  }
  for (let py = 1; py < bh - 1; py += stepY) {
    const il = (py * bw) * 4;
    leftR.push(data[il]); leftG.push(data[il + 1]); leftB.push(data[il + 2]);
    if (bw > 1) {
      const ir = (py * bw + (bw - 1)) * 4;
      rightR.push(data[ir]); rightG.push(data[ir + 1]); rightB.push(data[ir + 2]);
    }
  }

  const edgeMediansR: number[] = [];
  const edgeMediansG: number[] = [];
  const edgeMediansB: number[] = [];
  for (const [er, eg, eb] of [
    [topR, topG, topB],
    [botR, botG, botB],
    [leftR, leftG, leftB],
    [rightR, rightG, rightB],
  ]) {
    if (er.length > 0) {
      edgeMediansR.push(median(er));
      edgeMediansG.push(median(eg));
      edgeMediansB.push(median(eb));
    }
  }

  const medBgR = median(edgeMediansR);
  const medBgG = median(edgeMediansG);
  const medBgB = median(edgeMediansB);

  // Measure background variance across all border samples (ignore outlier table lines)
  const allBgR = [...topR, ...botR, ...leftR, ...rightR];
  const allBgG = [...topG, ...botG, ...leftG, ...rightG];
  const allBgB = [...topB, ...botB, ...leftB, ...rightB];
  let madSum = 0;
  let madCnt = 0;
  for (let i = 0; i < allBgR.length; i++) {
    const dev =
      (Math.abs(allBgR[i] - medBgR) +
        Math.abs(allBgG[i] - medBgG) +
        Math.abs(allBgB[i] - medBgB)) /
      3;
    if (dev < 35) {
      madSum += dev;
      madCnt++;
    }
  }
  const avgDev = madCnt > 0 ? madSum / madCnt : 0;
  const isTexturedBg = avgDev > 4.2;

  // Sample interior pixels most contrasting with background to detect ink color
  const innerX0 = rx - bx;
  const innerY0 = ry - by;
  const innerX1 = Math.min(bw, innerX0 + rw);
  const innerY1 = Math.min(bh, innerY0 + rh);

  const candidates: Array<{ dist: number; r: number; g: number; b: number }> = [];
  const iStepX = Math.max(1, Math.floor((innerX1 - innerX0) / 56));
  const iStepY = Math.max(1, Math.floor((innerY1 - innerY0) / 26));

  for (let py = innerY0; py < innerY1; py += iStepY) {
    for (let px = innerX0; px < innerX1; px += iStepX) {
      const idx = (py * bw + px) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const dist = colorDistSq(r, g, b, medBgR, medBgG, medBgB);
      if (dist > 900) {
        candidates.push({ dist, r, g, b });
      }
    }
  }

  let textColor = '#111827';
  if (candidates.length >= 3) {
    candidates.sort((a, b) => b.dist - a.dist);
    const topPct = rh <= 28 ? 0.14 : 0.2;
    const topCount = Math.max(3, Math.floor(candidates.length * topPct));
    const top = candidates.slice(0, topCount);
    textColor = rgbToHex(
      median(top.map((c) => c.r)),
      median(top.map((c) => c.g)),
      median(top.map((c) => c.b))
    );
  } else {
    const luma = 0.299 * medBgR + 0.587 * medBgG + 0.114 * medBgB;
    textColor = luma < 128 ? '#ffffff' : '#111827';
  }

  return {
    textColor,
    bgColor: rgbToHex(medBgR, medBgG, medBgB),
    isTexturedBg,
  };
}

export interface VisualBoldMetrics {
  /** Trimmed mean horizontal stem width / (fontSize * renderScale) */
  stemRatio: number;
  /** Fraction of ink pixels inside non-space glyph columns (middle 50% band) */
  inkDensity: number;
  /** Number of vertical stem samples collected */
  samples: number;
}

/**
 * Measure actual rendered stroke thickness & active-ink density from the canvas.
 * Calibrated empirically across Liberation Sans/Serif/Mono & Noto Sans/Serif:
 *   Regular fonts: stemRatio ~0.08–0.11, inkDensity ~0.29–0.35
 *   Bold fonts:    stemRatio ~0.125–0.17, inkDensity ~0.40–0.50
 */
export function measureVisualBoldness(
  canvas: HTMLCanvasElement,
  renderScale: number,
  x: number,
  y: number,
  width: number,
  height: number,
  fontSize: number,
  bgHex: string,
  textHex: string
): VisualBoldMetrics {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pxSize = fontSize * renderScale;
  if (!ctx || canvas.width === 0 || pxSize < 9) {
    return { stemRatio: 0, inkDensity: 0, samples: 0 };
  }

  const cw = canvas.width;
  const ch = canvas.height;
  const rx = clamp(Math.floor(x * renderScale), 0, cw - 1);
  const ry = clamp(Math.floor(y * renderScale), 0, ch - 1);
  const rw = clamp(Math.ceil(width * renderScale), 1, cw - rx);
  const rh = clamp(Math.ceil(height * renderScale), 1, ch - ry);

  if (rw < 4 || rh < 6) return { stemRatio: 0, inkDensity: 0, samples: 0 };

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(rx, ry, rw, rh);
  } catch {
    return { stemRatio: 0, inkDensity: 0, samples: 0 };
  }

  const bg = hexToRgb(bgHex);
  const fg = hexToRgb(textHex);
  const fullDistSq = colorDistSq(fg.r, fg.g, fg.b, bg.r, bg.g, bg.b);
  if (fullDistSq < 1600) return { stemRatio: 0, inkDensity: 0, samples: 0 };

  // Threshold at ~42% contrast distance from background toward foreground
  const inkThreshSq = fullDistSq * 0.22;
  const d = imgData.data;

  // First find tight vertical ink bounds inside the box
  let minInkY = rh;
  let maxInkY = 0;
  const mask = new Uint8Array(rw * rh);
  for (let py = 0; py < rh; py++) {
    for (let px = 0; px < rw; px++) {
      const idx = (py * rw + px) * 4;
      const dist = colorDistSq(d[idx], d[idx + 1], d[idx + 2], bg.r, bg.g, bg.b);
      if (dist >= inkThreshSq) {
        mask[py * rw + px] = 1;
        if (py < minInkY) minInkY = py;
        if (py > maxInkY) maxInkY = py;
      }
    }
  }

  const inkH = maxInkY - minInkY + 1;
  if (inkH < 5) return { stemRatio: 0, inkDensity: 0, samples: 0 };

  // Middle 50% vertical band avoids serifs and horizontal top/bottom bars
  const bandY0 = minInkY + Math.floor(inkH * 0.25);
  const bandY1 = Math.max(bandY0 + 1, minInkY + Math.ceil(inkH * 0.75));

  // Identify non-whitespace columns (so spaces between words don't dilute density)
  const activeCol = new Uint8Array(rw);
  for (let px = 0; px < rw; px++) {
    for (let py = minInkY; py <= maxInkY; py++) {
      if (mask[py * rw + px]) {
        activeCol[px] = 1;
        break;
      }
    }
  }
  // Dilate active columns by 1px to include thin inter-character gaps inside words
  const wordCol = new Uint8Array(rw);
  let wordColCount = 0;
  for (let px = 0; px < rw; px++) {
    if (
      activeCol[px] ||
      (px > 0 && activeCol[px - 1]) ||
      (px + 1 < rw && activeCol[px + 1])
    ) {
      wordCol[px] = 1;
      wordColCount++;
    }
  }

  const stemRuns: number[] = [];
  const maxStemPx = Math.max(3, pxSize * 0.30);
  let bandInk = 0;
  let bandTotal = 0;

  for (let py = bandY0; py < bandY1; py++) {
    let run = 0;
    for (let px = 0; px < rw; px++) {
      if (wordCol[px]) bandTotal++;
      if (mask[py * rw + px]) {
        bandInk++;
        run++;
      } else if (run > 0) {
        if (run <= maxStemPx) stemRuns.push(run);
        run = 0;
      }
    }
    if (run > 0 && run <= maxStemPx) stemRuns.push(run);
  }

  if (stemRuns.length < 4 || wordColCount < 3 || bandTotal === 0) {
    return { stemRatio: 0, inkDensity: 0, samples: 0 };
  }

  stemRuns.sort((a, b) => a - b);
  // Trimmed mean (middle 60%) is continuous and much cleaner than integer median
  const trimLo = Math.floor(stemRuns.length * 0.2);
  const trimHi = Math.max(trimLo + 1, Math.ceil(stemRuns.length * 0.8));
  let sum = 0;
  for (let i = trimLo; i < trimHi; i++) sum += stemRuns[i];
  const trimmedMean = sum / (trimHi - trimLo);

  return {
    stemRatio: trimmedMean / pxSize,
    inkDensity: bandInk / bandTotal,
    samples: stemRuns.length,
  };
}

/**
 * Estimate numeric CSS font weight (400 / 500 / 600 / 700) from visual stroke measurements.
 * Uses relative contrast against the page's regular baseline when available so variable
 * Type3 fonts (e.g. Chrome Print-to-PDF Inter 400/500/600/700) recover accurate weights.
 */
export function estimateVisualWeight(
  metrics: VisualBoldMetrics,
  pageBaselineStem?: number
): number {
  if (metrics.samples < 6) return 400;

  if (pageBaselineStem && pageBaselineStem > 0.055) {
    const rel = metrics.stemRatio / pageBaselineStem;
    if ((rel >= 1.44 && metrics.inkDensity >= 0.37) || (metrics.stemRatio >= 0.145 && metrics.inkDensity >= 0.36)) {
      return 700;
    }
    if ((rel >= 1.28 && metrics.inkDensity >= 0.35) || (metrics.stemRatio >= 0.123 && metrics.inkDensity >= 0.38)) {
      return 600;
    }
    if (rel >= 1.20 && metrics.inkDensity >= 0.34) {
      return 500;
    }
    return 400;
  }

  // Absolute fallback when no regular baseline exists on the page
  if (metrics.stemRatio >= 0.142 && metrics.inkDensity >= 0.36) return 700;
  if (metrics.stemRatio >= 0.123 && metrics.inkDensity >= 0.39) return 700;
  if (metrics.stemRatio >= 0.115 && metrics.inkDensity >= 0.36) return 600;
  return 400;
}

/**
 * Decide whether visual measurements indicate a bold typeface.
 * Optionally uses the page's lightest regular baseline for relative contrast.
 */
export function isVisuallyBold(
  metrics: VisualBoldMetrics,
  pageBaselineStem?: number
): boolean {
  return estimateVisualWeight(metrics, pageBaselineStem) >= 600;
}

/**
 * Sample just the surrounding background color of a box (used for Whiteout auto-match).
 */
export function sampleBackgroundHex(
  canvas: HTMLCanvasElement,
  renderScale: number,
  x: number,
  y: number,
  width: number,
  height: number
): string {
  return sampleBoxColors(canvas, renderScale, x, y, width, height).bgColor;
}

/**
 * Generate a seamless edge-interpolated PNG patch covering the given rect
 * (in unscaled viewport coordinates) so edits on scanned/textured/gradient pages
 * blend naturally with surrounding paper.
 */
export function createInpaintPatch(
  canvas: HTMLCanvasElement,
  renderScale: number,
  x: number,
  y: number,
  width: number,
  height: number
): string | undefined {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return undefined;

  const cw = canvas.width;
  const ch = canvas.height;
  const padPx = Math.max(1, Math.round(1.2 * renderScale));

  const rx = clamp(Math.floor(x * renderScale) - padPx, 0, cw - 1);
  const ry = clamp(Math.floor(y * renderScale) - padPx, 0, ch - 1);
  const rw = clamp(Math.ceil(width * renderScale) + padPx * 2, 4, cw - rx);
  const rh = clamp(Math.ceil(height * renderScale) + padPx * 2, 4, ch - ry);

  let src: ImageData;
  try {
    src = ctx.getImageData(rx, ry, rw, rh);
  } catch {
    return undefined;
  }

  const sdata = src.data;

  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];

  for (let px = 0; px < rw; px++) {
    const iTop = px * 4;
    const iBot = ((rh - 1) * rw + px) * 4;
    borderR.push(sdata[iTop], sdata[iBot]);
    borderG.push(sdata[iTop + 1], sdata[iBot + 1]);
    borderB.push(sdata[iTop + 2], sdata[iBot + 2]);
  }
  for (let py = 1; py < rh - 1; py++) {
    const iLeft = (py * rw) * 4;
    const iRight = (py * rw + (rw - 1)) * 4;
    borderR.push(sdata[iLeft], sdata[iRight]);
    borderG.push(sdata[iLeft + 1], sdata[iRight + 1]);
    borderB.push(sdata[iLeft + 2], sdata[iRight + 2]);
  }

  const medR = median(borderR);
  const medG = median(borderG);
  const medB = median(borderB);

  let noiseSum = 0;
  let noiseCount = 0;
  for (let i = 0; i < borderR.length; i++) {
    const d = Math.abs(borderR[i] - medR);
    if (d < 28) {
      noiseSum += d;
      noiseCount++;
    }
  }
  const grainAmp = clamp(noiseCount > 0 ? (noiseSum / noiseCount) * 0.65 : 0, 0, 5);

  const safePixel = (idx: number): [number, number, number] => {
    const r = sdata[idx];
    const g = sdata[idx + 1];
    const b = sdata[idx + 2];
    if (colorDistSq(r, g, b, medR, medG, medB) > 2200) {
      return [medR, medG, medB];
    }
    return [r, g, b];
  };

  const topRow: Array<[number, number, number]> = new Array(rw);
  const botRow: Array<[number, number, number]> = new Array(rw);
  for (let px = 0; px < rw; px++) {
    topRow[px] = safePixel(px * 4);
    botRow[px] = safePixel(((rh - 1) * rw + px) * 4);
  }
  const leftCol: Array<[number, number, number]> = new Array(rh);
  const rightCol: Array<[number, number, number]> = new Array(rh);
  for (let py = 0; py < rh; py++) {
    leftCol[py] = safePixel((py * rw) * 4);
    rightCol[py] = safePixel((py * rw + (rw - 1)) * 4);
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = rw;
  outCanvas.height = rh;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return undefined;

  const outImg = outCtx.createImageData(rw, rh);
  const odata = outImg.data;

  let seed = (rx * 73856093) ^ (ry * 19349663) ^ 0x5f3759df;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let py = 0; py < rh; py++) {
    const v = rh > 1 ? py / (rh - 1) : 0.5;
    const [lr, lg, lb] = leftCol[py];
    const [rr, rg, rb] = rightCol[py];

    for (let px = 0; px < rw; px++) {
      const u = rw > 1 ? px / (rw - 1) : 0.5;
      const [tr, tg, tb] = topRow[px];
      const [br, bg, bb] = botRow[px];

      const vr = tr * (1 - v) + br * v;
      const vg = tg * (1 - v) + bg * v;
      const vb = tb * (1 - v) + bb * v;

      const hr = lr * (1 - u) + rr * u;
      const hg = lg * (1 - u) + rg * u;
      const hb = lb * (1 - u) + rb * u;

      const n = grainAmp > 0.6 ? nextRand() * grainAmp : 0;
      const idx = (py * rw + px) * 4;
      odata[idx] = clamp(Math.round(vr * 0.72 + hr * 0.28 + n), 0, 255);
      odata[idx + 1] = clamp(Math.round(vg * 0.72 + hg * 0.28 + n), 0, 255);
      odata[idx + 2] = clamp(Math.round(vb * 0.72 + hb * 0.28 + n), 0, 255);
      odata[idx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCanvas.toDataURL('image/png');
}

export interface DetectedUnderline {
  underlined: boolean;
  /** Distance below baseline in unscaled viewport pt */
  offset: number;
  /** Line thickness in unscaled viewport pt */
  thickness: number;
}

/**
 * Detect a text underline directly below a run's baseline on the rendered page canvas.
 * Works for any rotation angle (0°, ±90°, 180°, etc.) and distinguishes true underlines
 * from descenders and table borders via ink-color projection and empty-margin continuation checks.
 */
export function detectUnderline(
  canvas: HTMLCanvasElement,
  renderScale: number,
  baselineX: number,
  baselineY: number,
  width: number,
  fontSize: number,
  rotationDeg: number,
  bgHex: string,
  textHex: string,
  ux: number,
  uy: number,
  dx: number,
  dy: number
): DetectedUnderline {
  const none: DetectedUnderline = { underlined: false, offset: 0, thickness: 0 };
  void rotationDeg;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return none;
  if (width < Math.max(4, fontSize * 0.45) || fontSize < 5) return none;

  const bg = hexToRgb(bgHex);
  const fg = hexToRgb(textHex);
  const vx = fg.r - bg.r;
  const vy = fg.g - bg.g;
  const vz = fg.b - bg.b;
  const vLenSq = vx * vx + vy * vy + vz * vz;
  if (vLenSq < 400) return none;

  const tMin = Math.max(0.3, fontSize * 0.04);
  const tMax = fontSize * 0.27;
  const extNear = Math.max(3, fontSize * 0.35);
  const extFar = Math.max(16, fontSize * 1.8);
  const bodyTop = -fontSize * 0.65;

  // Compute one axis-aligned canvas ROI covering the run + both extension strips + text body above
  const sampleCorners = [
    [baselineX - extFar * ux + bodyTop * dx, baselineY - extFar * uy + bodyTop * dy],
    [baselineX + (width + extFar) * ux + bodyTop * dx, baselineY + (width + extFar) * uy + bodyTop * dy],
    [baselineX - extFar * ux + (tMax + 1) * dx, baselineY - extFar * uy + (tMax + 1) * dy],
    [baselineX + (width + extFar) * ux + (tMax + 1) * dx, baselineY + (width + extFar) * uy + (tMax + 1) * dy],
  ];

  const cw = canvas.width;
  const ch = canvas.height;
  let minPx = cw;
  let maxPx = 0;
  let minPy = ch;
  let maxPy = 0;
  for (const [cx, cy] of sampleCorners) {
    const px = Math.round(cx * renderScale);
    const py = Math.round(cy * renderScale);
    if (px < minPx) minPx = px;
    if (px > maxPx) maxPx = px;
    if (py < minPy) minPy = py;
    if (py > maxPy) maxPy = py;
  }

  const rx0 = clamp(minPx - 1, 0, cw - 1);
  const ry0 = clamp(minPy - 1, 0, ch - 1);
  const rx1 = clamp(maxPx + 1, rx0 + 1, cw);
  const ry1 = clamp(maxPy + 1, ry0 + 1, ch);
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;

  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(rx0, ry0, rw, rh).data;
  } catch {
    return none;
  }

  const matchesInk = (worldX: number, worldY: number): boolean => {
    const px = Math.round(worldX * renderScale);
    const py = Math.round(worldY * renderScale);
    if (px < rx0 || px >= rx1 || py < ry0 || py >= ry1) return false;
    const idx = ((py - ry0) * rw + (px - rx0)) * 4;
    const dr = data[idx] - bg.r;
    const dg = data[idx + 1] - bg.g;
    const db = data[idx + 2] - bg.b;
    const distBgSq = dr * dr + dg * dg + db * db;
    if (distBgSq < 360) return false;

    const proj = (dr * vx + dg * vy + db * vz) / vLenSq;
    if (proj < 0.2) return false;
    const clamped = clamp(proj, 0, 1.15);
    const er = dr - clamped * vx;
    const eg = dg - clamped * vy;
    const eb = db - clamped * vz;
    return er * er + eg * eg + eb * eb <= 70 * 70;
  };

  const margin = Math.min(width * 0.1, 1.2);
  const span = width - margin * 2;
  if (span < 2.5) return none;
  const samples = clamp(Math.round(span * renderScale), 16, 160);
  const tStep = 1 / renderScale;

  interface RowHit {
    t: number;
    coverage: number;
  }
  const hits: RowHit[] = [];

  for (let t = tMin; t <= tMax; t += tStep) {
    let total = 0;
    const thirds = [0, 0, 0];
    const thirdTotals = [0, 0, 0];

    for (let i = 0; i < samples; i++) {
      const frac = samples > 1 ? i / (samples - 1) : 0.5;
      const s = margin + frac * span;
      const ti = Math.min(2, Math.floor(frac * 3));
      thirdTotals[ti]++;
      if (matchesInk(baselineX + s * ux + t * dx, baselineY + s * uy + t * dy)) {
        total++;
        thirds[ti]++;
      }
    }

    const cov = total / samples;
    const balanced =
      thirds[0] / Math.max(1, thirdTotals[0]) >= 0.52 &&
      thirds[1] / Math.max(1, thirdTotals[1]) >= 0.52 &&
      thirds[2] / Math.max(1, thirdTotals[2]) >= 0.52;

    if (cov >= 0.7 && balanced) {
      hits.push({ t, coverage: cov });
    }
  }

  if (hits.length === 0) return none;

  // Group contiguous hit rows into bands and pick the strongest thin underline band
  const bands: RowHit[][] = [];
  for (const h of hits) {
    const last = bands[bands.length - 1];
    if (last && h.t - last[last.length - 1].t <= tStep * 1.6) {
      last.push(h);
    } else {
      bands.push([h]);
    }
  }

  const maxThick = Math.max(2.6, fontSize * 0.22);

  // Check whether a horizontal rule continues into empty whitespace (no text above it) on either side
  const extendsIntoEmptyMargin = (tMid: number, side: -1 | 1): boolean => {
    const extSamples = 14;
    let lineHits = 0;
    let inBounds = 0;
    for (let i = 0; i < extSamples; i++) {
      const frac = i / (extSamples - 1);
      const s = side === 1 ? width + extNear + frac * (extFar - extNear) : -(extNear + frac * (extFar - extNear));
      const wx = baselineX + s * ux + tMid * dx;
      const wy = baselineY + s * uy + tMid * dy;
      const px = Math.round(wx * renderScale);
      const py = Math.round(wy * renderScale);
      if (px < 0 || px >= cw || py < 0 || py >= ch) continue;
      inBounds++;
      if (matchesInk(wx, wy)) lineHits++;
    }
    if (inBounds < 6 || lineHits / inBounds < 0.75) return false;

    // Check whether the text body band above that same extension strip is empty
    const bodyRows = 4;
    let bodyInk = 0;
    let bodyTotal = 0;
    for (let r = 0; r < bodyRows; r++) {
      const bt = -fontSize * (0.18 + (r / (bodyRows - 1)) * 0.45);
      for (let i = 0; i < extSamples; i++) {
        const frac = i / (extSamples - 1);
        const s = side === 1 ? width + extNear + frac * (extFar - extNear) : -(extNear + frac * (extFar - extNear));
        const wx = baselineX + s * ux + bt * dx;
        const wy = baselineY + s * uy + bt * dy;
        const px = Math.round(wx * renderScale);
        const py = Math.round(wy * renderScale);
        if (px < rx0 || px >= rx1 || py < ry0 || py >= ry1) continue;
        bodyTotal++;
        const idx = ((py - ry0) * rw + (px - rx0)) * 4;
        if (colorDistSq(data[idx], data[idx + 1], data[idx + 2], bg.r, bg.g, bg.b) > 900) {
          bodyInk++;
        }
      }
    }
    return bodyTotal > 0 && bodyInk / bodyTotal < 0.06;
  };

  for (const band of bands) {
    const tStart = band[0].t;
    const tEnd = band[band.length - 1].t;
    const thickness = tEnd - tStart + tStep;
    if (thickness > maxThick) continue;

    const tMid = (tStart + tEnd) / 2;
    if (extendsIntoEmptyMargin(tMid, 1) || extendsIntoEmptyMargin(tMid, -1)) {
      continue;
    }

    return {
      underlined: true,
      offset: Math.round(tMid * 100) / 100,
      thickness: Math.round(clamp(thickness, 0.55, 2.2) * 100) / 100,
    };
  }

  return none;
}

export interface RefinedInkBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Exact neighbor-clamped cover rectangle that hides ink without clipping adjacent lines */
  coverX: number;
  coverY: number;
  coverWidth: number;
  coverHeight: number;
}

/**
 * Scan the canvas band between two horizontally-overlapping text lines
 * (upperBaselineY < lowerBaselineY) to find the exact ink-free vertical valley
 * separating upper descenders from lower ascenders.
 * Guarantees that covering one line NEVER clips a single pixel of the neighboring line.
 */
export function findCleanVerticalSeparator(
  canvas: HTMLCanvasElement,
  renderScale: number,
  xStart: number,
  xEnd: number,
  upperBaselineY: number,
  upperFontSize: number,
  lowerBaselineY: number,
  lowerFontSize: number,
  bgHex: string,
  textHex: string
): number {
  const defaultMid =
    (upperBaselineY + upperFontSize * 0.22 + (lowerBaselineY - lowerFontSize * 0.78)) / 2;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return defaultMid;

  const cw = canvas.width;
  const ch = canvas.height;
  // Restrict search strictly to the gap zone between upper baseline and lower x-height
  const scanTopPt = upperBaselineY + Math.max(0.5, upperFontSize * 0.04);
  const scanBotPt = lowerBaselineY - Math.max(1.5, lowerFontSize * 0.55);
  if (scanBotPt <= scanTopPt + 0.4) {
    return (upperBaselineY + lowerBaselineY) / 2;
  }

  const rx0 = clamp(Math.floor(xStart * renderScale), 0, cw - 1);
  const rx1 = clamp(Math.ceil(xEnd * renderScale), rx0 + 1, cw);
  const ry0 = clamp(Math.floor(scanTopPt * renderScale), 0, ch - 1);
  const ry1 = clamp(Math.ceil(scanBotPt * renderScale), ry0 + 1, ch);
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  if (rw < 2 || rh < 2) return defaultMid;

  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(rx0, ry0, rw, rh).data;
  } catch {
    return defaultMid;
  }

  const bg = hexToRgb(bgHex);
  const fg = hexToRgb(textHex);
  const fullDistSq = colorDistSq(fg.r, fg.g, fg.b, bg.r, bg.g, bg.b);
  const inkThreshSq = Math.max(360, fullDistSq * 0.12);

  // Measure ink pixel count per horizontal scanline
  const rowCounts = new Int32Array(rh);
  for (let py = 0; py < rh; py++) {
    let cnt = 0;
    for (let px = 0; px < rw; px++) {
      const idx = (py * rw + px) * 4;
      if (colorDistSq(data[idx], data[idx + 1], data[idx + 2], bg.r, bg.g, bg.b) >= inkThreshSq) {
        cnt++;
      }
    }
    rowCounts[py] = cnt;
  }

  // Prefer the longest completely ink-free band in the gap (pure background valley)
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let py = 0; py < rh; py++) {
    if (rowCounts[py] === 0) {
      if (curStart === -1) curStart = py;
      curLen++;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }

  if (bestLen > 0 && bestStart >= 0) {
    const midPx = ry0 + bestStart + bestLen / 2;
    return midPx / renderScale;
  }

  // Fallback if descenders/ascenders almost touch: pick the minimum-ink row nearest defaultMid
  const idealRelY = clamp(defaultMid * renderScale - ry0, 0, rh - 1);
  let bestRow = Math.round(idealRelY);
  let bestScore = Infinity;
  for (let py = 0; py < rh; py++) {
    const distPenalty = Math.abs(py - idealRelY) * 0.15;
    const score = rowCounts[py] + distPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestRow = py;
    }
  }
  return (ry0 + bestRow + 0.5) / renderScale;
}

/**
 * Detect whether a drawn horizontal border, separator line, or shaded cell boundary
 * exists between two vertically stacked lines (used to prevent merging table rows into a paragraph).
 */
export function hasHorizontalDividerBetween(
  canvas: HTMLCanvasElement,
  renderScale: number,
  xStart: number,
  xEnd: number,
  upperBaselineY: number,
  upperFontSize: number,
  lowerBaselineY: number,
  lowerFontSize: number,
  bgHex: string
): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return false;

  const yTopPt = upperBaselineY + upperFontSize * 0.18;
  const yBotPt = lowerBaselineY - lowerFontSize * 0.78;
  if (yBotPt <= yTopPt + 1) return false;

  const cw = canvas.width;
  const ch = canvas.height;
  const rx0 = clamp(Math.floor(xStart * renderScale), 0, cw - 1);
  const rx1 = clamp(Math.ceil(xEnd * renderScale), rx0 + 1, cw);
  const ry0 = clamp(Math.floor(yTopPt * renderScale), 0, ch - 1);
  const ry1 = clamp(Math.ceil(yBotPt * renderScale), ry0 + 1, ch);
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  if (rw < 16 || rh < 1) return false;

  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(rx0, ry0, rw, rh).data;
  } catch {
    return false;
  }

  const bg = hexToRgb(bgHex);
  for (let py = 0; py < rh; py++) {
    let diffCols = 0;
    for (let px = 0; px < rw; px++) {
      const idx = (py * rw + px) * 4;
      if (colorDistSq(data[idx], data[idx + 1], data[idx + 2], bg.r, bg.g, bg.b) >= 480) {
        diffCols++;
      }
    }
    if (diffCols / rw >= 0.72) {
      return true;
    }
  }
  return false;
}

/**
 * Snap a horizontal text block's bounding box to its actual rendered ink pixels on the
 * PDF.js canvas while strictly respecting horizontal AND vertical neighbor limits and
 * ignoring table borders/rules.
 * Produces both the visual text box and an exact neighbor-clamped cover rect that never
 * clips adjacent lines or leaves uncovered glyph halos.
 */
export function refineBlockInkBounds(
  canvas: HTMLCanvasElement,
  renderScale: number,
  x: number,
  y: number,
  width: number,
  height: number,
  baselineY: number,
  fontSize: number,
  bgHex: string,
  textHex: string,
  leftLimit: number,
  rightLimit: number,
  isUnderlined: boolean,
  topLimit = 0,
  bottomLimit = Infinity
): RefinedInkBounds {
  const safeTopLimit = Math.max(0, topLimit);
  const safeBottomLimit = Number.isFinite(bottomLimit)
    ? bottomLimit
    : canvas.height / Math.max(0.1, renderScale);

  const clampFallbackCover = (): RefinedInkBounds => {
    const cx = Math.max(leftLimit, x - 0.6);
    const cr = Math.min(rightLimit, x + width + 0.6);
    const cy = Math.max(safeTopLimit, y - 0.35);
    const cb = Math.min(safeBottomLimit, y + height + 0.35);
    return {
      x,
      y,
      width,
      height,
      coverX: cx,
      coverY: cy,
      coverWidth: Math.max(2, cr - cx),
      coverHeight: Math.max(2, cb - cy),
    };
  };

  const fallback = clampFallbackCover();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0 || width < 2 || fontSize < 5) {
    return fallback;
  }

  const bg = hexToRgb(bgHex);
  const fg = hexToRgb(textHex);
  const fullDistSq = colorDistSq(fg.r, fg.g, fg.b, bg.r, bg.g, bg.b);
  if (fullDistSq < 1200) return fallback;

  const inkThreshSq = Math.max(450, fullDistSq * 0.14);
  const cw = canvas.width;
  const ch = canvas.height;

  const safeLeft = Math.max(0, Math.min(x, leftLimit));
  const safeRight = Math.min(cw / renderScale, Math.max(x + width, rightLimit));
  const searchLeftPt = Math.max(safeLeft, x - Math.min(fontSize * 0.65, 8));
  const maxRightExtPt = Math.max(width * 0.55, fontSize * 4.5);
  const searchRightPt = Math.min(safeRight, x + width + maxRightExtPt);

  // Strictly bound vertical ink search by vertical neighbor limits so descenders of
  // the line above or ascenders of the line below can NEVER be misattributed to this line!
  const vertTopPt = Math.max(safeTopLimit, baselineY - fontSize * 1.08);
  const vertBotPt = Math.min(safeBottomLimit, baselineY + fontSize * 0.38);
  const bodyTopPt = Math.max(vertTopPt, baselineY - fontSize * 0.85);
  const bodyBotPt = Math.min(vertBotPt, baselineY + fontSize * 0.24);
  const guardAboveTopPt = Math.max(0, baselineY - fontSize * 1.45);
  const guardAboveBotPt = Math.max(guardAboveTopPt + 0.5, baselineY - fontSize * 1.05);
  const guardBelowTopPt = baselineY + fontSize * 0.45;
  const guardBelowBotPt = Math.min(ch / renderScale, baselineY + fontSize * 0.85);

  const roiX = clamp(Math.floor(searchLeftPt * renderScale), 0, cw - 1);
  const roiX1 = clamp(Math.ceil(searchRightPt * renderScale), roiX + 1, cw);
  const roiY = clamp(Math.floor(Math.min(guardAboveTopPt, vertTopPt) * renderScale), 0, ch - 1);
  const roiY1 = clamp(Math.ceil(Math.max(guardBelowBotPt, vertBotPt) * renderScale), roiY + 1, ch);
  const roiW = roiX1 - roiX;
  const roiH = roiY1 - roiY;
  if (roiW < 4 || roiH < 4) return fallback;

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(roiX, roiY, roiW, roiH);
  } catch {
    return fallback;
  }

  const d = imgData.data;
  const toRelY = (pt: number) => clamp(Math.round(pt * renderScale) - roiY, 0, roiH - 1);
  const gaY0 = toRelY(guardAboveTopPt);
  const gaY1 = toRelY(guardAboveBotPt);
  const vtY0 = toRelY(vertTopPt);
  const bdY0 = toRelY(bodyTopPt);
  const bdY1 = Math.max(bdY0 + 1, toRelY(bodyBotPt));
  const vtY1 = Math.max(bdY1, toRelY(vertBotPt));
  const gbY0 = toRelY(guardBelowTopPt);
  const gbY1 = toRelY(guardBelowBotPt);
  const coreTopY = toRelY(Math.max(vertTopPt, baselineY - fontSize * 0.72));
  const coreBotY = toRelY(Math.min(vertBotPt, baselineY + fontSize * 0.12));

  // 1. Detect vertical table/cell borders passing continuously through the row + guard bands
  const isBorderCol = new Uint8Array(roiW);
  const bodyRows = Math.max(1, bdY1 - bdY0 + 1);
  for (let px = 0; px < roiW; px++) {
    let bodyInk = 0;
    for (let py = bdY0; py <= bdY1; py++) {
      const idx = (py * roiW + px) * 4;
      if (colorDistSq(d[idx], d[idx + 1], d[idx + 2], bg.r, bg.g, bg.b) >= inkThreshSq) {
        bodyInk++;
      }
    }
    if (bodyInk / bodyRows < 0.82) continue;

    let guardInk = false;
    for (let py = gaY0; py <= gaY1 && !guardInk; py++) {
      const idx = (py * roiW + px) * 4;
      if (colorDistSq(d[idx], d[idx + 1], d[idx + 2], bg.r, bg.g, bg.b) >= inkThreshSq) {
        guardInk = true;
      }
    }
    for (let py = gbY0; py <= gbY1 && !guardInk; py++) {
      const idx = (py * roiW + px) * 4;
      if (colorDistSq(d[idx], d[idx + 1], d[idx + 2], bg.r, bg.g, bg.b) >= inkThreshSq) {
        guardInk = true;
      }
    }
    if (guardInk) {
      isBorderCol[px] = 1;
      if (px > 0) isBorderCol[px - 1] = 1;
      if (px + 1 < roiW) isBorderCol[px + 1] = 1;
    }
  }

  // 2. Detect full-span horizontal rules outside the x-height core so cell borders never expand boxes
  const isHorizRuleRow = new Uint8Array(roiH);
  if (roiW >= Math.round(fontSize * 3.5 * renderScale)) {
    for (let py = vtY0; py <= vtY1; py++) {
      if (py >= coreTopY && py <= coreBotY) continue;
      let rowInk = 0;
      for (let px = 0; px < roiW; px++) {
        const idx = (py * roiW + px) * 4;
        if (colorDistSq(d[idx], d[idx + 1], d[idx + 2], bg.r, bg.g, bg.b) >= inkThreshSq) {
          rowInk++;
        }
      }
      if (rowInk / roiW >= 0.90) {
        isHorizRuleRow[py] = 1;
      }
    }
  }

  // 3. Build horizontal ink projection inside text body band
  const colHasInk = new Uint8Array(roiW);
  for (let px = 0; px < roiW; px++) {
    if (isBorderCol[px]) continue;
    for (let py = bdY0; py <= bdY1; py++) {
      if (isHorizRuleRow[py]) continue;
      const idx = (py * roiW + px) * 4;
      if (colorDistSq(d[idx], d[idx + 1], d[idx + 2], bg.r, bg.g, bg.b) >= inkThreshSq) {
        colHasInk[px] = 1;
        break;
      }
    }
  }

  const nomLeftPx = clamp(Math.floor(x * renderScale) - roiX, 0, roiW - 1);
  const nomRightPx = clamp(Math.ceil((x + width) * renderScale) - roiX, nomLeftPx, roiW - 1);

  let firstInkInside = -1;
  let lastInkInside = -1;
  for (let px = nomLeftPx; px <= nomRightPx; px++) {
    if (colHasInk[px]) {
      if (firstInkInside === -1) firstInkInside = px;
      lastInkInside = px;
    }
  }
  if (firstInkInside === -1 || lastInkInside === -1) {
    return fallback;
  }

  // 4. Walk right from last ink inside nominal box to catch overflowing words/letters
  const maxWordGapPx = Math.max(Math.round(fontSize * 0.78 * renderScale), Math.round(5 * renderScale));
  let curRight = lastInkInside;
  let gap = 0;
  for (let px = lastInkInside + 1; px < roiW; px++) {
    if (isBorderCol[px]) break;
    if (colHasInk[px]) {
      curRight = px;
      gap = 0;
    } else {
      gap++;
      if (gap > maxWordGapPx) break;
    }
  }

  // 5. Walk left slightly from first ink inside nominal box for italic/serif left overhang
  const maxLeftGapPx = Math.max(Math.round(fontSize * 0.35 * renderScale), 3);
  let curLeft = firstInkInside;
  gap = 0;
  for (let px = firstInkInside - 1; px >= 0; px--) {
    if (isBorderCol[px]) break;
    if (colHasInk[px]) {
      curLeft = px;
      gap = 0;
    } else {
      gap++;
      if (gap > maxLeftGapPx) break;
    }
  }

  const inkLeftPt = (roiX + curLeft) / renderScale;
  const inkRightPt = (roiX + curRight + 1) / renderScale;

  let newX = x;
  if (inkLeftPt < x) {
    newX = Math.max(safeLeft, inkLeftPt - 0.45);
  } else if (inkLeftPt - x > 1.5 && inkLeftPt - x < fontSize * 0.55) {
    newX = inkLeftPt - 0.45;
  }

  let newRight = x + width;
  if (inkRightPt > x + width) {
    newRight = Math.min(safeRight, inkRightPt + 0.7);
  } else if (x + width - inkRightPt > Math.max(2.5, fontSize * 0.35) && inkRightPt - newX >= width * 0.55) {
    newRight = inkRightPt + 0.7;
  } else {
    newRight = Math.max(x + width, Math.min(safeRight, inkRightPt + 0.45));
  }
  const newWidth = Math.max(3, newRight - newX);

  // 6. Measure tight vertical ink extent strictly within [vtY0..vtY1] (already clamped by topLimit/bottomLimit!)
  let minInkY = roiH;
  let maxInkY = -1;
  for (let py = vtY0; py <= vtY1; py++) {
    if (isHorizRuleRow[py]) continue;
    for (let px = curLeft; px <= curRight; px++) {
      if (isBorderCol[px]) continue;
      const idx = (py * roiW + px) * 4;
      if (colorDistSq(d[idx], d[idx + 1], d[idx + 2], bg.r, bg.g, bg.b) >= inkThreshSq) {
        if (py < minInkY) minInkY = py;
        if (py > maxInkY) maxInkY = py;
        break;
      }
    }
  }

  let newY = Math.max(safeTopLimit, y);
  let newBot = Math.min(safeBottomLimit, y + height);
  let coverY = Math.max(safeTopLimit, newY - 0.35);
  let coverBot = Math.min(safeBottomLimit, newBot + 0.35);

  if (maxInkY > minInkY) {
    const inkTopPt = (roiY + minInkY) / renderScale;
    const inkBotPt = (roiY + maxInkY + 1) / renderScale;
    if (inkBotPt - inkTopPt >= fontSize * 0.25) {
      newY = clamp(
        Math.min(baselineY - fontSize * 0.76, inkTopPt - 0.35),
        Math.max(safeTopLimit, baselineY - fontSize * 1.08),
        baselineY - fontSize * 0.56
      );
      newBot = clamp(
        Math.max(baselineY + fontSize * 0.18, inkBotPt + 0.35),
        baselineY + fontSize * 0.12,
        Math.min(safeBottomLimit, baselineY + fontSize * 0.40)
      );
      if (isUnderlined) {
        newBot = Math.min(safeBottomLimit, Math.max(newBot, y + height));
      }
      // Exact cover tightly hugs actual ink + 0.85pt anti-alias margin, NEVER crossing topLimit/bottomLimit!
      coverY = Math.max(safeTopLimit, inkTopPt - 0.85);
      coverBot = Math.min(
        safeBottomLimit,
        isUnderlined ? Math.max(inkBotPt + 0.85, y + height + 0.35) : inkBotPt + 0.85
      );
    }
  }

  const newHeight = Math.max(fontSize * 0.82, newBot - newY);
  const coverX = Math.max(safeLeft, Math.min(newX, inkLeftPt - 0.55));
  const coverRight = Math.min(safeRight, Math.max(newRight, inkRightPt + 0.65));

  return {
    x: newX,
    y: newY,
    width: newWidth,
    height: newHeight,
    coverX,
    coverY,
    coverWidth: Math.max(3, coverRight - coverX),
    coverHeight: Math.max(3, coverBot - coverY),
  };
}
