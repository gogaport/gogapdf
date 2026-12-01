/**
 * Shared 2D geometry helpers for horizontal, vertical (±90°), upside-down (180°),
 * and arbitrarily rotated PDF text runs in unscaled viewport coordinates (top-left origin).
 */

export interface RotationVectors {
  /** Unit vector along text reading direction (CSS local +x) */
  ux: number;
  uy: number;
  /** Unit vector perpendicular downward from ascender to descender (CSS local +y) */
  dx: number;
  dy: number;
}

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Normalize an atan2(tx[1], tx[0]) angle in radians into CSS clockwise degrees in (-180, 180],
 * snapping tiny floating-point jitter near 0°, ±90°, and 180° to exact cardinal angles.
 */
export function normalizeTextAngle(rad: number): number {
  let deg = (rad * 180) / Math.PI;
  if (deg <= -180) deg += 360;
  if (deg > 180) deg -= 360;

  for (const snap of [0, 90, -90, 180, -180]) {
    if (Math.abs(deg - snap) <= 1.5) {
      return snap === -180 ? 180 : snap;
    }
  }
  return Math.round(deg * 10) / 10;
}

export function getRotationVectors(rotationDeg: number): RotationVectors {
  if (rotationDeg === 0) return { ux: 1, uy: 0, dx: 0, dy: 1 };
  if (rotationDeg === -90) return { ux: 0, uy: -1, dx: 1, dy: 0 };
  if (rotationDeg === 90) return { ux: 0, uy: 1, dx: -1, dy: 0 };
  if (rotationDeg === 180 || rotationDeg === -180) {
    return { ux: -1, uy: 0, dx: 0, dy: -1 };
  }
  const rad = (rotationDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  return { ux, uy, dx: -uy, dy: ux };
}

/**
 * Axis-aligned viewport bounding box of a local (width × height) box
 * anchored at top-left (x, y) and rotated clockwise by rotationDeg around (x, y).
 */
export function getRotatedBoxAabb(
  x: number,
  y: number,
  width: number,
  height: number,
  rotationDeg: number
): RectBox {
  if (rotationDeg === 0) {
    return { x, y, width, height };
  }
  const { ux, uy, dx, dy } = getRotationVectors(rotationDeg);
  const x1 = x + width * ux;
  const y1 = y + width * uy;
  const x2 = x + height * dx;
  const y2 = y + height * dy;
  const x3 = x1 + height * dx;
  const y3 = y1 + height * dy;

  const minX = Math.min(x, x1, x2, x3);
  const maxX = Math.max(x, x1, x2, x3);
  const minY = Math.min(y, y1, y2, y3);
  const maxY = Math.max(y, y1, y2, y3);
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * Maximum available run length along the text's reading direction from (x, y)
 * until reaching the page edges.
 */
export function getMaxRunLengthOnPage(
  x: number,
  y: number,
  rotationDeg: number,
  pageWidth: number,
  pageHeight: number,
  minLength: number
): number {
  const { ux, uy } = getRotationVectors(rotationDeg);
  const pad = 4;
  let maxLen = Infinity;

  if (ux > 1e-4) {
    maxLen = Math.min(maxLen, (pageWidth - pad - x) / ux);
  } else if (ux < -1e-4) {
    maxLen = Math.min(maxLen, (x - pad) / -ux);
  }

  if (uy > 1e-4) {
    maxLen = Math.min(maxLen, (pageHeight - pad - y) / uy);
  } else if (uy < -1e-4) {
    maxLen = Math.min(maxLen, (y - pad) / -uy);
  }

  if (!Number.isFinite(maxLen)) return Math.max(minLength, pageWidth - pad);
  return Math.max(minLength, maxLen);
}
