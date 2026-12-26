import { PDFDocument, degrees } from 'pdf-lib';

/**
 * Reorder (and/or filter) pages of a PDF document according to `newOrder`
 * (array of 0-based original page indices).
 */
export async function reorderPdfPages(
  rawPdfBytes: Uint8Array,
  newOrder: number[]
): Promise<Uint8Array> {
  if (newOrder.length === 0) {
    throw new Error('Cannot produce a PDF with zero pages.');
  }
  const src = await PDFDocument.load(rawPdfBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const dst = await PDFDocument.create();
  const copied = await dst.copyPages(src, newOrder);
  for (const page of copied) {
    dst.addPage(page);
  }
  return dst.save();
}

/**
 * Rotate a single 0-based page by +90° (clockwise) or -90° (counter-clockwise).
 */
export async function rotatePdfPage(
  rawPdfBytes: Uint8Array,
  pageIndex: number,
  deltaDegrees: 90 | -90
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(rawPdfBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const pages = doc.getPages();
  const page = pages[pageIndex];
  if (!page) {
    throw new Error(`Page index ${pageIndex} out of bounds.`);
  }
  const cur = page.getRotation().angle;
  const nextAngle = ((cur + deltaDegrees) % 360 + 360) % 360;
  page.setRotation(degrees(nextAngle));
  return doc.save();
}

/**
 * Delete a single 0-based page from a PDF document (requires at least 2 pages).
 */
export async function deletePdfPage(
  rawPdfBytes: Uint8Array,
  pageIndex: number
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(rawPdfBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const total = doc.getPageCount();
  if (total <= 1) {
    throw new Error('Cannot delete the only page in a PDF.');
  }
  if (pageIndex < 0 || pageIndex >= total) {
    throw new Error(`Page index ${pageIndex} out of bounds.`);
  }
  doc.removePage(pageIndex);
  return doc.save();
}

export interface MergePdfResult {
  bytes: Uint8Array;
  addedPagesCount: number;
  insertIndex: number;
  totalPages: number;
}

/**
 * Merge one or more additional PDF byte arrays into `baseBytes` at `insertAt`
 * (defaults to appending at the end).
 */
export async function mergePdfBytes(
  baseBytes: Uint8Array,
  extraFilesBytes: Uint8Array[],
  insertAt?: number
): Promise<MergePdfResult> {
  const baseDoc = await PDFDocument.load(baseBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const baseCount = baseDoc.getPageCount();
  const clampedInsert =
    insertAt === undefined
      ? baseCount
      : Math.max(0, Math.min(baseCount, insertAt));

  let addedPagesCount = 0;
  let cursor = clampedInsert;

  for (const extraBytes of extraFilesBytes) {
    const extraDoc = await PDFDocument.load(extraBytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    const indices = extraDoc.getPageIndices();
    const copied = await baseDoc.copyPages(extraDoc, indices);
    for (const p of copied) {
      baseDoc.insertPage(cursor, p);
      cursor++;
      addedPagesCount++;
    }
  }

  const outBytes = await baseDoc.save();
  return {
    bytes: outBytes,
    addedPagesCount,
    insertIndex: clampedInsert,
    totalPages: baseCount + addedPagesCount,
  };
}

/**
 * Extract a subset of 0-based page indices into a standalone PDF.
 */
export async function extractPdfPages(
  sourceBytes: Uint8Array,
  pageIndices: number[]
): Promise<Uint8Array> {
  return reorderPdfPages(sourceBytes, pageIndices);
}
