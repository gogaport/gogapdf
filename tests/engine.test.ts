import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';

import {
  formatPageRange,
  parsePageRange,
  remapPageRecord,
  rotateBoxCoords,
} from '../src/engine/pageRange.ts';
import { buildZipArchive, crc32 } from '../src/engine/zipBuilder.ts';
import {
  computeTokenDiff,
  diffPagesText,
  tokenizeForDiff,
} from '../src/engine/textDiff.ts';
import {
  formatTodayDate,
  resolvePresetText,
  stripStampBackgroundPixels,
  trimTransparentBounds,
} from '../src/engine/stampProcessor.ts';
import {
  deletePdfPage,
  extractPdfPages,
  mergePdfBytes,
  reorderPdfPages,
  rotatePdfPage,
} from '../src/engine/pageOperations.ts';

// ---------------------------------------------------------------------------
// 1. Page Range Parser & Coordinate Helpers
// ---------------------------------------------------------------------------
test('parsePageRange handles ranges, singles, deduplication, and reverse ranges', () => {
  assert.deepEqual(parsePageRange('1-3, 5', 8), { pages: [0, 1, 2, 4] });
  assert.deepEqual(parsePageRange('2, 1-3, 2; 6-4', 8), { pages: [1, 0, 2, 5, 4, 3] });
  assert.deepEqual(parsePageRange(' 4 ', 4), { pages: [3] });
});

test('parsePageRange reports empty, syntax, and out_of_bounds errors', () => {
  assert.equal(parsePageRange('   ', 5).error, 'empty');
  assert.equal(parsePageRange('1-a, 2', 5).error, 'syntax');
  assert.equal(parsePageRange('0-2', 5).error, 'out_of_bounds');
  assert.equal(parsePageRange('1-6', 5).error, 'out_of_bounds');
  assert.equal(parsePageRange('1', 0).error, 'out_of_bounds');
});

test('formatPageRange compresses contiguous runs', () => {
  assert.equal(formatPageRange([0, 1, 2, 4, 6, 7]), '1-3, 5, 7-8');
  assert.equal(formatPageRange([3, 1, 2, 1]), '2-4');
  assert.equal(formatPageRange([]), '');
});

test('remapPageRecord remaps overlays/textBlocks and updates pageIndex', () => {
  const record = {
    0: [{ id: 'a', pageIndex: 0 }],
    1: [{ id: 'b', pageIndex: 1 }],
    2: [{ id: 'c', pageIndex: 2 }],
  };
  // Move page 2 to front, insert new blank (-1) at end, drop page 0
  const remapped = remapPageRecord(record, [2, 1, -1], (item, idx) => ({
    ...item,
    pageIndex: idx,
  }));
  assert.deepEqual(remapped, {
    0: [{ id: 'c', pageIndex: 0 }],
    1: [{ id: 'b', pageIndex: 1 }],
  });
});

test('rotateBoxCoords maps 90 CW and 90 CCW accurately and round-trips', () => {
  const box = { x: 40, y: 100, width: 120, height: 50 };
  const cw = rotateBoxCoords(box, 600, 800, 90);
  // After 90 CW on 600x800, page becomes 800x600:
  // x' = 800 - (100 + 50) = 650, y' = 40, w' = 50, h' = 120
  assert.deepEqual(cw, { x: 650, y: 40, width: 50, height: 120 });

  // Rotating 90 CCW on 800x600 restores the exact original box
  const restored = rotateBoxCoords(cw, 800, 600, -90);
  assert.deepEqual(restored, box);
});

// ---------------------------------------------------------------------------
// 2. ZIP Builder & CRC-32 Validation
// ---------------------------------------------------------------------------
test('crc32 matches standard IEEE 802.3 test vectors', () => {
  const enc = new TextEncoder();
  assert.equal(crc32(new Uint8Array()), 0x00000000);
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
});

test('buildZipArchive produces valid ZIP headers, UTF-8 names, and exact CRC32', () => {
  const enc = new TextEncoder();
  const data1 = enc.encode('Hello gogaPDF');
  const data2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const zip = buildZipArchive([
    { name: 'страница-01.txt', data: data1, lastModified: new Date('2026-12-26T12:00:00Z') },
    { name: 'page-02.png', data: data2, lastModified: new Date('2026-12-26T12:00:00Z') },
  ]);

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // Local file header signature
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // UTF-8 general purpose flag bit 11
  assert.equal(view.getUint16(6, true), 0x0800);
  // First entry CRC32 matches
  assert.equal(view.getUint32(14, true), crc32(data1));
  assert.equal(view.getUint32(18, true), data1.length);

  // EOCD at end (22 bytes, comment length 0)
  const eocdOffset = zip.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);

  // Central directory starts with 0x02014b50
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  assert.equal(view.getUint32(cdOffset, true), 0x02014b50);
});

// ---------------------------------------------------------------------------
// 3. Text & Numbers LCS Diff Algorithm
// ---------------------------------------------------------------------------
test('tokenizeForDiff preserves dates, decimal sums, and Cyrillic words', () => {
  const tokens = tokenizeForDiff('Договор №12 от 26.12.2026 на сумму 125,500.00 ₽.');
  assert.deepEqual(tokens, ['Договор', '№', '12', 'от', '26.12.2026', 'на', 'сумму', '125,500.00', '₽', '.']);
});

