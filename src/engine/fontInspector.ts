import * as pdfjsLib from 'pdfjs-dist';
import type { PDFPageProxy } from './pdfLoader';
import type { FontFamily } from '../types/editor';
import type { PdfJsFontLike } from './sfntRebuilder';
import { extractBaseFamilyName } from './webFontLoader';

export interface OpenTypeMeta {
  bold: boolean | null;
  weightClass: number | null;
  italic: boolean | null;
  mono: boolean | null;
  serif: boolean | null;
  names: string[];
}

export interface InspectedFontStyle {
  family: FontFamily;
  familyConfidence: 'exact' | 'category' | 'unknown';
  bold: boolean;
  exactWeight: number;
  boldCertainty: 'explicit' | 'unknown';
  italic: boolean;
  rawName: string;
  baseFamilyName: string;
  displayName: string;
  fontObj: PdfJsFontLike | null;
  isFromCommonObjs: boolean;
  /** Exact CSS font stack PDF.js used on canvas when the font is not embedded (`missingFile`) */
  canvasCssFont: string | null;
}

/**
 * Parse embedded TrueType / OpenType font bytes (from PDF.js fontObj.data)
 * directly in JS to recover true weight, italic, monospace, serif, and font names
 * even when the PDF obfuscated the font name (e.g., "CIDFont+F2", "TT0", "g_d0_f2").
 */
