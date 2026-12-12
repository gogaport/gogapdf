/**
 * Reconstructs clean, standards-compliant Unicode TrueType / OpenType (SFNT) binaries
 * from PDF.js embedded font objects (`fontObj.data` + `toUnicode` + `toFontChar` + `widths`).
 *
 * Why this is needed:
 * 1) PDF.js builds an internal SFNT `cmap` keyed by Private Use Area codes (`0xE000+`),
 *    omits space (`U+0020`), and duplicates `.notdef` (`gid 0`) at `numGlyphs - 1`
 *    (`dupFirstEntry`) often inheriting `advanceWidth = 0`.
 * 2) Subsetted PDFs (iText, Word, Chrome/Skia, wkhtmltopdf, ReportLab, Acrobat) frequently
 *    retain stale `cmap` / `ToUnicode` entries pointing to stripped 0-byte glyphs, zero-width
 *    glyphs, `.notdef` stub rectangles, broken composite glyphs, or stale GSUB/GPOS tables.
 *
 * This module strictly validates every glyph's binary outline (TrueType `glyf`/`loca` including
 * composite components, and CFF `CharStrings`), advance width, and uniqueness against `.notdef`
 * so ONLY genuinely renderable glyphs enter the rebuilt `cmap` and CSS `unicodeRange`.
 * Every unmapped character then falls back cleanly per-glyph to the exact-weight companion font.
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
    _map?: Record<string, string | number> | Array<string | number>;
    firstChar?: number;
    lastChar?: number;
    get?: (charCode: number) => string | undefined;
    forEach?: (cb: (charCode: number | string, unicode: string | number) => void) => void;
  } | null;
}

export interface RebuiltSfnt {
  sfntBytes: Uint8Array;
  charset: Set<number>;
  unicodeRange: string;
  unitsPerEm: number;
  ascentRatio: number;
  descentRatio: number;
  isTrueType: boolean;
  hasSpace: boolean;
  glyphCount: number;
}

const SUBSET_PREFIX_RE = /^[A-Z]{6}\+/;

// OpenType layout, vertical metric, bitmap, signature & numGlyphs-dependent hinting tables
// that can corrupt glyph shaping or cause Chrome OTS rejection when cmap/numGlyphs are rebuilt
const TABLES_TO_STRIP = new Set([
  'GSUB',
  'GPOS',
  'GDEF',
  'JSTF',
  'mort',
  'morx',
  'kern',
  'DSIG',
  'LTSH',
  'hdmx',
  'VDMX',
  'vhea',
  'vmtx',
  'VORG',
  'EBDT',
  'EBLC',
  'EBSC',
  'CBDT',
  'CBLC',
  'gasp',
  'fvar',
  'gvar',
  'avar',
  'HVAR',
  'VVAR',
  'MVAR',
  'STAT',
]);

// WinAnsi 0x80..0x9F Unicode mapping for simple embedded fonts lacking a ToUnicode CMap
const WIN_ANSI_EXTRA: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
  0x9e: 0x017e, 0x9f: 0x0178,
};

function isCombiningMark(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  );
}

function isWhitespaceCodePoint(cp: number): boolean {
  return (
    cp === 0x20 ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200b) ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000 ||
    cp === 0xfeff
  );
}

function isPrintableAscii(cp: number): boolean {
  return cp >= 0x21 && cp <= 0x7e;
}

function isBasicCyrillicLetter(cp: number): boolean {
  return (cp >= 0x0410 && cp <= 0x044f) || cp === 0x0401 || cp === 0x0451;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function hashBytes(bytes: Uint8Array): string {
  // Fast FNV-1a 64-bit-ish signature (two 32-bit hashes + length) for stub deduplication
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= b + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${bytes.byteLength}:${h1.toString(16)}:${h2.toString(16)}`;
}

function formatHexCp(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

export function buildUnicodeRangeString(charset: Set<number>): string {
  const sorted = Array.from(charset)
    .filter((cp) => cp >= 0x20 && cp <= 0x10ffff)
    .sort((a, b) => a - b);
  if (sorted.length === 0) return '';

  const parts: string[] = [];
  let start = sorted[0];
  let end = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const cp = sorted[i];
    if (cp === end + 1) {
      end = cp;
    } else {
      parts.push(
        start === end
          ? `U+${formatHexCp(start)}`
          : `U+${formatHexCp(start)}-${formatHexCp(end)}`
      );
      start = cp;
      end = cp;
    }
  }
  parts.push(
    start === end
      ? `U+${formatHexCp(start)}`
      : `U+${formatHexCp(start)}-${formatHexCp(end)}`
  );
  return parts.join(', ');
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

function decodeToUnicodeValue(val: string | number | undefined): string | null {
  if (typeof val === 'string' && val.length > 0) return val;
  if (typeof val === 'number' && Number.isInteger(val) && val >= 32 && val <= 0x10ffff) {
    return String.fromCodePoint(val);
  }
  return null;
}

function readToUnicodeEntries(
  toUnicode: PdfJsFontLike['toUnicode'],
  toFontChar?: PdfJsFontLike['toFontChar'],
  existingCmap?: Map<number, number>
): Array<[number, string]> {
  const entries: Array<[number, string]> = [];
  if (!toUnicode) return entries;

  if (typeof toUnicode.forEach === 'function') {
    try {
      toUnicode.forEach((rawCc, rawVal) => {
        const cc = typeof rawCc === 'number' ? rawCc : Number(rawCc);
        const str = decodeToUnicodeValue(rawVal);
        if (!Number.isNaN(cc) && str) {
          entries.push([cc, str]);
        }
      });
      if (entries.length > 0) return entries;
    } catch {
      // fall through to _map / IdentityToUnicodeMap inspection
    }
  }

  const rawMap = toUnicode._map;
  if (rawMap) {
    if (rawMap instanceof Map) {
      for (const [rawCc, rawVal] of rawMap.entries()) {
        const cc = typeof rawCc === 'number' ? rawCc : Number(rawCc);
        const str = decodeToUnicodeValue(rawVal);
        if (!Number.isNaN(cc) && str) entries.push([cc, str]);
      }
    } else if (Array.isArray(rawMap)) {
      for (let cc = 0; cc < rawMap.length; cc++) {
        const str = decodeToUnicodeValue(rawMap[cc]);
        if (str) entries.push([cc, str]);
      }
    } else if (typeof rawMap === 'object') {
      for (const [k, rawVal] of Object.entries(rawMap)) {
        const cc = Number(k);
        const str = decodeToUnicodeValue(rawVal);
        if (!Number.isNaN(cc) && str) {
          entries.push([cc, str]);
        }
      }
    }
    if (entries.length > 0) return entries;
  }

  // Serialized IdentityToUnicodeMap from PDF.js worker (`{ firstChar, lastChar }` without `_map`)
  if (typeof toUnicode.firstChar === 'number' && typeof toUnicode.lastChar === 'number') {
    const lo = Math.max(32, toUnicode.firstChar);
    const hi = Math.min(0x10ffff, toUnicode.lastChar);
    const seen = new Set<number>();
    const addCandidate = (cc: number) => {
      if (cc < lo || cc > hi || seen.has(cc)) return;
      seen.add(cc);
      entries.push([cc, String.fromCodePoint(cc)]);
    };
    if (Array.isArray(toFontChar)) {
      for (let cc = 0; cc < toFontChar.length; cc++) {
        if (toFontChar[cc] !== undefined) addCandidate(cc);
      }
    } else if (toFontChar && typeof toFontChar === 'object') {
      for (const k of Object.keys(toFontChar)) {
        const cc = Number(k);
        if (!Number.isNaN(cc)) addCandidate(cc);
      }
    }
    if (existingCmap) {
      for (const cp of existingCmap.keys()) {
        addCandidate(cp);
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

/**
 * Parse a CFF 1.0 INDEX structure to extract item byte slices and end offset.
 */
