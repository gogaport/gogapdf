export const MAX_PDF_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_IMAGE_DIMENSION = 8192;

const SAFE_RASTER_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
]);

const SAFE_RASTER_EXT_RE = /\.(png|jpe?g|webp|bmp)$/i;
const SVG_RE = /(?:^image\/svg|\.(?:svgz?)$)/i;

/**
 * Strictly allow safe raster images only (blocks SVG/XSS and oversized files).
 */
export function isSafeRasterImageFile(file: File): boolean {
  if (!file || file.size <= 0 || file.size > MAX_IMAGE_BYTES) return false;
  if (SVG_RE.test(file.type) || SVG_RE.test(file.name)) return false;
  if (file.type) return SAFE_RASTER_MIMES.has(file.type.toLowerCase());
  return SAFE_RASTER_EXT_RE.test(file.name);
}

/**
 * Verify PDF size and `%PDF-` header signature before handing bytes to PDF.js.
 */
export function assertSafePdfHeader(bytes: Uint8Array): void {
  if (bytes.length < 5 || bytes.length > MAX_PDF_BYTES) {
    throw new Error('PDF file exceeds allowed size limit or is empty.');
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(1024, bytes.length)));
  if (!head.includes('%PDF-')) {
    throw new Error('File is not a valid PDF document.');
  }
}

export function clampImageDimensions(
  width: number,
  height: number,
  maxSide: number = MAX_IMAGE_DIMENSION
): { width: number; height: number } {
  const longest = Math.max(width, height, 1);
  if (longest <= maxSide) return { width: Math.max(1, width), height: Math.max(1, height) };
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
