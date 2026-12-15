import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';
import {
  MAX_PDF_BYTES,
  assertSafePdfHeader,
  clampImageDimensions,
  isSafeRasterImageFile,
} from './fileSafety';

// Configure PDF.js worker using Vite-bundled asset (works offline & on GitHub Pages)
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type PDFDocumentProxy = pdfjsLib.PDFDocumentProxy;
export type PDFPageProxy = pdfjsLib.PDFPageProxy;

export interface LoadedPdf {
  pdfDoc: PDFDocumentProxy;
  rawBytes: Uint8Array;
  fileName: string;
  isConvertedFromImage: boolean;
}

/**
 * Convert an uploaded raster image (PNG / JPG / WebP) into a clean 1-page PDF
 * so users can edit photos/scans of documents directly in gogaPDF.
 */
async function imageFileToPdfBytes(file: File): Promise<Uint8Array> {
  if (!isSafeRasterImageFile(file)) {
    throw new Error('Unsupported or oversized image file');
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image'));
    el.src = dataUrl;
  });

  const { width: safeW, height: safeH } = clampImageDimensions(img.naturalWidth, img.naturalHeight);
  const wasScaled = safeW !== img.naturalWidth || safeH !== img.naturalHeight;
  const isJpeg = file.type === 'image/jpeg' || file.type === 'image/jpg';
  let embedBytes: ArrayBuffer;
  let embedAsPng = false;

  if (!wasScaled && file.type === 'image/png') {
    embedBytes = await file.arrayBuffer();
    embedAsPng = true;
  } else if (!wasScaled && isJpeg) {
    embedBytes = await file.arrayBuffer();
    embedAsPng = false;
  } else {
    const c = document.createElement('canvas');
    c.width = safeW;
    c.height = safeH;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    ctx.drawImage(img, 0, 0, safeW, safeH);
    const blob = await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
    );
    embedBytes = await blob.arrayBuffer();
    embedAsPng = true;
  }

  const pdfDoc = await PDFDocument.create();
  const embedded = embedAsPng
    ? await pdfDoc.embedPng(embedBytes)
    : await pdfDoc.embedJpg(embedBytes);

  const aspect = safeH / Math.max(1, safeW);
  const pageWidth = aspect > 1 ? 595.28 : 841.89;
  const pageHeight = pageWidth * aspect;

  const page = pdfDoc.addPage([pageWidth, pageHeight]);
  page.drawImage(embedded, {
    x: 0,
    y: 0,
    width: pageWidth,
    height: pageHeight,
  });

  return pdfDoc.save();
}

/**
 * Load either a PDF file or an image file (converting image → PDF seamlessly).
 * Uses fontExtraProperties: true so PDF.js preserves embedded OpenType bytes
 * for accurate Bold / Italic / Serif / Mono inspection.
 */
export async function loadFileAsPdf(file: File): Promise<LoadedPdf> {
  const isImage = isSafeRasterImageFile(file);

  let rawBytes: Uint8Array;
  let fileName = file.name;
  let isConvertedFromImage = false;

  if (isImage) {
    rawBytes = await imageFileToPdfBytes(file);
    fileName = file.name.replace(/\.[^.]+$/, '') + '.pdf';
    isConvertedFromImage = true;
  } else {
    if (file.size <= 0 || file.size > MAX_PDF_BYTES) {
      throw new Error('PDF file is empty or exceeds 100 MB limit.');
    }
    const buf = await file.arrayBuffer();
    rawBytes = new Uint8Array(buf);
    assertSafePdfHeader(rawBytes);
  }

  const loadingTask = pdfjsLib.getDocument({
    data: rawBytes.slice(),
    cMapPacked: true,
    fontExtraProperties: true,
  });
  const pdfDoc = await loadingTask.promise;

  return {
    pdfDoc,
    rawBytes,
    fileName,
    isConvertedFromImage,
  };
}

/**
 * Load a PDF directly from raw bytes (used for built-in sample PDF).
 */
export async function loadBytesAsPdf(
  rawBytes: Uint8Array,
  fileName: string
): Promise<LoadedPdf> {
  assertSafePdfHeader(rawBytes);
  const loadingTask = pdfjsLib.getDocument({
    data: rawBytes.slice(),
    cMapPacked: true,
    fontExtraProperties: true,
  });
  const pdfDoc = await loadingTask.promise;

  return {
    pdfDoc,
    rawBytes,
    fileName,
    isConvertedFromImage: false,
  };
}

/**
 * Render a PDF page to an offscreen canvas at a fixed scale (e.g. 2.5)
 * for accurate color sampling, stroke-boldness analysis, and OCR input.
 */
export async function renderPageToOffscreenCanvas(
  page: PDFPageProxy,
  scale: number
): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not acquire 2D canvas context');

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas,
  }).promise;

  return canvas;
}