function parseCffIndex(
  bytes: Uint8Array,
  pos: number
): { items: Uint8Array[]; endPos: number } | null {
  if (pos + 2 > bytes.byteLength) return null;
  const count = (bytes[pos] << 8) | bytes[pos + 1];
  if (count === 0) return { items: [], endPos: pos + 2 };
  if (pos + 3 > bytes.byteLength) return null;
  const offSize = bytes[pos + 2];
  if (offSize < 1 || offSize > 4) return null;

  const offsetsStart = pos + 3;
  const dataBase = offsetsStart + (count + 1) * offSize - 1;
  if (dataBase + 1 > bytes.byteLength) return null;

  const readOff = (idx: number): number => {
    let val = 0;
    const o = offsetsStart + idx * offSize;
    for (let k = 0; k < offSize; k++) {
      val = (val << 8) | bytes[o + k];
    }
    return val;
  };

  const items: Uint8Array[] = [];
  let prev = readOff(0);
  for (let i = 0; i < count; i++) {
    const next = readOff(i + 1);
    const s = dataBase + prev;
    const e = dataBase + next;
    if (s < 0 || e < s || e > bytes.byteLength) return null;
    items.push(bytes.subarray(s, e));
    prev = next;
  }
  return { items, endPos: dataBase + prev };
}

/**
 * Extract the CFF 1.0 CharStrings array from a `CFF ` table so we can validate
 * that CFF glyphs actually contain drawing operations and are not empty or `.notdef` clones.
 */
function extractCffCharStrings(cff: Uint8Array): Uint8Array[] | null {
  if (cff.byteLength < 8 || cff[0] !== 1) return null;
  const hdrSize = cff[2];
  const nameIdx = parseCffIndex(cff, hdrSize);
  if (!nameIdx) return null;
  const topDictIdx = parseCffIndex(cff, nameIdx.endPos);
  if (!topDictIdx || topDictIdx.items.length === 0) return null;

  // Scan Top DICT for operator 17 (CharStrings offset)
  const dict = topDictIdx.items[0];
  let charStringsOffset = -1;
  const stack: number[] = [];
  let p = 0;
  while (p < dict.byteLength) {
    const b0 = dict[p++];
    if (b0 === 28) {
      if (p + 2 > dict.byteLength) break;
      const val = (dict[p] << 8) | dict[p + 1];
      stack.push(val >= 0x8000 ? val - 0x10000 : val);
      p += 2;
    } else if (b0 === 29) {
      if (p + 4 > dict.byteLength) break;
      const val =
        ((dict[p] << 24) | (dict[p + 1] << 16) | (dict[p + 2] << 8) | dict[p + 3]) | 0;
      stack.push(val);
      p += 4;
    } else if (b0 === 30) {
      // Real number nibble stream ended by 0x0F
      while (p < dict.byteLength) {
        const nb = dict[p++];
        if ((nb >> 4) === 0x0f || (nb & 0x0f) === 0x0f) break;
      }
      stack.push(0);
    } else if (b0 >= 32 && b0 <= 246) {
      stack.push(b0 - 139);
    } else if (b0 >= 247 && b0 <= 250) {
      if (p >= dict.byteLength) break;
      stack.push((b0 - 247) * 256 + dict[p++] + 108);
    } else if (b0 >= 251 && b0 <= 254) {
      if (p >= dict.byteLength) break;
      stack.push(-(b0 - 251) * 256 - dict[p++] - 108);
    } else if (b0 === 12) {
      p++; // 2-byte operator
      stack.length = 0;
    } else {
      if (b0 === 17 && stack.length > 0) {
        charStringsOffset = stack[stack.length - 1];
        break;
      }
      stack.length = 0;
    }
  }

  if (charStringsOffset <= 0 || charStringsOffset >= cff.byteLength) return null;
  const csIdx = parseCffIndex(cff, charStringsOffset);
  return csIdx ? csIdx.items : null;
}

/**
 * Check whether a Type 2 CFF CharString contains actual drawing/subroutine commands
 * (as opposed to an empty `endchar` or width + `endchar` whitespace/stripped glyph).
 * Accurately tracks stem hint count so `hintmask`/`cntrmask` bitmask bytes never false-trigger `endchar`.
 */