export function parseOpenTypeMeta(data: Uint8Array): OpenTypeMeta {
  const result: OpenTypeMeta = {
    bold: null,
    weightClass: null,
    italic: null,
    mono: null,
    serif: null,
    names: [],
  };

  if (!data || data.byteLength < 12) return result;

  try {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const sfnt = view.getUint32(0, false);
    // Valid sfnt signatures: TrueType (0x00010000 / 'true') or CFF OpenType ('OTTO')
    if (sfnt !== 0x00010000 && sfnt !== 0x74727565 && sfnt !== 0x4f54544f) {
      return result;
    }

    const numTables = view.getUint16(4, false);
    if (numTables === 0 || 12 + numTables * 16 > data.byteLength) {
      return result;
    }

    const tables = new Map<string, { offset: number; length: number }>();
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
      if (offset + length <= data.byteLength) {
        tables.set(tag, { offset, length });
      }
    }

    // 1. `head` table -> macStyle (bit 0 = Bold, bit 1 = Italic)
    // PDF.js preserves head.macStyle even when it normalizes OS/2!
    const head = tables.get('head');
    if (head && head.length >= 46) {
      const macStyle = view.getUint16(head.offset + 44, false);
      if (macStyle & 0x01) result.bold = true;
      if (macStyle & 0x02) result.italic = true;
    }

    // 2. `OS/2` table -> usWeightClass, sFamilyClass, panose, fsSelection
    const os2 = tables.get('OS/2');
    if (os2 && os2.length >= 64) {
      const o = os2.offset;
      // PDF.js's createOS2Table writes a synthetic OS/2 with achVendID = '*21*' (0x2a32312a)
      // and hardcoded usWeightClass = 500; skip weight/family from synthetic OS/2 tables!
      const vendId = view.getUint32(o + 58, false);
      const isPdfJsSyntheticOs2 = vendId === 0x2a32312a;

      const weightClass = view.getUint16(o + 4, false);
      const familyClass = view.getInt16(o + 30, false) >> 8;
      const fsSelection = view.getUint16(o + 62, false);

      if (!isPdfJsSyntheticOs2) {
        if (weightClass >= 100 && weightClass <= 950) {
          result.weightClass = Math.min(900, Math.max(100, Math.round(weightClass / 100) * 100));
        }
        if (weightClass >= 600 || (fsSelection & 0x20) !== 0) {
          result.bold = true;
        }
      }
      if ((fsSelection & 0x01) !== 0 || (fsSelection & 0x200) !== 0) {
        result.italic = true;
      }

      if (!isPdfJsSyntheticOs2) {
        if (familyClass >= 1 && familyClass <= 7) {
          result.serif = true;
        } else if (familyClass === 8) {
          result.serif = false;
        }
      }

      // PANOSE classification (10 bytes at offset 32)
      const pFamily = view.getUint8(o + 32);
      const pSerif = view.getUint8(o + 33);
      const pWeight = view.getUint8(o + 34);
      const pProp = view.getUint8(o + 35);
      if (pProp === 9) result.mono = true;
      if (!isPdfJsSyntheticOs2 && pFamily === 2) {
        if (pSerif >= 2 && pSerif <= 10) result.serif = true;
        else if (pSerif >= 11 && pSerif <= 15) result.serif = false;
        if (pWeight >= 8) result.bold = true; // 8 = Bold, 9 = Black, 10 = ExtraBlack
        if (result.weightClass === null && pWeight >= 2 && pWeight <= 11) {
          // Per PANOSE 1.0 spec, both 5 (Book) and 6 (Medium) represent normal/400 body weight in Arial/Times/Liberation
          const panoseWeights = [0, 0, 100, 200, 300, 400, 400, 600, 700, 800, 900, 900];
          result.weightClass = panoseWeights[pWeight] || null;
        }
      }
    }

    // 3. `post` table -> italicAngle & isFixedPitch
    const post = tables.get('post');
    if (post && post.length >= 16) {
      const italicAngle = view.getInt32(post.offset + 4, false) / 65536;
      const isFixedPitch = view.getUint32(post.offset + 12, false);
      if (Math.abs(italicAngle) > 0.5) result.italic = true;
      if (isFixedPitch !== 0) result.mono = true;
    }

    // 4. `hhea` + `hmtx` -> detect monospace even if post.isFixedPitch was cleared
    const hhea = tables.get('hhea');
    const hmtx = tables.get('hmtx');
    if (result.mono !== true && hhea && hmtx && hhea.length >= 36) {
      const numMetrics = view.getUint16(hhea.offset + 34, false);
      if (numMetrics >= 8 && numMetrics * 4 <= hmtx.length) {
        const widths = new Set<number>();
        let checked = 0;
        for (let i = 1; i < Math.min(numMetrics, 80); i++) {
          const aw = view.getUint16(hmtx.offset + i * 4, false);
          if (aw > 0) {
            widths.add(aw);
            checked++;
          }
        }
        if (checked >= 6 && widths.size === 1) {
          result.mono = true;
        }
      }
    }

    // 5. `name` table -> extract Typographic Family (16), Subfamily (17), Family (1), Subfamily (2), Full (4), PostScript (6)
    const nameTbl = tables.get('name');
    if (nameTbl && nameTbl.length >= 6) {
      const count = view.getUint16(nameTbl.offset + 2, false);
      const strOffset = nameTbl.offset + view.getUint16(nameTbl.offset + 4, false);
      const typoNames: string[] = [];
      for (let i = 0; i < Math.min(count, 60); i++) {
        const rec = nameTbl.offset + 6 + i * 12;
        if (rec + 12 > nameTbl.offset + nameTbl.length) break;
        const platformId = view.getUint16(rec, false);
        const nameId = view.getUint16(rec + 6, false);
        const len = view.getUint16(rec + 8, false);
        const off = view.getUint16(rec + 10, false);

        if (![1, 2, 4, 6, 16, 17].includes(nameId) || len === 0 || len > 160) continue;
        const start = strOffset + off;
        if (start + len > data.byteLength) continue;

        let decoded = '';
        if (platformId === 3 || platformId === 0) {
          // UTF-16BE
          for (let j = 0; j + 1 < len; j += 2) {
            const code = view.getUint16(start + j, false);
            if (code >= 32) decoded += String.fromCharCode(code);
          }
        } else if (platformId === 1) {
          for (let j = 0; j < len; j++) {
            const code = view.getUint8(start + j);
            if (code >= 32 && code < 127) decoded += String.fromCharCode(code);
          }
        }
        const trimmed = decoded.trim();
        if (!trimmed) continue;
        if (nameId === 16) {
          if (!typoNames.includes(trimmed)) typoNames.push(trimmed);
        } else if (!result.names.includes(trimmed)) {
          result.names.push(trimmed);
        }
      }
      if (typoNames.length > 0) {
        result.names = [...typoNames, ...result.names.filter((n) => !typoNames.includes(n))];
      }
    }
  } catch {
    // Gracefully ignore malformed font binaries
  }

  return result;
}