test('computeTokenDiff and diffPagesText accurately highlight text and number changes', () => {
  const ops = computeTokenDiff(
    tokenizeForDiff('Итого к оплате 10000 руб. Срок 10 дней.'),
    tokenizeForDiff('Итого к оплате 15000 руб. Срок 10 рабочих дней.')
  );
  assert.ok(ops.some((o) => o.type === 'delete' && o.value === '10000'));
  assert.ok(ops.some((o) => o.type === 'insert' && o.value === '15000'));
  assert.ok(ops.some((o) => o.type === 'insert' && o.value === 'рабочих'));

  const pageDiffs = diffPagesText(
    ['Сумма 10000 руб.', 'Одинаковая страница'],
    ['Сумма 15000 руб.', 'Одинаковая страница']
  );
  assert.equal(pageDiffs.length, 2);
  assert.equal(pageDiffs[0].hasChanges, true);
  assert.equal(pageDiffs[0].changedCount, 1);
  assert.equal(pageDiffs[0].numberChangesCount, 1);
  assert.equal(pageDiffs[0].hunks[0].isNumberChange, true);
  assert.equal(pageDiffs[1].hasChanges, false);
});

// ---------------------------------------------------------------------------
// 4. Stamp Background Removal Pixel Helper & Date/Preset Helpers
// ---------------------------------------------------------------------------
test('stripStampBackgroundPixels strips white paper and preserves blue/red stamp ink', () => {
  // 4x1 image: [white paper, light gray paper, blue stamp ink, red stamp ink]
  const rgba = new Uint8ClampedArray([
    252, 250, 248, 255, // white paper
    228, 228, 226, 255, // slight off-white paper shadow
    28, 78, 216, 255, // vivid blue stamp ink
    190, 32, 38, 255, // red stamp ink
  ]);

  const out = stripStampBackgroundPixels(rgba, 4, 1, { threshold: 58 });
  assert.equal(out[3], 0, 'Pure white paper must become fully transparent');
  assert.equal(out[7], 0, 'Faint off-white paper shadow must be stripped');
  assert.equal(out[11], 255, 'Blue rubber stamp ink must stay fully opaque');
  assert.equal(out[15], 255, 'Red rubber stamp ink must stay fully opaque');
});

test('trimTransparentBounds crops empty margins tightly', () => {
  const w = 10;
  const h = 10;
  const buf = new Uint8ClampedArray(w * h * 4);
  // Put opaque pixels at (3,4) and (6,7)
  buf[(4 * w + 3) * 4 + 3] = 255;
  buf[(7 * w + 6) * 4 + 3] = 255;

  const bounds = trimTransparentBounds(buf, w, h, 10, 1);
  assert.deepEqual(bounds, { x: 2, y: 3, width: 6, height: 6 });

  const empty = new Uint8ClampedArray(w * h * 4);
  assert.equal(trimTransparentBounds(empty, w, h), null);
});

test('formatTodayDate and resolvePresetText expand {{DATE}} into DD.MM.YYYY', () => {
  const d = new Date(2026, 11, 26); // Dec 26, 2026
  assert.equal(formatTodayDate(d), '26.12.2026');
  assert.equal(resolvePresetText('Копия верна\n{{DATE}}', d), 'Копия верна\n26.12.2026');
});

// ---------------------------------------------------------------------------
// 5. PDF Page Operations (Merge, Reorder, Rotate, Delete, Extract)
// ---------------------------------------------------------------------------
test('pageOperations merge, reorder, rotate, delete, and extract pages cleanly', async () => {
  const doc1 = await PDFDocument.create();
  doc1.addPage([200, 300]); // p0
  doc1.addPage([400, 500]); // p1
  const bytes1 = await doc1.save();

  const doc2 = await PDFDocument.create();
  doc2.addPage([600, 700]); // p2
  const bytes2 = await doc2.save();

  // Merge -> 3 pages
  const merged = await mergePdfBytes(bytes1, [bytes2]);
  assert.equal(merged.addedPagesCount, 1);
  assert.equal(merged.totalPages, 3);

  // Reorder [2, 0, 1]
  const reorderedBytes = await reorderPdfPages(merged.bytes, [2, 0, 1]);
  const reorderedDoc = await PDFDocument.load(reorderedBytes);
  assert.equal(reorderedDoc.getPage(0).getWidth(), 600);
  assert.equal(reorderedDoc.getPage(1).getWidth(), 200);
  assert.equal(reorderedDoc.getPage(2).getWidth(), 400);

  // Rotate page 1 by +90 CW
  const rotatedBytes = await rotatePdfPage(reorderedBytes, 1, 90);
  const rotatedDoc = await PDFDocument.load(rotatedBytes);
  assert.equal(rotatedDoc.getPage(1).getRotation().angle, 90);

  // Delete page 0 -> 2 pages left
  const deletedBytes = await deletePdfPage(rotatedBytes, 0);
  const deletedDoc = await PDFDocument.load(deletedBytes);
  assert.equal(deletedDoc.getPageCount(), 2);
  assert.equal(deletedDoc.getPage(0).getWidth(), 200);

  // Extract page [1] -> 1 page of width 400
  const extractedBytes = await extractPdfPages(deletedBytes, [1]);
  const extractedDoc = await PDFDocument.load(extractedBytes);
  assert.equal(extractedDoc.getPageCount(), 1);
  assert.equal(extractedDoc.getPage(0).getWidth(), 400);
});