function cffCharStringHasDrawingOps(cs: Uint8Array): boolean {
  if (cs.byteLength <= 1) return false;
  let p = 0;
  let argCount = 0;
  let hintCount = 0;
  while (p < cs.byteLength) {
    const b0 = cs[p++];
    if (b0 >= 32 && b0 <= 246) {
      argCount++;
    } else if (b0 >= 247 && b0 <= 254) {
      p += 1;
      argCount++;
    } else if (b0 === 28) {
      p += 2;
      argCount++;
    } else if (b0 === 255) {
      p += 4;
      argCount++;
    } else if (b0 === 12) {
      p += 1;
      argCount = 0;
    } else if (b0 === 1 || b0 === 3 || b0 === 18 || b0 === 23) {
      // hstem / vstem / hstemhm / vstemhm
      hintCount += Math.floor(argCount / 2);
      argCount = 0;
    } else if (b0 === 19 || b0 === 20) {
      // hintmask / cntrmask followed by ceil(hintCount / 8) mask bytes
      hintCount += Math.floor(argCount / 2);
      argCount = 0;
      p += Math.ceil(hintCount / 8);
    } else if (
      // Path movement / line / curve / subroutine operators
      b0 === 4 ||
      b0 === 5 ||
      b0 === 6 ||
      b0 === 7 ||
      b0 === 8 ||
      b0 === 10 ||
      b0 === 21 ||
      b0 === 22 ||
      b0 === 24 ||
      b0 === 25 ||
      b0 === 26 ||
      b0 === 27 ||
      b0 === 29 ||
      b0 === 30 ||
      b0 === 31
    ) {
      return true;
    } else if (b0 === 14) {
      // endchar with >=4 args is a deprecated Type 2 seac composite glyph (e.g. accented letters)
      return argCount >= 4;
    } else {
      argCount = 0;
    }
  }
  return false;
}

/**
 * Verify that a TrueType glyph in `glyf`/`loca` actually draws visible contours
 * (non-empty bytes, valid non-degenerate contours on simple glyphs,
 * and if composite, all referenced component glyphs non-empty and renderable).
 */