interface PdfJsFontObj extends PdfJsFontLike {
  bold?: boolean;
  black?: boolean;
  italic?: boolean;
  fallbackName?: string;
  cssFontInfo?: {
    fontFamily?: string;
    fontWeight?: string;
    italicAngle?: string;
  } | null;
  systemFontInfo?: {
    baseFontName?: string;
    css?: string;
    style?: { weight?: string; style?: string };
  } | null;
}

function getPdfJsFontObj(
  page: PDFPageProxy,
  fontName: string
): { fontObj: PdfJsFontObj | null; isFromCommonObjs: boolean } {
  const candidates: Array<{
    store?: { has?: (k: string) => boolean; get?: (k: string) => unknown };
    isCommon: boolean;
  }> = [
    {
      store: (
        page as unknown as {
          commonObjs?: { has?: (k: string) => boolean; get?: (k: string) => unknown };
        }
      ).commonObjs,
      isCommon: true,
    },
    {
      store: (
        page as unknown as {
          objs?: { has?: (k: string) => boolean; get?: (k: string) => unknown };
        }
      ).objs,
      isCommon: false,
    },
  ];

  for (const { store, isCommon } of candidates) {
    if (!store || typeof store.get !== 'function') continue;
    try {
      if (typeof store.has !== 'function' || store.has(fontName)) {
        const obj = store.get(fontName) as PdfJsFontObj | undefined;
        if (obj) return { fontObj: obj, isFromCommonObjs: isCommon };
      }
    } catch {
      // continue
    }
  }
  return { fontObj: null, isFromCommonObjs: false };
}

function classifyFamilyFromName(
  text: string,
  fallbackName: string,
  ot: OpenTypeMeta | null
): { family: FontFamily; confidence: 'exact' | 'category' | 'unknown' } {
  const s = text.toLowerCase();
  const fb = fallbackName.toLowerCase();

  // 1. Explicit Monospace
  if (
    ot?.mono === true ||
    /mono|courier|consolas|menlo|monaco|inconsolata|fira\s?code|jetbrains|fixed|cmtt|typewriter|lucida\s?console/.test(
      s
    ) ||
    fb.includes('monospace')
  ) {
    return { family: 'mono', confidence: 'exact' };
  }

  // 2. Explicit Times New Roman / Liberation Serif
  if (
    /times|liberation[\s_-]?serif|tinos|nimbus[\s_-]?roman|free[\s_-]?serif|cmr\d|cmbx|cmti|roman\s?ps/.test(
      s
    )
  ) {
    return { family: 'times', confidence: 'exact' };
  }

  // 3. Explicit Georgia / Cambria / Modern Book Serif
  if (
    /georgia|cambria|garamond|palatino|minion|baskerville|book\s?antiqua|pt[\s_-]?serif|noto[\s_-]?serif|dejavu[\s_-]?serif|caladea|merriweather|lora|playfair/.test(
      s
    )
  ) {
    return { family: 'georgia', confidence: 'exact' };
  }

  // 4. Explicit Arial / Helvetica / Liberation Sans
  if (
    /arial|helvetica|liberation[\s_-]?sans|arimo|nimbus[\s_-]?sans|free[\s_-]?sans|swiss/.test(
      s
    )
  ) {
    return { family: 'arial', confidence: 'exact' };
  }

  // 5. Explicit Modern Sans (Calibri, Inter, Roboto, Noto, PT Sans, Open Sans, Segoe, Verdana)
  if (
    /calibri|carlito|noto[\s_-]?sans|pt[\s_-]?sans|open[\s_-]?sans|roboto|inter|segoe|tahoma|verdana|montserrat|lato|ubuntu|dejavu[\s_-]?sans|golos|manrope|sf\s?pro|fira[\s_-]?sans|source[\s_-]?sans/.test(
      s
    )
  ) {
    return { family: 'modern', confidence: 'exact' };
  }

  // 6. Category-level Serif vs Sans (from OpenType metadata or PDF.js fallbackName)
  const mentionsSerif =
    (/\bserif\b/.test(s) && !/sans[\s_-]?serif/.test(s)) ||
    (fb.includes('serif') && !fb.includes('sans-serif'));

  if (ot?.serif === true || mentionsSerif) {
    return { family: 'times', confidence: 'category' };
  }
  if (ot?.serif === false || fb.includes('sans-serif') || /sans/.test(s)) {
    return { family: 'arial', confidence: 'category' };
  }

  return { family: 'arial', confidence: 'unknown' };
}

