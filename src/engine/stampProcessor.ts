/**
 * Pure pixel helpers for rubber stamp background removal, bounding box trimming,
 * date formatting, and high-DPI transparent stamp PNG generation.
 */

export interface StripBackgroundOptions {
  /** Sensitivity slider from 0 (keep only very dark/vivid ink) to 100 (keep faint ink), default 55 */
  threshold: number;
  /** Transition softness width (default 28) */
  softness?: number;
  /** De-halo white paper bleeding from semi-transparent ink edges (default true) */
  dehalo?: boolean;
}

/**
 * Strip white/off-white paper background from an RGBA image buffer while preserving
 * blue, purple, red, and black rubber stamp ink using combined luminance + chroma scoring.
 * Pure function — operates directly on `Uint8ClampedArray` so it can be unit-tested in Node.
 */
export function stripStampBackgroundPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: StripBackgroundOptions
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  const clampedThresh = Math.max(0, Math.min(100, options.threshold));
  // Higher slider threshold = keep more faint ink -> lower minimum inkScore required
  // Map threshold [0..100] -> cutoff inkScore [135..15]
  const cutoff = 135 - clampedThresh * 1.2;
  const softness = Math.max(4, options.softness ?? 28);
  const low = Math.max(0, cutoff - softness * 0.5);
  const high = cutoff + softness * 0.5;
  const dehalo = options.dehalo !== false;

  const totalPixels = width * height;
  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const origA = rgba[idx + 3];

    if (origA === 0) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = 0;
      continue;
    }

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const chroma = maxC - minC;

    // Rubber stamp ink (especially blue/violet/red) has strong chroma even at medium luminance,
    // whereas gray shadows on white paper have low chroma.
    const inkScore = (255 - lum) + chroma * 1.15;

    let alphaNorm: number;
    if (inkScore <= low) {
      alphaNorm = 0;
    } else if (inkScore >= high) {
      alphaNorm = 1;
    } else {
      alphaNorm = (inkScore - low) / (high - low);
      // Smoothstep curve for crisp yet anti-aliased edges
      alphaNorm = alphaNorm * alphaNorm * (3 - 2 * alphaNorm);
    }

    const finalAlpha = Math.round((origA / 255) * alphaNorm * 255);
    if (finalAlpha <= 2) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = 0;
      continue;
    }

    if (dehalo && alphaNorm < 0.98) {
      // Un-blend white paper halo: observed = ink * a + 255 * (1 - a)
      const a = Math.max(0.22, alphaNorm);
      out[idx] = Math.max(0, Math.min(255, Math.round((r - (1 - a) * 255) / a)));
      out[idx + 1] = Math.max(0, Math.min(255, Math.round((g - (1 - a) * 255) / a)));
      out[idx + 2] = Math.max(0, Math.min(255, Math.round((b - (1 - a) * 255) / a)));
    } else {
      out[idx] = r;
      out[idx + 1] = g;
      out[idx + 2] = b;
    }
    out[idx + 3] = finalAlpha;
  }

  return out;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Find the tight bounding box of non-transparent pixels in an RGBA buffer.
 */
export function trimTransparentBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  alphaMin = 10,
  pad = 6
): BoundingBox | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a > alphaMin) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const ex = Math.min(width, maxX + 1 + pad);
  const ey = Math.min(height, maxY + 1 + pad);

  return {
    x: sx,
    y: sy,
    width: Math.max(1, ex - sx),
    height: Math.max(1, ey - sy),
  };
}

/**
 * Format a Date into DD.MM.YYYY (standard Russian & European document date format).
 */
export function formatTodayDate(date: Date = new Date()): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

/**
 * Expand dynamic placeholders inside a requisite/stamp text preset (e.g. `{{DATE}}`).
 */
export function resolvePresetText(template: string, now: Date = new Date()): string {
  return template.replace(/\{\{DATE\}\}/g, formatTodayDate(now));
}

/**
 * Browser helper: strip white paper background from an HTMLImageElement and return a trimmed transparent PNG dataUrl.
 */
export function processStampImageToDataUrl(
  img: HTMLImageElement,
  threshold: number,
  maxSide = 900
): { dataUrl: string; aspectRatio: number } | null {
  const longest = Math.max(img.naturalWidth, img.naturalHeight, 1);
  const scale = longest > maxSide ? maxSide / longest : 1;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const cleaned = stripStampBackgroundPixels(imgData.data, w, h, { threshold });
  const bounds = trimTransparentBounds(cleaned, w, h, 10, 8);
  if (!bounds) {
    // Everything was stripped; return empty indicator
    return null;
  }

  imgData.data.set(cleaned);
  ctx.putImageData(imgData, 0, 0);

  const trimmed = document.createElement('canvas');
  trimmed.width = bounds.width;
  trimmed.height = bounds.height;
  const tctx = trimmed.getContext('2d');
  if (!tctx) return null;
  tctx.drawImage(
    srcCanvas,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    0,
    0,
    bounds.width,
    bounds.height
  );

  return {
    dataUrl: trimmed.toDataURL('image/png'),
    aspectRatio: bounds.width / Math.max(1, bounds.height),
  };
}

export interface StampGeneratorOptions {
  shape: 'circle' | 'rect';
  topText: string;
  bottomText: string;
  centerText: string;
  subCenterText?: string;
  color: string;
}

function drawCurvedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise: boolean
) {
  const chars = Array.from(text.trim());
  if (chars.length === 0) return;
  const totalSpan = endAngle - startAngle;
  const step = chars.length > 1 ? totalSpan / (chars.length - 1) : 0;

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < chars.length; i++) {
    const angle = chars.length === 1 ? (startAngle + endAngle) / 2 : startAngle + step * i;
    ctx.save();
    ctx.translate(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    ctx.rotate(clockwise ? angle + Math.PI / 2 : angle - Math.PI / 2);
    ctx.fillText(chars[i], 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Render a crisp high-resolution transparent PNG circular or rectangular rubber stamp.
 */
export function generateRubberStampDataUrl(
  options: StampGeneratorOptions
): { dataUrl: string; aspectRatio: number } {
  const color = options.color || '#1d4ed8';

  if (options.shape === 'circle') {
    const size = 560;
    const cx = size / 2;
    const cy = size / 2;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUrl: '', aspectRatio: 1 };

    ctx.strokeStyle = color;
    ctx.fillStyle = color;

    // Outer double ring
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, 256, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, 240, 0, Math.PI * 2);
    ctx.stroke();

    // Inner ring separating curved rim text and center
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 162, 0, Math.PI * 2);
    ctx.stroke();

    // Decorative side stars / dots
    ctx.font = '700 22px "GogaArial", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★', cx - 200, cy);
    ctx.fillText('★', cx + 200, cy);

    // Top curved text
    const topStr = options.topText.trim().toUpperCase();
    if (topStr) {
      const topSize = topStr.length > 34 ? 22 : topStr.length > 24 ? 26 : 30;
      ctx.font = `700 ${topSize}px "GogaArial", Arial, sans-serif`;
      const arcSpan = Math.min(Math.PI * 0.84, Math.max(Math.PI * 0.42, topStr.length * 0.075));
      drawCurvedText(
        ctx,
        topStr,
        cx,
        cy,
        200,
        -Math.PI / 2 - arcSpan / 2,
        -Math.PI / 2 + arcSpan / 2,
        true
      );
    }

    // Bottom curved text (reads left-to-right along bottom arc)
    const botStr = options.bottomText.trim().toUpperCase();
    if (botStr) {
      const botSize = botStr.length > 32 ? 20 : botStr.length > 22 ? 23 : 26;
      ctx.font = `700 ${botSize}px "GogaArial", Arial, sans-serif`;
      const arcSpan = Math.min(Math.PI * 0.78, Math.max(Math.PI * 0.36, botStr.length * 0.068));
      drawCurvedText(
        ctx,
        botStr,
        cx,
        cy,
        202,
        Math.PI / 2 + arcSpan / 2,
        Math.PI / 2 - arcSpan / 2,
        false
      );
    }

    // Center text (supports multi-line)
    const centerLines = options.centerText
      .trim()
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const subLine = (options.subCenterText ?? '').trim();

    if (centerLines.length > 0) {
      const maxLen = Math.max(...centerLines.map((l) => l.length));
      const fontSize = maxLen > 18 ? 22 : maxLen > 12 ? 28 : 34;
      ctx.font = `700 ${fontSize}px "GogaArial", Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lineH = fontSize * 1.18;
      const totalH = centerLines.length * lineH + (subLine ? 28 : 0);
      let curY = cy - totalH / 2 + lineH / 2;
      for (const line of centerLines) {
        ctx.fillText(line, cx, curY, 290);
        curY += lineH;
      }
      if (subLine) {
        ctx.font = '600 20px "GogaArial", Arial, sans-serif';
        ctx.fillText(subLine, cx, curY + 6, 280);
      }
    } else if (subLine) {
      ctx.font = '700 26px "GogaArial", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(subLine, cx, cy, 280);
    }

    return {
      dataUrl: canvas.toDataURL('image/png'),
      aspectRatio: 1,
    };
  }

  // Rectangular office stamp (e.g. «КОПИЯ ВЕРНА», «ОПЛАЧЕНО», «ПОЛУЧЕНО»)
  const w = 640;
  const h = 230;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: '', aspectRatio: w / h };

  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  const drawRoundedRect = (x: number, y: number, rw: number, rh: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + rw - r, y);
    ctx.quadraticCurveTo(x + rw, y, x + rw, y + r);
    ctx.lineTo(x + rw, y + rh - r);
    ctx.quadraticCurveTo(x + rw, y + rh, x + rw - r, y + rh);
    ctx.lineTo(x + r, y + rh);
    ctx.quadraticCurveTo(x, y + rh, x, y + rh - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.stroke();
  };

  ctx.lineWidth = 9;
  drawRoundedRect(14, 14, w - 28, h - 28, 18);

  ctx.lineWidth = 3;
  drawRoundedRect(28, 28, w - 56, h - 56, 10);

  const mainText = (options.centerText || options.topText || 'КОПИЯ ВЕРНА').trim().toUpperCase();
  const subText = (options.subCenterText || options.bottomText || '').trim();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const mainFontSize = mainText.length > 18 ? 36 : mainText.length > 12 ? 46 : 56;
  ctx.font = `700 ${mainFontSize}px "GogaArial", Arial, sans-serif`;

  if (subText) {
    ctx.fillText(mainText, w / 2, h * 0.41, w - 96);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(54, h * 0.61);
    ctx.lineTo(w - 54, h * 0.61);
    ctx.stroke();

    ctx.font = '600 24px "GogaArial", Arial, sans-serif';
    ctx.fillText(subText, w / 2, h * 0.75, w - 96);
  } else {
    ctx.fillText(mainText, w / 2, h / 2, w - 96);
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    aspectRatio: w / h,
  };
}