function isTrueTypeGlyphRenderable(
  glyf: Uint8Array,
  locaOffsets: number[],
  gid: number,
  numGlyphs: number,
  depth = 0
): boolean {
  if (depth > 4 || gid <= 0 || gid >= numGlyphs) return false;
  const start = locaOffsets[gid];
  const end = locaOffsets[gid + 1];
  const byteLen = end - start;
  if (byteLen < 10 || end > glyf.byteLength) return false;

  const view = new DataView(glyf.buffer, glyf.byteOffset + start, byteLen);
  const numberOfContours = view.getInt16(0, false);

  if (numberOfContours === 0) return false;

  if (numberOfContours > 0) {
    const xMin = view.getInt16(2, false);
    const yMin = view.getInt16(4, false);
    const xMax = view.getInt16(6, false);
    const yMax = view.getInt16(8, false);
    // Verify contour endpoint array + instructionLength fit and encode at least 3 points
    // (rejects PDF.js's 16-byte dummy simpleGlyph which has lastEndPt === 0)
    const minHeader = 10 + numberOfContours * 2 + 2;
    if (minHeader > byteLen) return false;
    const lastEndPt = view.getUint16(10 + (numberOfContours - 1) * 2, false);
    if (lastEndPt < 2) return false;
    // Allow subsetters that zeroed all 4 bbox fields on genuine multi-point outlines,
    // while still rejecting inverted/degenerate non-zero boxes
    const allZeroBbox = xMin === 0 && yMin === 0 && xMax === 0 && yMax === 0;
    if (!allZeroBbox && (xMax <= xMin || yMax <= yMin)) return false;
    return byteLen >= minHeader + 3;
  }

  // Composite glyph (numberOfContours < 0): verify every referenced component glyph exists and draws!
  let pos = 10;
  let compCount = 0;
  while (pos + 4 <= byteLen) {
    const flags = view.getUint16(pos, false);
    const compGid = view.getUint16(pos + 2, false);
    if (
      compGid <= 0 ||
      compGid >= numGlyphs ||
      !isTrueTypeGlyphRenderable(glyf, locaOffsets, compGid, numGlyphs, depth + 1)
    ) {
      return false;
    }
    compCount++;
    pos += 4;
    pos += (flags & 0x0001) !== 0 ? 4 : 2; // ARG_1_AND_2_ARE_WORDS
    if ((flags & 0x0008) !== 0) pos += 2; // WE_HAVE_A_SCALE
    else if ((flags & 0x0040) !== 0) pos += 4; // WE_HAVE_AN_X_AND_Y_SCALE
    else if ((flags & 0x0080) !== 0) pos += 8; // WE_HAVE_A_TWO_BY_TWO
    if ((flags & 0x0020) === 0) break; // MORE_COMPONENTS
  }
  return compCount > 0;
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

  // Format 4 stores its byte length in uint16 (max 65535 -> max ~8189 segments)
  const rawFmt4 = bmpPairs.length <= 8000 ? buildFormat4Subtable(bmpPairs) : null;
  const fmt4 = rawFmt4 && rawFmt4.byteLength <= 65535 ? rawFmt4 : null;
  const fmt12 = hasAstral || !fmt4 ? buildFormat12Subtable(allPairs) : null;

  const records: Array<{ platformId: number; encodingId: number; isFmt12: boolean }> = [];
  if (fmt4) records.push({ platformId: 0, encodingId: 3, isFmt12: false });
  if (fmt12) records.push({ platformId: 0, encodingId: 4, isFmt12: true });
  if (fmt4) records.push({ platformId: 3, encodingId: 1, isFmt12: false });
  if (fmt12) records.push({ platformId: 3, encodingId: 10, isFmt12: true });

  const headerSize = 4 + records.length * 8;
  const fmt4Offset = headerSize;
  const fmt12Offset = headerSize + (fmt4 ? fmt4.byteLength : 0);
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

  if (fmt4) cmap.set(fmt4, fmt4Offset);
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
 *
 * Strictly validates every mapped glyph's outline, bounding box, advance width,
 * composite components, and uniqueness against `.notdef` so missing/stripped characters
 * NEVER produce invisible letters or zero-width overlapping `.notdef` squares.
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
        if (!TABLES_TO_STRIP.has(tag)) {
          tables.set(tag, data.slice(offset, offset + length));
        }
      }
    }

    const head = tables.get('head');
    const hhea = tables.get('hhea');
    const maxp = tables.get('maxp');
    const hmtx = tables.get('hmtx');
    const cmap = tables.get('cmap');
    if (
      !head ||
      !hhea ||
      !maxp ||
      !hmtx ||
      head.byteLength < 54 ||
      hhea.byteLength < 36 ||
      maxp.byteLength < 6
    ) {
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

    const cffTable = isCff ? tables.get('CFF ') : undefined;
    const cffCharStrings = cffTable ? extractCffCharStrings(cffTable) : null;

    // Extract gid 0 (.notdef) outline bytes so we can reject PDF.js's `dupFirstEntry`
    // (`gid = numGlyphs - 1`) and any subsetter-cloned `.notdef` stub rectangles!
    let notdefBytes: Uint8Array | null = null;
    if (locaOffsets && glyf && locaOffsets[1] > locaOffsets[0] && locaOffsets[1] <= glyf.byteLength) {
      notdefBytes = glyf.subarray(locaOffsets[0], locaOffsets[1]);
    } else if (cffCharStrings && cffCharStrings.length > 0 && cffCharStrings[0].byteLength > 1) {
      notdefBytes = cffCharStrings[0];
    }

    const getGlyphOutlineBytes = (gid: number): Uint8Array | null => {
      if (gid < 0 || gid >= numGlyphs) return null;
      if (locaOffsets && glyf) {
        const s = locaOffsets[gid];
        const e = locaOffsets[gid + 1];
        if (e <= s || e > glyf.byteLength) return null;
        return glyf.subarray(s, e);
      }
      if (cffCharStrings && gid < cffCharStrings.length) {
        return cffCharStrings[gid];
      }
      return null;
    };

    const isEmptyGlyph = (gid: number): boolean => {
      if (gid <= 0 || gid >= numGlyphs) return false;
      if (locaOffsets) {
        return locaOffsets[gid] === locaOffsets[gid + 1];
      }
      if (cffCharStrings && gid < cffCharStrings.length) {
        return !cffCharStringHasDrawingOps(cffCharStrings[gid]);
      }
      return false;
    };

    const minPrintableAdvW = Math.max(1, Math.round(unitsPerEm * 0.04));

    const getPdfWidthForChar = (pdfCharCode?: number): number | undefined => {
      if (pdfCharCode !== undefined) {
        const w = getNumericMapValue(fontObj.widths, pdfCharCode);
        if (w !== undefined) return w;
      }
      if (
        typeof fontObj.defaultWidth === 'number' &&
        Number.isFinite(fontObj.defaultWidth) &&
        fontObj.defaultWidth >= 50 &&
        fontObj.defaultWidth <= 2500
      ) {
        return fontObj.defaultWidth;
      }
      return undefined;
    };

    /**
     * Strict binary validation for any non-whitespace glyph candidate:
     * rejects empty outlines, degenerate bboxes, missing composite components,
     * zero/tiny advance widths (unless PDF `/Widths` supplies a valid positive width to repair `hmtx`),
     * and `.notdef` clones (including PDF.js dupFirstEntry).
     */
    const isValidPrintableGlyph = (cp: number, gid: number, pdfCharCode?: number): boolean => {
      if (gid <= 0 || gid >= numGlyphs) return false;

      // Reject combining-less zero/garbage advance widths (prevents overlapping/invisible chars!),
      // while rescuing CFF/subset fonts whose `hmtx` was zeroed by PDF.js when `/Widths` has the real width
      if (!isCombiningMark(cp)) {
        const advW = advanceWidths[gid] ?? 0;
        const explicitPdfW =
          pdfCharCode !== undefined ? getNumericMapValue(fontObj.widths, pdfCharCode) : undefined;
        if (explicitPdfW !== undefined && explicitPdfW <= 0) return false;
        if (advW < minPrintableAdvW) {
          const repairW = explicitPdfW ?? getPdfWidthForChar(pdfCharCode);
          if (repairW === undefined || repairW < 40) return false;
        }
      }

      if (locaOffsets && glyf) {
        if (!isTrueTypeGlyphRenderable(glyf, locaOffsets, gid, numGlyphs)) {
          return false;
        }
        if (notdefBytes) {
          const gBytes = getGlyphOutlineBytes(gid);
          if (gBytes && bytesEqual(gBytes, notdefBytes)) return false;
        }
        return true;
      }

      if (cffCharStrings) {
        if (gid >= cffCharStrings.length) return false;
        const cs = cffCharStrings[gid];
        if (!cffCharStringHasDrawingOps(cs)) return false;
        if (notdefBytes && bytesEqual(cs, notdefBytes)) return false;
        return true;
      }

      return false;
    };

    // Step 1: Build authoritative Unicode -> GID mapping using PDF.js toUnicode + toFontChar + existingCmap
    const unicodeToGid = new Map<number, number>();
    const gidToPdfWidth = new Map<number, number[]>();
    const mappedGidsFromToUnicode = new Set<number>();
    const remappedFontChars = new Set<number>();
    const toUnicodeEntries = readToUnicodeEntries(
      fontObj.toUnicode,
      fontObj.toFontChar,
      existingCmap
    );

    const recordPdfWidth = (gid: number, cc?: number) => {
      const explicitW = cc !== undefined ? getNumericMapValue(fontObj.widths, cc) : undefined;
      const pdfW =
        explicitW ??
        ((advanceWidths[gid] ?? 0) < minPrintableAdvW ? getPdfWidthForChar(cc) : undefined);
      if (pdfW !== undefined && pdfW >= 40 && pdfW <= 2500) {
        const list = gidToPdfWidth.get(gid) ?? [];
        list.push(pdfW);
        gidToPdfWidth.set(gid, list);
      }
    };

    let spacePdfCharCode: number | null = null;
    for (const [cc, str] of toUnicodeEntries) {
      const chars = Array.from(str);
      if (chars.length !== 1) continue;
      const cp = chars[0].codePointAt(0);
      if (cp === undefined || cp < 32) continue;

      if (cp === 32 || cp === 160) {
        if (spacePdfCharCode === null) spacePdfCharCode = cc;
        const fc = getNumericMapValue(fontObj.toFontChar, cc);
        const fcGid =
          (fc !== undefined ? existingCmap.get(fc) : undefined) ??
          existingCmap.get(cc);
        if (fc !== undefined && fc !== cp) remappedFontChars.add(fc);
        if (
          fcGid &&
          fcGid > 0 &&
          fcGid < numGlyphs &&
          isEmptyGlyph(fcGid) &&
          ((advanceWidths[fcGid] ?? 0) >= minPrintableAdvW ||
            (getNumericMapValue(fontObj.widths, cc) ?? 0) >= 50)
        ) {
          unicodeToGid.set(cp, fcGid);
          mappedGidsFromToUnicode.add(fcGid);
        }
        continue;
      }

      // Skip private-use targets and other invisible whitespace controls
      if ((cp >= 0xe000 && cp <= 0xf8ff) || isWhitespaceCodePoint(cp)) continue;

      const fc = getNumericMapValue(fontObj.toFontChar, cc);
      if (fc !== undefined && fc !== cp) remappedFontChars.add(fc);
      let gid = fc !== undefined ? existingCmap.get(fc) : undefined;
      if (!gid && fc !== undefined && fc < 0x100) {
        gid = existingCmap.get(0xf000 + fc);
      }
      if (!gid) {
        gid = existingCmap.get(cc);
      }
      if (!gid && cc < 0x100) {
        gid = existingCmap.get(0xf000 + cc);
      }
      if (!gid) {
        gid = existingCmap.get(cp);
      }
      if (!gid && fontObj.composite && fc === undefined && cc > 0 && cc < numGlyphs) {
        gid = cc;
      }
      if (gid && !unicodeToGid.has(cp) && isValidPrintableGlyph(cp, gid, cc)) {
        unicodeToGid.set(cp, gid);
        mappedGidsFromToUnicode.add(gid);
        recordPdfWidth(gid, cc);
      }
    }

    // Step 1.5: Fallback for simple (non-composite) embedded fonts missing a ToUnicode CMap
    // whose PDF.js `existingCmap` only maps Private Use Area `toFontChar[cc]` codes.
    if (mappedGidsFromToUnicode.size === 0 && !fontObj.composite && fontObj.toFontChar) {
      for (let cc = 32; cc <= 255; cc++) {
        const fc = getNumericMapValue(fontObj.toFontChar, cc);
        if (fc === undefined) continue;
        const gid =
          existingCmap.get(fc) ??
          (fc < 0x100 ? existingCmap.get(0xf000 + fc) : undefined);
        if (!gid || gid <= 0 || gid >= numGlyphs) continue;
        const cp = cc >= 0x80 && cc <= 0x9f ? WIN_ANSI_EXTRA[cc] : cc;
        if (!cp || cp < 32) continue;
        if (cp === 32 || cp === 160) {
          if (spacePdfCharCode === null) spacePdfCharCode = cc;
          if (!unicodeToGid.has(cp) && isEmptyGlyph(gid)) {
            unicodeToGid.set(cp, gid);
          }
          continue;
        }
        if (!unicodeToGid.has(cp) && isValidPrintableGlyph(cp, gid, cc)) {
          unicodeToGid.set(cp, gid);
          mappedGidsFromToUnicode.add(gid);
          recordPdfWidth(gid, cc);
        }
      }
    }

    // Step 2: Only harvest extra entries from existingCmap when the font does NOT have an
    // authoritative ToUnicode CMap (e.g. simple WinAnsi/MacRoman fonts without ToUnicode)
    // OR is clearly a non-subsetted font. Every single candidate is still strictly validated!
    const isSubsetted =
      Boolean(fontObj.composite) || SUBSET_PREFIX_RE.test(fontObj.name || '');
    const hasAuthoritativeToUnicode = mappedGidsFromToUnicode.size > 0;

    if (!hasAuthoritativeToUnicode || !isSubsetted) {
      for (const [cp, gid] of existingCmap) {
        if (cp < 32 || (cp >= 0xe000 && cp <= 0xf8ff) || cp === 0xffff) continue;
        if (
          hasAuthoritativeToUnicode &&
          (remappedFontChars.has(cp) || mappedGidsFromToUnicode.has(gid))
        ) {
          continue;
        }
        if (cp === 32 || cp === 160) {
          if (
            !unicodeToGid.has(cp) &&
            isEmptyGlyph(gid) &&
            (advanceWidths[gid] ?? 0) >= minPrintableAdvW
          ) {
            unicodeToGid.set(cp, gid);
          }
          continue;
        }
        if (isWhitespaceCodePoint(cp)) continue;
        if (!unicodeToGid.has(cp) && isValidPrintableGlyph(cp, gid)) {
          unicodeToGid.set(cp, gid);
          recordPdfWidth(gid);
        }
      }
    }

    // Step 2.5: Reject shared/duplicate stub glyphs within the same script (ASCII or Cyrillic)!
    // Allow legitimate geometric lookalikes (I/l/|, O/0) AND case-equivalent pairs (A/a, Б/б)
    // used in all-caps / small-caps / unicase display fonts so they are NEVER wiped out!
    const isLegitimateLookalikePair = (cps: number[]): boolean => {
      if (cps.length !== 2) return false;
      const a = Math.min(cps[0], cps[1]);
      const b = Math.max(cps[0], cps[1]);
      // Case-equivalent pair (e.g. A/a, Б/б in all-caps/unicase fonts)
      if (String.fromCodePoint(a).toLowerCase() === String.fromCodePoint(b).toLowerCase()) {
        return true;
      }
      // I (0x49) / l (0x6C) / | (0x7C) and 0 (0x30) / O (0x4F)
      return (
        (a === 0x49 && b === 0x6c) ||
        (a === 0x49 && b === 0x7c) ||
        (a === 0x6c && b === 0x7c) ||
        (a === 0x30 && b === 0x4f)
      );
    };
    const poisonedGids = new Set<number>();
    const poisonedOutlines = new Set<string>();
    const collectDuplicateStubs = (predicate: (cp: number) => boolean) => {
      const gidOwners = new Map<number, number[]>();
      const outlineOwners = new Map<string, number[]>();
      for (const [cp, gid] of unicodeToGid) {
        if (!predicate(cp)) continue;
        const gList = gidOwners.get(gid) ?? [];
        gList.push(cp);
        gidOwners.set(gid, gList);

        const outline = getGlyphOutlineBytes(gid);
        if (outline && outline.byteLength > 0) {
          const sig = hashBytes(outline);
          const oList = outlineOwners.get(sig) ?? [];
          oList.push(cp);
          outlineOwners.set(sig, oList);
        }
      }
      for (const [gid, cps] of gidOwners) {
        if (cps.length >= 2 && !isLegitimateLookalikePair(cps)) poisonedGids.add(gid);
      }
      for (const [sig, cps] of outlineOwners) {
        if (cps.length >= 2 && !isLegitimateLookalikePair(cps)) poisonedOutlines.add(sig);
      }
    };

    collectDuplicateStubs(isPrintableAscii);
    collectDuplicateStubs(isBasicCyrillicLetter);

    if (poisonedGids.size > 0 || poisonedOutlines.size > 0) {
      for (const [cp, gid] of Array.from(unicodeToGid.entries())) {
        if (cp === 32 || cp === 160) continue;
        if (poisonedGids.has(gid)) {
          unicodeToGid.delete(cp);
          continue;
        }
        const outline = getGlyphOutlineBytes(gid);
        if (outline && poisonedOutlines.has(hashBytes(outline))) {
          unicodeToGid.delete(cp);
        }
      }
    }

    if (unicodeToGid.size === 0) return null;

    // Step 2.8: Repair zero-width `hmtx` entries (common in CFF/Type1C subsets) and sync
    // TrueType advance widths to explicit PDF `/Widths` when they differ slightly.
    // For CFF fonts with valid existing `hmtx` widths, preserve them so non-1000-UPM FontMatrix
    // scaling never doubles glyph advances.
    let hmtxDirty = false;
    if (gidToPdfWidth.size > 0) {
      for (const [gid, pdfWs] of gidToPdfWidth) {
        if (gid <= 0 || gid >= numGlyphs || pdfWs.length !== 1) continue;
        const expectedAdv = Math.round((pdfWs[0] / 1000) * unitsPerEm);
        const curAdv = advanceWidths[gid] ?? 0;
        if (expectedAdv < minPrintableAdvW) continue;
        if (curAdv < minPrintableAdvW) {
          // Repair missing/zero `hmtx` width directly from PDF `/Widths`
          advanceWidths[gid] = expectedAdv;
          hmtxDirty = true;
        } else if (
          isTrueType &&
          expectedAdv >= curAdv * 0.65 &&
          expectedAdv <= curAdv * 1.55 &&
          Math.abs(expectedAdv - curAdv) > Math.max(4, unitsPerEm * 0.02)
        ) {
          advanceWidths[gid] = expectedAdv;
          hmtxDirty = true;
        }
      }
    }

    // Step 3: Guarantee U+0020 (Space) and U+00A0 (NBSP) map to an empty glyph with exact PDF width
    let spaceGid = unicodeToGid.get(32) ?? 0;

    const namedSpaceW =
      fontObj.widths && !Array.isArray(fontObj.widths)
        ? fontObj.widths['space']
        : undefined;
    const rawPdfSpaceW =
      (spacePdfCharCode !== null
        ? getNumericMapValue(fontObj.widths, spacePdfCharCode)
        : undefined) ??
      getNumericMapValue(fontObj.widths, 32) ??
      (typeof namedSpaceW === 'number' && Number.isFinite(namedSpaceW)
        ? namedSpaceW
        : undefined);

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

    if (spaceGid > 0 && rawPdfSpaceW && rawPdfSpaceW > 50 && rawPdfSpaceW < 1000) {
      const curSpaceAdv = advanceWidths[spaceGid] ?? 0;
      if (
        curSpaceAdv < minPrintableAdvW ||
        (isTrueType &&
          targetSpaceAdvW >= curSpaceAdv * 0.65 &&
          targetSpaceAdvW <= curSpaceAdv * 1.55 &&
          Math.abs(curSpaceAdv - targetSpaceAdvW) > Math.max(4, unitsPerEm * 0.02))
      ) {
        advanceWidths[spaceGid] = targetSpaceAdvW;
        hmtxDirty = true;
      }
    }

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
        advanceWidths.push(targetSpaceAdvW);
        lsbs.push(0);
        hmtxDirty = true;

        const newMaxp = new Uint8Array(maxp);
        new DataView(newMaxp.buffer).setUint16(4, numGlyphs, false);
        tables.set('maxp', newMaxp);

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

        spaceGid = newGid;
      }
    } else if (spaceGid === 0 && cffCharStrings) {
      // CFF font: find an existing empty glyph with matching space advance width;
      // if none within 15%, reuse any unmapped empty glyph and repair its hmtx width!
      let bestGid = 0;
      let bestDiff = Infinity;
      let anyEmptyUnmappedGid = 0;
      const mappedGidSet = new Set(unicodeToGid.values());
      for (let gid = 1; gid < Math.min(numGlyphs, cffCharStrings.length); gid++) {
        if (!isEmptyGlyph(gid)) continue;
        if (!mappedGidSet.has(gid) && anyEmptyUnmappedGid === 0) {
          anyEmptyUnmappedGid = gid;
        }
        const adv = advanceWidths[gid] ?? 0;
        if (adv <= 0) continue;
        const diff = Math.abs(adv - targetSpaceAdvW);
        if (diff <= Math.max(30, targetSpaceAdvW * 0.15) && diff < bestDiff) {
          bestDiff = diff;
          bestGid = gid;
        }
      }
      if (bestGid > 0) {
        spaceGid = bestGid;
      } else if (anyEmptyUnmappedGid > 0) {
        spaceGid = anyEmptyUnmappedGid;
        advanceWidths[spaceGid] = targetSpaceAdvW;
        hmtxDirty = true;
      }
    }

    if (hmtxDirty) {
      const newHmtx = new Uint8Array(numGlyphs * 4);
      const newHmtxView = new DataView(newHmtx.buffer);
      let maxAdv = 0;
      for (let gid = 0; gid < numGlyphs; gid++) {
        const adv = advanceWidths[gid] ?? 0;
        if (adv > maxAdv) maxAdv = adv;
        newHmtxView.setUint16(gid * 4, adv, false);
        newHmtxView.setInt16(gid * 4 + 2, lsbs[gid] ?? 0, false);
      }
      tables.set('hmtx', newHmtx);

      const newHhea = new Uint8Array(hhea);
      const newHheaView = new DataView(newHhea.buffer);
      const curMaxAdv = newHheaView.getUint16(10, false);
      if (maxAdv > curMaxAdv) {
        newHheaView.setUint16(10, maxAdv, false);
      }
      newHheaView.setUint16(34, numGlyphs, false);
      tables.set('hhea', newHhea);
    }

    // Downgrade `post` v2.0 -> v3.0 so Chrome OTS never rejects truncated/mismatched glyph-name tables
    const post = tables.get('post');
    if (post && post.byteLength >= 32) {
      const postVer = new DataView(post.buffer, post.byteOffset, post.byteLength).getUint32(
        0,
        false
      );
      if (postVer === 0x00020000) {
        const post3 = new Uint8Array(32);
        post3.set(post.subarray(0, 32), 0);
        new DataView(post3.buffer).setUint32(0, 0x00030000, false);
        tables.set('post', post3);
      }
    }

    if (spaceGid > 0 && spaceGid < numGlyphs) {
      unicodeToGid.set(32, spaceGid);
      unicodeToGid.set(160, spaceGid);
    }

    // Step 4: Replace `cmap` with our strictly validated Unicode Format 4 (+ Format 12) table
    tables.set('cmap', buildUnicodeCmapTable(unicodeToGid));

    // Step 5: Reassemble SFNT container with valid sorted directory & checksums
    const sfntBytes = assembleSfnt(sfntVersion, tables);
    const charset = new Set(unicodeToGid.keys());

    return {
      sfntBytes,
      charset,
      unicodeRange: buildUnicodeRangeString(charset),
      unitsPerEm,
      ascentRatio,
      descentRatio,
      isTrueType,
      hasSpace: spaceGid > 0,
      glyphCount: charset.size,
    };
  } catch {
    return null;
  }
}