function detectWeightFromName(combinedNames: string): number | null {
  // Strip random 4+ digit subsetter IDs (e.g. "Inter-SemiBold-7720-3800") so trailing digits
  // like "3800" or "1900" never falsely match CSS numeric weights 800/900!
  const cleaned = combinedNames.replace(/(?:[-_]\d{4,6})+(?=\b|\s|$)/g, '');
  // Split CamelCase boundaries so "InterMedium" / "RobotoLight" / "MontserratThinBold" match cleanly
  const normalized = cleaned
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

  // Match the LAST weight token in the string so variable-font legacy prefixes like
  // "Montserrat Thin Bold" or "Montserrat Thin Regular" resolve to Bold(700) / Regular(400), not Thin(100)!
  const tokenRe =
    /(extra[\s_-]?light|ultra[\s_-]?light|extra[\s_-]?bold|ultra[\s_-]?bold|semi[\s_-]?bold|demi[\s_-]?bold|\bthin\b|hairline|\blight\b|\bblack\b|\bheavy\b|\bdemi\b|\bmedium\b|boldmt|bold|cmbx|\bregular\b|\bnormal\b|\bbook\b|\broman\b|(?:^|[\s_-])w?[1-9]00(?:\b|_)|[-_,](?:lt|sb|md|bd|bi|rg|r|b)(?:\d|$|[\s_-]))/gi;

  let lastMatch: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(normalized)) !== null) {
    lastMatch = m[1];
  }
  if (!lastMatch) return null;

  const tok = lastMatch.trim().toLowerCase();
  if (/extra[\s_-]?light|ultra[\s_-]?light|w?200/.test(tok)) return 200;
  if (/thin|hairline|w?100/.test(tok)) return 100;
  if (/light|^[-_,]lt|w?300/.test(tok)) return 300;
  if (/extra[\s_-]?bold|ultra[\s_-]?bold|w?800/.test(tok)) return 800;
  if (/black|heavy|w?900/.test(tok)) return 900;
  if (/semi[\s_-]?bold|demi[\s_-]?bold|demi|^[-_,]sb|w?600/.test(tok)) return 600;
  if (/medium|^[-_,]md|w?500/.test(tok)) return 500;
  if (/bold|cmbx|^[-_,](?:bd|bi|b)|w?700/.test(tok)) return 700;
  if (/regular|normal|book|roman|^[-_,](?:rg|r)|w?400/.test(tok)) return 400;
  return null;
}

export function formatWeightLabel(weight: number, italic: boolean): string {
  const wLabel =
    weight <= 150
      ? 'Thin'
      : weight <= 250
        ? 'ExtraLight'
        : weight <= 350
          ? 'Light'
          : weight <= 450
            ? ''
            : weight <= 550
              ? 'Medium'
              : weight <= 650
                ? 'SemiBold'
                : weight <= 750
                  ? 'Bold'
                  : weight <= 850
                    ? 'ExtraBold'
                    : 'Black';
  const parts = [wLabel, italic ? 'Italic' : ''].filter(Boolean);
  return parts.join(' ');
}

