/**
 * Reconstructs clean, standards-compliant Unicode TrueType / OpenType (SFNT) binaries
 * from PDF.js embedded font objects (`fontObj.data` + `toUnicode` + `toFontChar` + `widths`).
 *
 * Why this is needed:
 * PDF.js builds an internal SFNT `cmap` keyed by Private Use Area codes (`0xE000+`)
 * and omits space (`U+0020`) from `cmap` because PDF rendering positions spaces explicitly.
 * Rebuilding a clean Unicode `cmap` (Format 4 + Format 12) and ensuring a real empty
 * space glyph with the PDF's exact advance width produces an SFNT font that:
 *   1) Passes strict browser OTS validation (`new FontFace(...)`) for 1:1 inline editing
 *   2) Leaves characters outside the PDF subset genuinely unmapped so CSS & pdf-lib
 *      fall back seamlessly per-glyph to an exact full-charset companion font
 *   3) Re-embeds cleanly in `pdf-lib` + `@pdf-lib/fontkit` with searchable Unicode text
 */

export interface PdfJsFontLike {
  name?: string;
  loadedName?: string;
  type?: string;
  composite?: boolean;
  missingFile?: boolean;
  isType3Font?: boolean;
  isInvalidPDFjsFont?: boolean;
  ascent?: number;
  descent?: number;
  defaultWidth?: number;
  widths?: Record<string, number> | number[];
  data?: Uint8Array;
  toFontChar?: Record<string, number> | number[];
  toUnicode?: {
    _map?: Record<string, string> | string[];
    get?: (charCode: number) => string | undefined;
    forEach?: (cb: (charCode: number, unicode: string) => void) => void;
  } | null;
}

export interface RebuiltSfnt {
  sfntBytes: Uint8Array;
  charset: Set<number>;
  unitsPerEm: number;
  ascentRatio: number;
  descentRatio: number;
  isTrueType: boolean;
  hasSpace: boolean;
  glyphCount: number;
}

function calcTableChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const len = bytes.byteLength;
  const fullLongs = len & ~3;
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);
  for (let i = 0; i < fullLongs; i += 4) {
    sum = (sum + view.getUint32(i, false)) >>> 0;
  }
  const rem = len - fullLongs;
  if (rem > 0) {
    let last = 0;
    for (let i = 0; i < rem; i++) {
      last |= bytes[fullLongs + i] << (24 - i * 8);
    }
    sum = (sum + (last >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

function parseCmapSubtable(
  view: DataView,
  subOffset: number,
  tableEnd: number,
  numGlyphs: number
): Map<number, number> {
  const map = new Map<number, number>();
  if (subOffset + 6 > tableEnd) return map;

  const format = view.getUint16(subOffset, false);

  if (format === 4) {
    const length = view.getUint16(subOffset + 2, false);
    if (subOffset + length > tableEnd || length < 16) return map;
    const segCountX2 = view.getUint16(subOffset + 6, false);
    const segCount = segCountX2 >> 1;
    const endCodeOff = subOffset + 14;
    const startCodeOff = endCodeOff + segCountX2 + 2;
    const idDeltaOff = startCodeOff + segCountX2;
    const idRangeOffsetOff = idDeltaOff + segCountX2;
    if (idRangeOffsetOff + segCountX2 > subOffset + length) return map;

    for (let i = 0; i < segCount; i++) {
      const endCode = view.getUint16(endCodeOff + i * 2, false);
      const startCode = view.getUint16(startCodeOff + i * 2, false);
      const idDelta = view.getInt16(idDeltaOff + i * 2, false);
      const idRangeOffsetPos = idRangeOffsetOff + i * 2;
      const idRangeOffset = view.getUint16(idRangeOffsetPos, false);

      if (startCode === 0xffff && endCode === 0xffff) break;
      if (startCode > endCode) continue;

      for (let cp = startCode; cp <= endCode; cp++) {
        let gid = 0;
        if (idRangeOffset === 0) {
          gid = (cp + idDelta) & 0xffff;
        } else {
          const glyphIdxOff =
            idRangeOffsetPos + idRangeOffset + (cp - startCode) * 2;
          if (glyphIdxOff + 2 <= subOffset + length) {
            const rawGid = view.getUint16(glyphIdxOff, false);
            if (rawGid !== 0) {
              gid = (rawGid + idDelta) & 0xffff;
            }
          }
        }
        if (gid > 0 && gid < numGlyphs) {
          map.set(cp, gid);
        }
      }
    }
  } else if (format === 12) {
    if (subOffset + 16 > tableEnd) return map;
    const numGroups = view.getUint32(subOffset + 12, false);
    for (let i = 0; i < numGroups; i++) {
      const gOff = subOffset + 16 + i * 12;
      if (gOff + 12 > tableEnd) break;
      const startChar = view.getUint32(gOff, false);
      const endChar = view.getUint32(gOff + 4, false);
      const startGid = view.getUint32(gOff + 8, false);
      const span = Math.min(endChar - startChar, 4096);
      for (let d = 0; d <= span; d++) {
        const gid = startGid + d;
        if (gid > 0 && gid < numGlyphs) {
          map.set(startChar + d, gid);
        }
      }
    }
  } else if (format === 6) {
    if (subOffset + 10 > tableEnd) return map;
    const firstCode = view.getUint16(subOffset + 6, false);
    const entryCount = view.getUint16(subOffset + 8, false);
    for (let i = 0; i < entryCount; i++) {
      const off = subOffset + 10 + i * 2;
      if (off + 2 > tableEnd) break;
      const gid = view.getUint16(off, false);
      if (gid > 0 && gid < numGlyphs) {
        map.set(firstCode + i, gid);
      }
    }
  } else if (format === 0) {
    if (subOffset + 262 > tableEnd) return map;
    for (let i = 0; i < 256; i++) {
      const gid = view.getUint8(subOffset + 6 + i);
      if (gid > 0 && gid < numGlyphs) {
        map.set(i, gid);
      }
    }
  }

  return map;
}

function parseExistingCmap(
  cmapBytes: Uint8Array,
  numGlyphs: number
): Map<number, number> {
  const merged = new Map<number, number>();
  if (cmapBytes.byteLength < 4) return merged;

  const view = new DataView(
    cmapBytes.buffer,
    cmapBytes.byteOffset,
    cmapBytes.byteLength
  );
  const numSubtables = view.getUint16(2, false);
  const records: Array<{ platformId: number; encodingId: number; offset: number; priority: number }> = [];

  for (let i = 0; i < numSubtables; i++) {
    const recOff = 4 + i * 8;
    if (recOff + 8 > cmapBytes.byteLength) break;
    const platformId = view.getUint16(recOff, false);
    const encodingId = view.getUint16(recOff + 2, false);
    const offset = view.getUint32(recOff + 4, false);

    let priority = 10;
    if (platformId === 3 && encodingId === 10) priority = 1;
    else if (platformId === 0 && encodingId === 4) priority = 2;
    else if (platformId === 3 && encodingId === 1) priority = 3;
    else if (platformId === 0 && encodingId === 3) priority = 4;
    else if (platformId === 0) priority = 5;
    else if (platformId === 3 && encodingId === 0) priority = 6;
    else if (platformId === 1 && encodingId === 0) priority = 7;

    records.push({ platformId, encodingId, offset, priority });
  }

  records.sort((a, b) => a.priority - b.priority);

  const visitedOffsets = new Set<number>();
  for (const rec of records) {
    if (visitedOffsets.has(rec.offset)) continue;
    visitedOffsets.add(rec.offset);
    const sub = parseCmapSubtable(view, rec.offset, cmapBytes.byteLength, numGlyphs);
    for (const [cp, gid] of sub) {
      if (!merged.has(cp)) {
        merged.set(cp, gid);
      }
    }
  }

  return merged;
}

function readToUnicodeEntries(
  toUnicode: PdfJsFontLike['toUnicode']
): Array<[number, string]> {
  const entries: Array<[number, string]> = [];
  if (!toUnicode) return entries;

  if (typeof toUnicode.forEach === 'function') {
    try {
      toUnicode.forEach((cc, str) => {
        if (typeof cc === 'number' && typeof str === 'string' && str.length > 0) {
          entries.push([cc, str]);
        }
      });
      if (entries.length > 0) return entries;
    } catch {
      // fall through to _map inspection
    }
  }

  const rawMap = toUnicode._map;
  if (!rawMap) return entries;

  if (Array.isArray(rawMap)) {
    for (let cc = 0; cc < rawMap.length; cc++) {
      const str = rawMap[cc];
      if (typeof str === 'string' && str.length > 0) {
        entries.push([cc, str]);
      }
    }
  } else if (typeof rawMap === 'object') {
    for (const [k, str] of Object.entries(rawMap)) {
      const cc = Number(k);
      if (!Number.isNaN(cc) && typeof str === 'string' && str.length > 0) {
        entries.push([cc, str]);
      }
    }
  }

  return entries;
}

function getNumericMapValue(
  map: Record<string, number> | number[] | undefined,
  key: number
): number | undefined {
  if (!map) return undefined;
  const val = Array.isArray(map) ? map[key] : map[String(key)];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function readHmtxAdvanceWidths(
  hmtx: Uint8Array,
  numGlyphs: number,
  numberOfHMetrics: number
): { advanceWidths: number[]; lsbs: number[] } {
  const view = new DataView(hmtx.buffer, hmtx.byteOffset, hmtx.byteLength);
  const advanceWidths = new Array<number>(numGlyphs).fill(0);
  const lsbs = new Array<number>(numGlyphs).fill(0);

  const safeMetrics = Math.min(
    numberOfHMetrics,
    numGlyphs,
    Math.floor(hmtx.byteLength / 4)
  );
  let lastAdv = 0;

  for (let gid = 0; gid < safeMetrics; gid++) {
    lastAdv = view.getUint16(gid * 4, false);
    advanceWidths[gid] = lastAdv;
    lsbs[gid] = view.getInt16(gid * 4 + 2, false);
  }

  const tailOffset = safeMetrics * 4;
  for (let gid = safeMetrics; gid < numGlyphs; gid++) {
    advanceWidths[gid] = lastAdv;
    const lsbOff = tailOffset + (gid - safeMetrics) * 2;
    lsbs[gid] = lsbOff + 2 <= hmtx.byteLength ? view.getInt16(lsbOff, false) : 0;
  }

  return { advanceWidths, lsbs };
}

function readLocaOffsets(
  loca: Uint8Array,
  numGlyphs: number,
  indexToLocFormat: number
): number[] | null {
  const view = new DataView(loca.buffer, loca.byteOffset, loca.byteLength);
  const count = numGlyphs + 1;
  const offsets = new Array<number>(count);

  if (indexToLocFormat === 0) {
    if (loca.byteLength < count * 2) return null;
    for (let i = 0; i < count; i++) {
      offsets[i] = view.getUint16(i * 2, false) * 2;
    }
  } else {
    if (loca.byteLength < count * 4) return null;
    for (let i = 0; i < count; i++) {
      offsets[i] = view.getUint32(i * 4, false);
    }
  }

  return offsets;
}

function buildFormat4Subtable(bmpPairs: Array<[number, number]>): Uint8Array {
  // Build contiguous runs where both codePoint and glyphId increment by 1
  const segments: Array<{ start: number; end: number; delta: number }> = [];

  for (const [cp, gid] of bmpPairs) {
    const prev = segments[segments.length - 1];
    if (
      prev &&
      cp === prev.end + 1 &&
      ((cp + prev.delta) & 0xffff) === gid
    ) {
      prev.end = cp;
    } else {
      segments.push({
        start: cp,
        end: cp,
        delta: (gid - cp) & 0xffff,
      });
    }
  }

  // Required Format 4 sentinel segment 0xFFFF -> 0xFFFF
  segments.push({ start: 0xffff, end: 0xffff, delta: 1 });

  const segCount = segments.length;
  const segCountX2 = segCount * 2;
  const log2Floor = Math.floor(Math.log2(segCount));
  const searchRange = 2 * (1 << log2Floor);
  const entrySelector = log2Floor;
  const rangeShift = segCountX2 - searchRange;

  const length = 16 + segCount * 8;
  const buf = new Uint8Array(length);
  const view = new DataView(buf.buffer);

  view.setUint16(0, 4, false);
  view.setUint16(2, length, false);
  view.setUint16(4, 0, false);
  view.setUint16(6, segCountX2, false);
  view.setUint16(8, searchRange, false);
  view.setUint16(10, entrySelector, false);
  view.setUint16(12, rangeShift, false);

  let off = 14;
  for (const s of segments) {
    view.setUint16(off, s.end, false);
    off += 2;
  }
  view.setUint16(off, 0, false); // reservedPad
  off += 2;
  for (const s of segments) {
    view.setUint16(off, s.start, false);
    off += 2;
  }
  for (const s of segments) {
    view.setUint16(off, s.delta, false);
    off += 2;
  }
  // idRangeOffset array is already zeroed

  return buf;
}

function buildFormat12Subtable(allPairs: Array<[number, number]>): Uint8Array {
  const groups: Array<{ start: number; end: number; startGid: number }> = [];
  for (const [cp, gid] of allPairs) {
    const prev = groups[groups.length - 1];
    if (
      prev &&
      cp === prev.end + 1 &&
      gid === prev.startGid + (cp - prev.start)
    ) {
      prev.end = cp;
    } else {
      groups.push({ start: cp, end: cp, startGid: gid });
    }
  }

  const length = 16 + groups.length * 12;
  const buf = new Uint8Array(length);
  const view = new DataView(buf.buffer);

  view.setUint16(0, 12, false);
  view.setUint16(2, 0, false);
  view.setUint32(4, length, false);
  view.setUint32(8, 0, false);
  view.setUint32(12, groups.length, false);

  let off = 16;
  for (const g of groups) {
    view.setUint32(off, g.start, false);
    view.setUint32(off + 4, g.end, false);
    view.setUint32(off + 8, g.startGid, false);
    off += 12;
  }

  return buf;
}

function buildUnicodeCmapTable(unicodeToGid: Map<number, number>): Uint8Array {
  const allPairs = Array.from(unicodeToGid.entries())
    .filter(([cp, gid]) => cp >= 0x20 && cp <= 0x10ffff && cp !== 0xffff && gid > 0)
    .sort((a, b) => a[0] - b[0]);

  const bmpPairs = allPairs.filter(([cp]) => cp <= 0xfffe);
  const hasAstral = allPairs.some(([cp]) => cp > 0xffff);

  const fmt4 = buildFormat4Subtable(bmpPairs);
  const fmt12 = hasAstral ? buildFormat12Subtable(allPairs) : null;

  // Encoding records sorted by (platformID, encodingID):
  // (0, 3) Unicode BMP -> fmt4
  // (0, 4) Unicode Full -> fmt12 (when astral chars exist)
  // (3, 1) Windows BMP -> fmt4
  // (3, 10) Windows Full -> fmt12 (when astral chars exist)
  const records: Array<{ platformId: number; encodingId: number; isFmt12: boolean }> = [
    { platformId: 0, encodingId: 3, isFmt12: false },
  ];
  if (fmt12) records.push({ platformId: 0, encodingId: 4, isFmt12: true });
  records.push({ platformId: 3, encodingId: 1, isFmt12: false });
  if (fmt12) records.push({ platformId: 3, encodingId: 10, isFmt12: true });

  const headerSize = 4 + records.length * 8;
  const fmt4Offset = headerSize;
  const fmt12Offset = headerSize + fmt4.byteLength;
  const totalSize = fmt12Offset + (fmt12 ? fmt12.byteLength : 0);

  const cmap = new Uint8Array(totalSize);
  const view = new DataView(cmap.buffer);
  view.setUint16(0, 0, false); // version
  view.setUint16(2, records.length, false);

  for (let i = 0; i < records.length; i++) {
    const off = 4 + i * 8;
    view.setUint16(off, records[i].platformId, false);
    view.setUint16(off + 2, records[i].encodingId, false);
    view.setUint32(off + 4, records[i].isFmt12 ? fmt12Offset : fmt4Offset, false);
  }

  cmap.set(fmt4, fmt4Offset);
  if (fmt12) cmap.set(fmt12, fmt12Offset);
  return cmap;
}

function assembleSfnt(
  sfntVersion: number,
  tables: Map<string, Uint8Array>
): Uint8Array {
  // Clone `head` and zero checkSumAdjustment before computing checksums
  const headBytes = tables.get('head');
  if (headBytes && headBytes.byteLength >= 12) {
    const headCopy = new Uint8Array(headBytes);
    new DataView(headCopy.buffer).setUint32(8, 0, false);
    tables.set('head', headCopy);
  }

  // OpenType spec requires table directory sorted lexicographically by 4-byte ASCII tag
  const sortedTags = Array.from(tables.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const numTables = sortedTags.length;

  const log2Floor = Math.floor(Math.log2(Math.max(1, numTables)));
  const searchRange = (1 << log2Floor) * 16;
  const entrySelector = log2Floor;
  const rangeShift = numTables * 16 - searchRange;

  let totalLength = 12 + numTables * 16;
  const layout: Array<{ tag: string; bytes: Uint8Array; offset: number; checksum: number }> = [];

  for (const tag of sortedTags) {
    const bytes = tables.get(tag)!;
    const checksum = calcTableChecksum(bytes);
    layout.push({ tag, bytes, offset: totalLength, checksum });
    totalLength += (bytes.byteLength + 3) & ~3;
  }

  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);

  view.setUint32(0, sfntVersion, false);
  view.setUint16(4, numTables, false);
  view.setUint16(6, searchRange, false);
  view.setUint16(8, entrySelector, false);
  view.setUint16(10, rangeShift, false);

  let headFileOffset = -1;
  for (let i = 0; i < layout.length; i++) {
    const rec = layout[i];
    const dirOff = 12 + i * 16;
    out[dirOff] = rec.tag.charCodeAt(0);
    out[dirOff + 1] = rec.tag.charCodeAt(1);
    out[dirOff + 2] = rec.tag.charCodeAt(2);
    out[dirOff + 3] = rec.tag.charCodeAt(3);
    view.setUint32(dirOff + 4, rec.checksum, false);
    view.setUint32(dirOff + 8, rec.offset, false);
    view.setUint32(dirOff + 12, rec.bytes.byteLength, false);
    out.set(rec.bytes, rec.offset);
    if (rec.tag === 'head') headFileOffset = rec.offset;
  }

  if (headFileOffset >= 0 && headFileOffset + 12 <= out.byteLength) {
    const wholeSum = calcTableChecksum(out);
    const adjustment = (0xb1b0afba - wholeSum) >>> 0;
    view.setUint32(headFileOffset + 8, adjustment, false);
  }

  return out;
}

/**
 * Rebuild a PDF.js embedded font binary into a clean Unicode SFNT font ready for
 * both browser `FontFace` rendering and `pdf-lib` + `fontkit` PDF embedding.
 */
export function rebuildEmbeddedSfnt(fontObj: PdfJsFontLike): RebuiltSfnt | null {
  const data = fontObj.data;
  if (
    !data ||
    data.byteLength < 64 ||
    fontObj.missingFile ||
    fontObj.isType3Font ||
    fontObj.isInvalidPDFjsFont
  ) {
    return null;
  }

  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const sfntVersion = view.getUint32(0, false);
    const isTrueType = sfntVersion === 0x00010000 || sfntVersion === 0x74727565;
    const isCff = sfntVersion === 0x4f54544f; // 'OTTO'
    if (!isTrueType && !isCff) return null;

    const numTables = view.getUint16(4, false);
    if (numTables === 0 || 12 + numTables * 16 > data.byteLength) return null;

    const tables = new Map<string, Uint8Array>();
    for (let i = 0; i < numTables; i++) {
      const off = 12 + i * 16;
      const tag = String.fromCharCode(
        view.getUint8(off),
        view.getUint8(off + 1),
        view.getUint8(off + 2),
        view.getUint8(off + 3)
      );
      const offset = view.getUint32(off + 8, false);
      const length = view.getUint32(off + 12, false);
      if (offset + length <= data.byteLength && length > 0) {
        tables.set(tag, data.slice(offset, offset + length));
      }
    }

    const head = tables.get('head');
    const hhea = tables.get('hhea');
    const maxp = tables.get('maxp');
    const hmtx = tables.get('hmtx');
    const cmap = tables.get('cmap');
    if (!head || !hhea || !maxp || !hmtx || head.byteLength < 54 || hhea.byteLength < 36 || maxp.byteLength < 6) {
      return null;
    }

    const headView = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const hheaView = new DataView(hhea.buffer, hhea.byteOffset, hhea.byteLength);
    const maxpView = new DataView(maxp.buffer, maxp.byteOffset, maxp.byteLength);

    const unitsPerEm = headView.getUint16(18, false) || 1000;
    const indexToLocFormat = headView.getInt16(50, false);
    let numGlyphs = maxpView.getUint16(4, false);
    if (numGlyphs <= 1) return null;

    const hheaAscent = hheaView.getInt16(4, false);
    const hheaDescent = hheaView.getInt16(6, false);
    const numberOfHMetrics = hheaView.getUint16(34, false);

    const ascentRatio =
      hheaAscent > 0
        ? hheaAscent / unitsPerEm
        : fontObj.ascent && fontObj.ascent > 0
          ? fontObj.ascent
          : 0.88;
    const descentRatio =
      hheaDescent < 0
        ? Math.abs(hheaDescent) / unitsPerEm
        : fontObj.descent && fontObj.descent < 0
          ? Math.abs(fontObj.descent)
          : 0.22;

    const existingCmap = cmap ? parseExistingCmap(cmap, numGlyphs) : new Map<number, number>();
    const { advanceWidths, lsbs } = readHmtxAdvanceWidths(hmtx, numGlyphs, numberOfHMetrics);

    const loca = tables.get('loca');
    const glyf = tables.get('glyf');
    const hasTtfOutlines = Boolean(isTrueType && loca && glyf);
    const locaOffsets = hasTtfOutlines
      ? readLocaOffsets(loca!, numGlyphs, indexToLocFormat)
      : null;

    const isEmptyGlyph = (gid: number): boolean => {
      if (gid <= 0 || gid >= numGlyphs) return false;
      if (locaOffsets) {
        return locaOffsets[gid] === locaOffsets[gid + 1];
      }
      return false;
    };

    // Step 1: Build authoritative Unicode -> GID mapping using PDF.js toUnicode + toFontChar + existingCmap
    const unicodeToGid = new Map<number, number>();
    const mappedGidsFromToUnicode = new Set<number>();
    const remappedFontChars = new Set<number>();
    const toUnicodeEntries = readToUnicodeEntries(fontObj.toUnicode);

    let spacePdfCharCode: number | null = null;
    for (const [cc, str] of toUnicodeEntries) {
      const chars = Array.from(str);
      if (chars.length !== 1) continue;
      const cp = chars[0].codePointAt(0);
      if (cp === undefined || cp < 32) continue;

      if (cp === 32 || cp === 160) {
        if (spacePdfCharCode === null) spacePdfCharCode = cc;
        // Check if existingCmap already mapped this space via toFontChar
        const fc = getNumericMapValue(fontObj.toFontChar, cc);
        const fcGid = fc !== undefined ? existingCmap.get(fc) : undefined;
        if (fc !== undefined && fc !== cp) remappedFontChars.add(fc);
        if (fcGid && fcGid > 0 && fcGid < numGlyphs && (!locaOffsets || isEmptyGlyph(fcGid))) {
          unicodeToGid.set(cp, fcGid);
          mappedGidsFromToUnicode.add(fcGid);
        }
        continue;
      }

      // Skip private-use targets from toUnicode
      if (cp >= 0xe000 && cp <= 0xf8ff) continue;

      const fc = getNumericMapValue(fontObj.toFontChar, cc);
      if (fc !== undefined && fc !== cp) remappedFontChars.add(fc);
      let gid = fc !== undefined ? existingCmap.get(fc) : undefined;
      if (!gid) {
        gid = existingCmap.get(cp);
      }
      if (gid && gid > 0 && gid < numGlyphs && !unicodeToGid.has(cp)) {
        unicodeToGid.set(cp, gid);
        mappedGidsFromToUnicode.add(gid);
      }
    }

    // Step 2: Preserve any valid non-PUA Unicode entries already present in existingCmap
    // without letting raw/custom fontChar slots override glyphs already mapped by ToUnicode
    const hasAuthoritativeToUnicode = mappedGidsFromToUnicode.size > 0;
    for (const [cp, gid] of existingCmap) {
      if (cp < 32 || (cp >= 0xe000 && cp <= 0xf8ff) || cp === 0xffff) continue;
      if (hasAuthoritativeToUnicode && (remappedFontChars.has(cp) || mappedGidsFromToUnicode.has(gid))) {
        continue;
      }
      if (cp === 32 || cp === 160) {
        if (!unicodeToGid.has(cp) && (!locaOffsets || isEmptyGlyph(gid))) {
          unicodeToGid.set(cp, gid);
        }
        continue;
      }
      if (gid > 0 && gid < numGlyphs && !unicodeToGid.has(cp)) {
        unicodeToGid.set(cp, gid);
      }
    }

    if (unicodeToGid.size === 0) return null;

    // Step 3: Guarantee U+0020 (Space) and U+00A0 (NBSP) map to an empty glyph with exact PDF width
    let spaceGid = unicodeToGid.get(32) ?? 0;

    const rawPdfSpaceW =
      (spacePdfCharCode !== null
        ? getNumericMapValue(fontObj.widths, spacePdfCharCode)
        : undefined) ?? getNumericMapValue(fontObj.widths, 32);

    const targetSpaceAdvW = Math.max(
      Math.round(unitsPerEm * 0.16),
      Math.min(
        Math.round(unitsPerEm * 0.85),
        Math.round(
          ((rawPdfSpaceW && rawPdfSpaceW > 50 && rawPdfSpaceW < 1000
            ? rawPdfSpaceW
            : 265) /
            1000) *
            unitsPerEm
        )
      )
    );

    if (spaceGid === 0 && locaOffsets) {
      // 3a. In composite CIDFontType2 fonts (Chrome/Skia, pdf-lib, Word), spacePdfCharCode
      // is very often the exact GID of an empty space glyph in `glyf`/`hmtx`!
      if (
        fontObj.composite &&
        spacePdfCharCode !== null &&
        spacePdfCharCode > 0 &&
        spacePdfCharCode < numGlyphs &&
        isEmptyGlyph(spacePdfCharCode) &&
        advanceWidths[spacePdfCharCode] > 0
      ) {
        spaceGid = spacePdfCharCode;
      }

      // 3b. Otherwise look for any existing empty glyph whose width matches targetSpaceAdvW closely
      if (spaceGid === 0) {
        let bestGid = 0;
        let bestDiff = Infinity;
        for (let gid = 1; gid < numGlyphs; gid++) {
          if (!isEmptyGlyph(gid)) continue;
          const adv = advanceWidths[gid];
          if (adv <= 0) continue;
          const diff = Math.abs(adv - targetSpaceAdvW);
          if (diff <= Math.max(25, targetSpaceAdvW * 0.12) && diff < bestDiff) {
            bestDiff = diff;
            bestGid = gid;
          }
        }
        spaceGid = bestGid;
      }

      // 3c. Otherwise cleanly append a brand-new empty space glyph at gid = numGlyphs
      if (spaceGid === 0 && numGlyphs < 65534) {
        const newGid = numGlyphs;
        numGlyphs += 1;

        // Update maxp.numGlyphs
        const newMaxp = new Uint8Array(maxp);
        new DataView(newMaxp.buffer).setUint16(4, numGlyphs, false);
        tables.set('maxp', newMaxp);

        // Expand hmtx to full numGlyphs entries + append space (targetSpaceAdvW, 0)
        const newHmtx = new Uint8Array(numGlyphs * 4);
        const newHmtxView = new DataView(newHmtx.buffer);
        for (let gid = 0; gid < newGid; gid++) {
          newHmtxView.setUint16(gid * 4, advanceWidths[gid] ?? 0, false);
          newHmtxView.setInt16(gid * 4 + 2, lsbs[gid] ?? 0, false);
        }
        newHmtxView.setUint16(newGid * 4, targetSpaceAdvW, false);
        newHmtxView.setInt16(newGid * 4 + 2, 0, false);
        tables.set('hmtx', newHmtx);

        // Update hhea.numberOfHMetrics & advanceWidthMax
        const newHhea = new Uint8Array(hhea);
        const newHheaView = new DataView(newHhea.buffer);
        const curMaxAdv = newHheaView.getUint16(10, false);
        if (targetSpaceAdvW > curMaxAdv) {
          newHheaView.setUint16(10, targetSpaceAdvW, false);
        }
        newHheaView.setUint16(34, numGlyphs, false);
        tables.set('hhea', newHhea);

        // Update loca with 1 extra offset identical to last offset (zero-length empty glyph)
        const lastGlyfOffset = locaOffsets[newGid];
        const useLongLoca = indexToLocFormat !== 0 || lastGlyfOffset > 0x1fffe;
        if (useLongLoca) {
          const newLoca = new Uint8Array((numGlyphs + 1) * 4);
          const newLocaView = new DataView(newLoca.buffer);
          for (let i = 0; i <= newGid; i++) {
            newLocaView.setUint32(i * 4, locaOffsets[i], false);
          }
          newLocaView.setUint32(numGlyphs * 4, lastGlyfOffset, false);
          tables.set('loca', newLoca);

          if (indexToLocFormat === 0) {
            const newHead = new Uint8Array(head);
            new DataView(newHead.buffer).setInt16(50, 1, false);
            tables.set('head', newHead);
          }
        } else {
          const newLoca = new Uint8Array((numGlyphs + 1) * 2);
          const newLocaView = new DataView(newLoca.buffer);
          for (let i = 0; i <= newGid; i++) {
            newLocaView.setUint16(i * 2, locaOffsets[i] >> 1, false);
          }
          newLocaView.setUint16(numGlyphs * 2, lastGlyfOffset >> 1, false);
          tables.set('loca', newLoca);
        }

        // Keep `post` valid for strict OTS validators when numGlyphs changed
        const post = tables.get('post');
        if (post && post.byteLength >= 32) {
          const postVer = new DataView(post.buffer, post.byteOffset, post.byteLength).getUint32(
            0,
            false
          );
          if (postVer === 0x00020000) {
            // Downgrade Format 2.0 to Format 3.0 (preserves italicAngle & isFixedPitch, needs no glyph name table)
            const post3 = new Uint8Array(32);
            post3.set(post.subarray(0, 32), 0);
            new DataView(post3.buffer).setUint32(0, 0x00030000, false);
            tables.set('post', post3);
          }
        }

        spaceGid = newGid;
      }
    }

    if (spaceGid > 0 && spaceGid < numGlyphs) {
      unicodeToGid.set(32, spaceGid);
      unicodeToGid.set(160, spaceGid);
    }

    // Step 4: Replace `cmap` with our clean Unicode Format 4 (+ Format 12) table
    tables.set('cmap', buildUnicodeCmapTable(unicodeToGid));

    // Step 5: Reassemble SFNT container with valid sorted directory & checksums
    const sfntBytes = assembleSfnt(sfntVersion, tables);

    return {
      sfntBytes,
      charset: new Set(unicodeToGid.keys()),
      unitsPerEm,
      ascentRatio,
      descentRatio,
      isTrueType,
      hasSpace: spaceGid > 0,
      glyphCount: unicodeToGid.size,
    };
  } catch {
    return null;
  }
}