function buildMinimalNameTable(family: string, subfamily: string): Uint8Array {
  const safeFamily = (family.replace(/[^\x20-\x7e]/g, '') || 'PDFDocFont').slice(0, 48);
  const safeSub = (subfamily.replace(/[^\x20-\x7e]/g, '') || 'Regular').slice(0, 24);
  const fullName = safeSub === 'Regular' ? safeFamily : `${safeFamily} ${safeSub}`;
  const psName = `${safeFamily}-${safeSub}`.replace(/[^A-Za-z0-9-]/g, '').slice(0, 60) || 'PDFDocFont';

  const entries: Array<[number, string]> = [
    [1, safeFamily],
    [2, safeSub],
    [4, fullName],
    [6, psName],
  ];
  const encoded = entries.map(([id, str]) => {
    const buf = new Uint8Array(str.length * 2);
    const v = new DataView(buf.buffer);
    for (let i = 0; i < str.length; i++) {
      v.setUint16(i * 2, str.charCodeAt(i), false);
    }
    return { id, buf };
  });

  const headerLen = 6 + encoded.length * 12;
  const strLen = encoded.reduce((s, e) => s + e.buf.byteLength, 0);
  const out = new Uint8Array(headerLen + strLen);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, false); // format
  view.setUint16(2, encoded.length, false);
  view.setUint16(4, headerLen, false);

  let strOff = 0;
  for (let i = 0; i < encoded.length; i++) {
    const recOff = 6 + i * 12;
    view.setUint16(recOff, 3, false); // Windows platform
    view.setUint16(recOff + 2, 1, false); // Unicode BMP
    view.setUint16(recOff + 4, 0x0409, false); // en-US
    view.setUint16(recOff + 6, encoded[i].id, false);
    view.setUint16(recOff + 8, encoded[i].buf.byteLength, false);
    view.setUint16(recOff + 10, strOff, false);
    out.set(encoded[i].buf, headerLen + strOff);
    strOff += encoded[i].buf.byteLength;
  }
  return out;
}