function isObfuscatedName(name: string): boolean {
  return /^(?:cidfont|tt\d+|f\d+|g_d\d+_f\d+|font\d+|c\d+_\d+|t\d+|subset|unknown|unnamed|invalid[\s_-]?pdf[\s_-]?js[\s_-]?font)/i.test(
    name.trim()
  );
}

/**
 * Inspect all available metadata for a PDF font reference on a rendered page.
 */
export function inspectPdfJsFont(
  page: PDFPageProxy,
  fontName: string,
  styleFontFamily?: string
): InspectedFontStyle {
  const { fontObj, isFromCommonObjs } = getPdfJsFontObj(page, fontName);
  const ot = fontObj?.data ? parseOpenTypeMeta(fontObj.data) : null;

  const nameParts: string[] = [fontName];
  if (fontObj?.name) nameParts.push(fontObj.name);
  if (fontObj?.cssFontInfo?.fontFamily) nameParts.push(fontObj.cssFontInfo.fontFamily);
  if (fontObj?.systemFontInfo?.baseFontName) {
    nameParts.push(fontObj.systemFontInfo.baseFontName);
  }
  if (ot?.names.length) nameParts.push(...ot.names);

  const combinedNames = nameParts.join(' ');
  const fallback = `${fontObj?.fallbackName || ''} ${styleFontFamily || ''}`;

  // Exact numeric weight (100..900) preserving Light(300), Medium(500), SemiBold(600), Bold(700), etc.
  const cssWeightNum = parseInt(
    fontObj?.cssFontInfo?.fontWeight || fontObj?.systemFontInfo?.style?.weight || '',
    10
  );
  const primaryNameWeight = detectWeightFromName(fontObj?.name || '');
  const nameWeight = primaryNameWeight ?? detectWeightFromName(combinedNames);

  let exactWeight = 400;
  let weightExplicit = false;

  if (ot?.weightClass !== null && ot?.weightClass !== undefined) {
    // Non-synthetic OpenType OS/2 usWeightClass is authoritative over variable-font legacy name tables
    // (e.g. Fontsource Montserrat-Regular/Bold have nameId=1 "Montserrat Thin" but OS/2 weightClass 400/700!)
    if (ot.weightClass === 400 && (ot.bold === true || fontObj?.bold === true || (primaryNameWeight !== null && primaryNameWeight >= 600))) {
      exactWeight = primaryNameWeight && primaryNameWeight >= 600 ? primaryNameWeight : 700;
    } else {
      exactWeight = ot.weightClass;
    }
    weightExplicit = true;
  } else if (nameWeight !== null) {
    exactWeight = nameWeight;
    weightExplicit = true;
  } else if (!isNaN(cssWeightNum) && cssWeightNum >= 100 && cssWeightNum <= 950) {
    exactWeight = Math.min(900, Math.max(100, Math.round(cssWeightNum / 100) * 100));
    weightExplicit = exactWeight !== 400;
  } else if (fontObj?.black === true) {
    exactWeight = 900;
    weightExplicit = true;
  } else if (fontObj?.bold === true || ot?.bold === true) {
    exactWeight = 700;
    weightExplicit = true;
  } else if (
    fontObj?.missingFile &&
    fontObj.bold === false &&
    (!fontObj.systemFontInfo?.style?.weight ||
      fontObj.systemFontInfo.style.weight === 'normal')
  ) {
    exactWeight = 400;
    weightExplicit = true;
  }

  // Chrome/Skia converts variable Google Fonts (e.g. Montserrat/Inter 400/500/600/700) into Type3
  // subsets ALL named after the minimum axis master (`*-Thin`, `*-ExtraLight`, `*-Regular`);
  // reset to 400 + unknown so Layer 4 visual stroke-thickness analysis recovers the true weight!
  if (fontObj?.isType3Font && exactWeight <= 400) {
    exactWeight = 400;
    weightExplicit = false;
  }

  const isBoldExplicit = exactWeight >= 600;

  // Italic detection from explicit signals
  const italicAngle = parseFloat(fontObj?.cssFontInfo?.italicAngle || '0');
  const nameSaysItalic =
    /italic|oblique|slant|kursiv|cmti|cmmi|[-_,]i(?:\d|$|[\s_-])|[-_,]it(?:\d|$|[\s_-])|[-_,]bi(?:\d|$|[\s_-])/i.test(
      combinedNames
    );

  const italic =
    fontObj?.italic === true ||
    ot?.italic === true ||
    Math.abs(italicAngle) > 0.5 ||
    nameSaysItalic;

  const { family, confidence } = classifyFamilyFromName(combinedNames, fallback, ot);

  // Pick cleanest human-readable base family name
  const nameCandidates = [
    fontObj?.name,
    ot?.names?.[0],
    fontObj?.cssFontInfo?.fontFamily,
    fontObj?.systemFontInfo?.baseFontName,
  ].filter((v): v is string => Boolean(v && v.trim().length > 0));

  let baseFamilyName = '';
  for (const cand of nameCandidates) {
    if (isObfuscatedName(cand)) continue;
    const cleaned = extractBaseFamilyName(cand);
    if (cleaned.length >= 2 && !isObfuscatedName(cleaned)) {
      baseFamilyName = cleaned;
      break;
    }
  }

  const weightTag = formatWeightLabel(exactWeight, italic);
  const displayName = baseFamilyName
    ? weightTag
      ? `${baseFamilyName} ${weightTag}`
      : baseFamilyName
    : '';

  // Exact CSS font stack PDF.js used to draw this font on canvas when no embedded binary exists
  // (mirrors pdf.mjs CanvasGraphics.setFont: `fontObj.systemFontInfo?.css || `"${loadedName}", ${fallbackName}``)
  let canvasCssFont: string | null = null;
  if (fontObj && (fontObj.missingFile || fontObj.isInvalidPDFjsFont)) {
    if (fontObj.systemFontInfo?.css) {
      canvasCssFont = fontObj.systemFontInfo.css;
    } else if (fontObj.loadedName) {
      canvasCssFont = `"${fontObj.loadedName}", ${fontObj.fallbackName || 'sans-serif'}`;
    } else if (fontObj.fallbackName) {
      canvasCssFont = fontObj.fallbackName;
    }
  }

  return {
    family,
    familyConfidence: confidence,
    bold: isBoldExplicit,
    exactWeight,
    boldCertainty: weightExplicit ? 'explicit' : 'unknown',
    italic,
    rawName: combinedNames,
    baseFamilyName,
    displayName,
    fontObj,
    isFromCommonObjs,
    canvasCssFont,
  };
}

