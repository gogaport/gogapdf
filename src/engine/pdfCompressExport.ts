import { PDFDocument } from 'pdf-lib';
import type { PDFDocumentProxy } from './pdfLoader';
import { buildZipArchive, type ZipEntryInput } from './zipBuilder';
import type { Locale } from '../types/editor';

export type CompressionPreset = 'gosuslugi' | 'balanced' | 'minimal' | 'custom';

export interface CompressProgress {
  phase: 'render' | 'calibrate' | 'pack';
  progress: number;
  attempt: number;
  currentBytes?: number;
}

export interface CompressResult {
  bytes: Uint8Array;
  dpi: number;
  quality: number;
  hitTarget: boolean;
}

export interface ExportImagesOptions {
  pageIndices: number[];
  format: 'png' | 'jpeg';
  dpi: 150 | 200 | 300;
  jpegQuality?: number;
  baseName: string;
  onProgress?: (done: number, total: number) => void;
}

export interface ExportImagesResult {
  blob: Blob;
  fileName: string;
  mimeType: string;
  pageCount: number;
}

/**
 * Format byte count into human-readable string localized to RU or EN.
 */
export function formatFileSize(bytes: number, locale: Locale): string {
  const safe = Math.max(0, bytes);
  if (safe < 1024) {
    return locale === 'ru' ? `${safe} Б` : `${safe} B`;
  }
  const kb = safe / 1024;
  if (kb < 1024) {
    return locale === 'ru' ? `${kb.toFixed(1)} КБ` : `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  return locale === 'ru' ? `${mb.toFixed(2)} МБ` : `${mb.toFixed(2)} MB`;
}

async function canvasToUint8Array(
  canvas: HTMLCanvasElement,
  mimeType: 'image/png' | 'image/jpeg',
  quality?: number
): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Canvas encoding failed'))),
      mimeType,
      quality
    );
  });
  const buf = await blob.arrayBuffer();
  return new Uint8Array(buf);
}

async function renderPageForOutput(
  pdfDoc: PDFDocumentProxy,
  pageIndex: number,
  dpi: number,
  fillWhite: boolean
): Promise<{ canvas: HTMLCanvasElement; ptWidth: number; ptHeight: number }> {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const baseVp = page.getViewport({ scale: 1 });
  const scale = dpi / 72;
  const vp = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create 2D canvas context');

  if (fillWhite) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  await page.render({
    canvasContext: ctx,
    viewport: vp,
    canvas,
  }).promise;

  return { canvas, ptWidth: baseVp.width, ptHeight: baseVp.height };
}

/**
 * Export selected PDF pages as high-DPI PNG or JPEG images.
 * Single page downloads directly as .png / .jpg; multiple pages are packed into a single .zip.
 */
export async function exportPagesAsImages(
  pdfDoc: PDFDocumentProxy,
  options: ExportImagesOptions
): Promise<ExportImagesResult> {
  const { pageIndices, format, dpi, baseName, onProgress } = options;
  if (pageIndices.length === 0) {
    throw new Error('No pages selected for export.');
  }

  const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const ext = format === 'jpeg' ? 'jpg' : 'png';
  const quality = format === 'jpeg' ? (options.jpegQuality ?? 0.92) : undefined;
  const cleanBase = baseName.replace(/\.pdf$/i, '') || 'document';
  const total = pageIndices.length;

  if (total === 1) {
    const idx = pageIndices[0];
    onProgress?.(0, 1);
    const { canvas } = await renderPageForOutput(pdfDoc, idx, dpi, format === 'jpeg');
    const bytes = await canvasToUint8Array(canvas, mimeType, quality);
    onProgress?.(1, 1);
    return {
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }),
      fileName: `${cleanBase}-p${idx + 1}.${ext}`,
      mimeType,
      pageCount: 1,
    };
  }

  const entries: ZipEntryInput[] = [];
  const padWidth = String(pdfDoc.numPages).length;

  for (let i = 0; i < total; i++) {
    const idx = pageIndices[i];
    const { canvas } = await renderPageForOutput(pdfDoc, idx, dpi, format === 'jpeg');
    const bytes = await canvasToUint8Array(canvas, mimeType, quality);
    const numStr = String(idx + 1).padStart(Math.max(2, padWidth), '0');
    entries.push({
      name: `${cleanBase}-page-${numStr}.${ext}`,
      data: bytes,
    });
    onProgress?.(i + 1, total);
  }

  const zipBytes = buildZipArchive(entries);
  return {
    blob: new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' }),
    fileName: `${cleanBase}-pages-${ext}.zip`,
    mimeType: 'application/zip',
    pageCount: total,
  };
}

interface RenderedPage {
  canvas: HTMLCanvasElement;
  ptWidth: number;
  ptHeight: number;
}

async function buildPdfFromCanvases(
  rendered: RenderedPage[],
  jpegQuality: number
): Promise<Uint8Array> {
  const outDoc = await PDFDocument.create();
  for (const item of rendered) {
    const jpgBytes = await canvasToUint8Array(item.canvas, 'image/jpeg', jpegQuality);
    const img = await outDoc.embedJpg(jpgBytes);
    const page = outDoc.addPage([item.ptWidth, item.ptHeight]);
    page.drawImage(img, {
      x: 0,
      y: 0,
      width: item.ptWidth,
      height: item.ptHeight,
    });
  }
  return outDoc.save({ useObjectStreams: true });
}

/**
 * Client-side PDF compression using offscreen canvas rasterization + JPEG re-encoding + pdf-lib
 * with iterative DPI and quality calibration to fit strictly under `targetBytes` (when requested)
 * while preserving maximum text legibility.
 */
export async function compressPdfToTarget(
  pdfDoc: PDFDocumentProxy,
  options: {
    preset: CompressionPreset;
    targetBytes: number | null;
    onProgress?: (p: CompressProgress) => void;
  }
): Promise<CompressResult> {
  const numPages = pdfDoc.numPages;
  const { preset, targetBytes, onProgress } = options;

  // Non-targeted presets (balanced / minimal) run a clean single-pass high-value rasterization
  if (preset === 'balanced' && targetBytes === null) {
    const dpi = 150;
    const quality = 0.78;
    const rendered: RenderedPage[] = [];
    for (let i = 0; i < numPages; i++) {
      onProgress?.({ phase: 'render', progress: (i / numPages) * 0.75, attempt: 1 });
      rendered.push(await renderPageForOutput(pdfDoc, i, dpi, true));
    }
    onProgress?.({ phase: 'pack', progress: 0.85, attempt: 1 });
    const bytes = await buildPdfFromCanvases(rendered, quality);
    onProgress?.({ phase: 'pack', progress: 1, attempt: 1, currentBytes: bytes.length });
    return { bytes, dpi, quality, hitTarget: true };
  }

  if (preset === 'minimal' && targetBytes === null) {
    const dpi = 105;
    const quality = 0.52;
    const rendered: RenderedPage[] = [];
    for (let i = 0; i < numPages; i++) {
      onProgress?.({ phase: 'render', progress: (i / numPages) * 0.75, attempt: 1 });
      rendered.push(await renderPageForOutput(pdfDoc, i, dpi, true));
    }
    onProgress?.({ phase: 'pack', progress: 0.85, attempt: 1 });
    const bytes = await buildPdfFromCanvases(rendered, quality);
    onProgress?.({ phase: 'pack', progress: 1, attempt: 1, currentBytes: bytes.length });
    return { bytes, dpi, quality, hitTarget: true };
  }

  // Targeted compression: calibrate DPI & JPEG quality iteratively to fit under targetBytes
  const safeTarget = Math.max(40 * 1024, Math.floor((targetBytes ?? 1.95 * 1024 * 1024) * 0.97));
  const budgetPerPage = safeTarget / Math.max(1, numPages);

  // Pick a smart initial DPI ladder based on per-page byte budget
  let dpiLadder: number[];
  if (budgetPerPage >= 320 * 1024) {
    dpiLadder = [165, 130, 100, 76];
  } else if (budgetPerPage >= 150 * 1024) {
    dpiLadder = [145, 115, 90, 72];
  } else if (budgetPerPage >= 70 * 1024) {
    dpiLadder = [120, 96, 76, 62];
  } else {
    dpiLadder = [96, 76, 62, 52];
  }

  let bestBytes: Uint8Array | null = null;
  let bestDpi = dpiLadder[0];
  let bestQuality = 0.75;
  let attempt = 0;

  for (let step = 0; step < dpiLadder.length; step++) {
    const dpi = dpiLadder[step];
    const rendered: RenderedPage[] = [];

    for (let i = 0; i < numPages; i++) {
      const baseProg = Math.min(0.85, (step * 0.25) + (i / numPages) * 0.18);
      onProgress?.({ phase: 'render', progress: baseProg, attempt: attempt + 1 });
      rendered.push(await renderPageForOutput(pdfDoc, i, dpi, true));
    }

    // Try high legible quality first, then binary search down if needed
    let qLow = 0.34;
    let qHigh = 0.86;
    let q = step === 0 ? 0.76 : 0.68;

    let stepBestUnder: { bytes: Uint8Array; quality: number } | null = null;

    for (let iter = 0; iter < 4; iter++) {
      attempt++;
      onProgress?.({
        phase: 'calibrate',
        progress: Math.min(0.95, 0.25 + attempt * 0.08),
        attempt,
        currentBytes: bestBytes?.length,
      });

      const candidate = await buildPdfFromCanvases(rendered, q);

      if (!bestBytes || candidate.length < bestBytes.length) {
        bestBytes = candidate;
        bestDpi = dpi;
        bestQuality = q;
      }

      if (candidate.length <= safeTarget) {
        if (!stepBestUnder || candidate.length > stepBestUnder.bytes.length) {
          stepBestUnder = { bytes: candidate, quality: q };
        }
        // If we are already within 82%..100% of target, or quality is near max, stop!
        if (candidate.length >= safeTarget * 0.80 || q >= 0.84) {
          onProgress?.({ phase: 'pack', progress: 1, attempt, currentBytes: candidate.length });
          return {
            bytes: candidate,
            dpi,
            quality: Math.round(q * 100) / 100,
            hitTarget: true,
          };
        }
        qLow = q;
        q = (q + qHigh) / 2;
      } else {
        qHigh = q;
        // If even qLow wouldn't help much and we're way over (e.g. > 2.2x target), jump straight to lower DPI
        if (iter === 0 && candidate.length > safeTarget * 2.4 && step < dpiLadder.length - 1) {
          break;
        }
        q = (qLow + q) / 2;
      }
    }

    if (stepBestUnder) {
      onProgress?.({ phase: 'pack', progress: 1, attempt, currentBytes: stepBestUnder.bytes.length });
      return {
        bytes: stepBestUnder.bytes,
        dpi,
        quality: Math.round(stepBestUnder.quality * 100) / 100,
        hitTarget: true,
      };
    }
  }

  onProgress?.({ phase: 'pack', progress: 1, attempt, currentBytes: bestBytes?.length });
  return {
    bytes: bestBytes ?? new Uint8Array(),
    dpi: bestDpi,
    quality: Math.round(bestQuality * 100) / 100,
    hitTarget: Boolean(bestBytes && bestBytes.length <= (targetBytes ?? Infinity)),
  };
}