function buildMinimalOs2Table(
  unitsPerEm: number,
  ascent: number,
  descent: number,
  weight: number,
  italic: boolean
): Uint8Array {
  const out = new Uint8Array(96);
  const view = new DataView(out.buffer);
  const safeAsc = Math.max(1, Math.min(32767, ascent || Math.round(unitsPerEm * 0.85)));
  const safeDesc = Math.min(-1, Math.max(-32768, descent < 0 ? descent : -Math.round(unitsPerEm * 0.2)));
  const wClass = Math.min(900, Math.max(100, Math.round(weight / 100) * 100));
  const fsSel = (italic ? 0x01 : 0) | (wClass >= 600 ? 0x20 : 0) | (!italic && wClass < 600 ? 0x40 : 0);

  view.setUint16(0, 3, false); // version 3
  view.setInt16(2, Math.round(unitsPerEm * 0.5), false); // xAvgCharWidth
  view.setUint16(4, wClass, false);
  view.setUint16(6, 5, false); // usWidthClass = Medium
  view.setUint16(8, 0, false); // fsType
  view.setInt16(10, Math.round(unitsPerEm * 0.65), false);
  view.setInt16(12, Math.round(unitsPerEm * 0.6), false);
  view.setInt16(16, Math.round(unitsPerEm * 0.14), false);
  view.setInt16(18, Math.round(unitsPerEm * 0.65), false);
  view.setInt16(20, Math.round(unitsPerEm * 0.6), false);
  view.setInt16(24, Math.round(unitsPerEm * 0.48), false);
  view.setInt16(26, Math.round(unitsPerEm * 0.05), false);
  view.setInt16(28, Math.round(unitsPerEm * 0.26), false);
  // achVendID = 'GOGA'
  out[58] = 0x47;
  out[59] = 0x4f;
  out[60] = 0x47;
  out[61] = 0x41;
  view.setUint16(62, fsSel, false);
  view.setUint16(64, 0x0020, false); // usFirstCharIndex
  view.setUint16(66, 0xffff, false); // usLastCharIndex
  view.setInt16(68, safeAsc, false); // sTypoAscender
  view.setInt16(70, safeDesc, false); // sTypoDescender
  view.setInt16(72, 0, false); // sTypoLineGap
  view.setUint16(74, Math.min(65535, Math.abs(safeAsc)), false); // usWinAscent
  view.setUint16(76, Math.min(65535, Math.abs(safeDesc)), false); // usWinDescent
  view.setUint32(78, 1, false); // ulCodePageRange1 (Latin 1)
  view.setInt16(86, Math.round(unitsPerEm * 0.5), false); // sxHeight
  view.setInt16(88, Math.round(unitsPerEm * 0.7), false); // sCapHeight
  view.setUint16(90, 0, false); // usDefaultChar
  view.setUint16(92, 0x0020, false); // usBreakChar
  view.setUint16(94, 1, false); // usMaxContext
  return out;
}