/**
 * Scan PDF operator list to detect fonts that are drawn with synthetic Fill+Stroke
 * text rendering mode (Tr = 2), a very common "fake bold" technique in Word/1C/Chrome PDFs.
 */
export async function detectStrokeBoldFonts(
  page: PDFPageProxy
): Promise<Set<string>> {
  const strokeBoldFonts = new Set<string>();
  try {
    const opList = await page.getOperatorList();
    const { fnArray, argsArray } = opList;
    const OPS = pdfjsLib.OPS;

    let currentFont = '';
    let textRenderingMode = 0;

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      const args = argsArray[i];
      if (fn === OPS.setFont && Array.isArray(args) && typeof args[0] === 'string') {
        currentFont = args[0];
      } else if (fn === OPS.setTextRenderingMode && Array.isArray(args)) {
        textRenderingMode = Number(args[0]) || 0;
      } else if (
        (fn === OPS.showText ||
          fn === OPS.showSpacedText ||
          fn === OPS.nextLineShowText ||
          fn === OPS.nextLineSetSpacingShowText) &&
        currentFont &&
        textRenderingMode === 2
      ) {
        // Tr = 2 means Fill then Stroke (synthetic bold)
        strokeBoldFonts.add(currentFont);
      }
    }
  } catch {
    // Non-fatal
  }
  return strokeBoldFonts;
}