/**
 * Last-resort OTS sanitizer when browser `FontFace.load()` rejects a rebuilt embedded PDF font
 * (e.g. corrupt TrueType hinting bytecode `fpgm`/`prep`/`cvt `, invalid `OS/2` or `name` table).
 * Keeps ONLY required outline/metric tables and synthesizes valid minimal `OS/2`, `name`, `post`.
 */
export function sanitizeSfntForOts(
  sfntBytes: Uint8Array,
  familyName: string,
  weight: number,
  italic: boolean
): Uint8Array | null {
  try {
    if (sfntBytes.byteLength < 64) return null;
    const view = new DataView(sfntBytes.buffer, sfntBytes.byteOffset, sfntBytes.byteLength);
    const sfntVersion = view.getUint32(0, false);
    const isTrueType = sfntVersion === 0x00010000 || sfntVersion === 0x74727565;
    const isCff = sfntVersion === 0x4f54544f;
    if (!isTrueType && !isCff) return null;

    const numTables = view.getUint16(4, false);
    if (numTables === 0 || 12 + numTables * 16 > sfntBytes.byteLength) return null;

    const coreTags = isTrueType
      ? new Set(['head', 'hhea', 'maxp', 'hmtx', 'cmap', 'loca', 'glyf'])
      : new Set(['head', 'hhea', 'maxp', 'hmtx', 'cmap', 'CFF ']);

    const tables = new Map<string, Uint8Array>();
    for (let i = 0; i < numTables; i++) {
      const off = 12 + i * 16;
      const tag = String.fromCharCode(
        view.getUint8(off),
        view.getUint8(off + 1),
        view.getUint8(off + 2),
        view.getUint8(off + 3)
      );
      if (!coreTags.has(tag)) continue;
      const offset = view.getUint32(off + 8, false);
      const length = view.getUint32(off + 12, false);
      if (offset + length <= sfntBytes.byteLength && length > 0) {
        tables.set(tag, sfntBytes.slice(offset, offset + length));
      }
    }

    const head = tables.get('head');
    const hhea = tables.get('hhea');
    const maxp = tables.get('maxp');
    const hmtx = tables.get('hmtx');
    const cmap = tables.get('cmap');
    if (!head || !hhea || !maxp || !hmtx || !cmap || head.byteLength < 54 || hhea.byteLength < 36) {
      return null;
    }

    // Clamp `head` fields OTS strictly validates
    const headView = new DataView(head.buffer, head.byteOffset, head.byteLength);
    headView.setUint32(12, 0x5f0f3cf5, false); // magicNumber
    const rawUpm = headView.getUint16(18, false);
    const unitsPerEm = rawUpm >= 16 && rawUpm <= 16384 ? rawUpm : 1000;
    headView.setUint16(18, unitsPerEm, false);
    headView.setInt16(48, 2, false); // fontDirectionHint
    headView.setInt16(52, 0, false); // glyphDataFormat

    // Clamp `hhea` fields OTS strictly validates
    const hheaView = new DataView(hhea.buffer, hhea.byteOffset, hhea.byteLength);
    hheaView.setUint32(0, 0x00010000, false);
    const ascent = hheaView.getInt16(4, false);
    const descent = hheaView.getInt16(6, false);
    if (hheaView.getInt16(18, false) === 0 && hheaView.getInt16(20, false) === 0) {
      hheaView.setInt16(18, 1, false); // caretSlopeRise
    }
    hheaView.setInt16(32, 0, false); // metricDataFormat

    // Clean minimal `post` v3.0 (32 bytes)
    const post3 = new Uint8Array(32);
    new DataView(post3.buffer).setUint32(0, 0x00030000, false);
    tables.set('post', post3);

    const sub =
      weight >= 600 && italic
        ? 'Bold Italic'
        : weight >= 600
          ? 'Bold'
          : italic
            ? 'Italic'
            : 'Regular';
    tables.set('name', buildMinimalNameTable(familyName, sub));
    tables.set('OS/2', buildMinimalOs2Table(unitsPerEm, ascent, descent, weight, italic));

    return assembleSfnt(sfntVersion, tables);
  } catch {
    return null;
  }
}

