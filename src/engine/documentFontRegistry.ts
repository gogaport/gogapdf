import type { DocumentFontInfo, FontFamily } from '../types/editor';
import { formatWeightLabel, type InspectedFontStyle } from './fontInspector';
import { rebuildEmbeddedSfnt, sanitizeSfntForOts } from './sfntRebuilder';
import {
  ensureWebFontLoaded,
  getCategoryFallbackWebSlug,
  getWebFontCssFamily,
  resolveEffectiveWebSlug,
  resolveWebFontSlug,
} from './webFontLoader';

export interface DocumentFontEntry extends DocumentFontInfo {
  sfntBytes: Uint8Array | null;
  charset: Set<number>;
  unicodeRange: string;
  ascentRatio: number;
  descentRatio: number;
  fontFace: FontFace | null;
  /** Exact CSS font stack PDF.js rendered on canvas when the font is not embedded */
  canvasCssFont: string | null;
}

const entriesById = new Map<string, DocumentFontEntry>();
let nextCssIndex = 1;
let unnamedCounter = 1;

function makeDocFontId(pageIndex: number, pdfFontName: string, isCommon: boolean): string {
  const safe = pdfFontName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return isCommon ? `docfont-${safe}` : `docfont-p${pageIndex}-${safe}`;
}

/**
 * Extract, repair, and register an embedded PDF font into the document font registry
 * and browser `document.fonts` (FontFaceSet), plus kick off loading its exact full-charset
 * Fontsource companion for any newly typed characters missing from the PDF subset.
 */
export async function registerDocumentFont(
  pageIndex: number,
  pdfFontName: string,
  inspected: InspectedFontStyle,
  sampleText = ''
): Promise<DocumentFontEntry> {
  const id = makeDocFontId(pageIndex, pdfFontName, inspected.isFromCommonObjs);
  const existing = entriesById.get(id);
  if (existing) {
    if (existing.webFontSlug && sampleText) {
      // Non-blocking check in case new script (e.g. Cyrillic) appeared on another page
      void ensureWebFontLoaded(
        existing.webFontSlug,
        existing.weight,
        existing.italic,
        sampleText,
        existing.fallbackFamily
      );
    }
    return existing;
  }

  const rebuilt = inspected.fontObj ? rebuildEmbeddedSfnt(inspected.fontObj) : null;
  const cssFamily = `GogaDocFont_${nextCssIndex++}`;

  let fontFace: FontFace | null = null;
  let hasEmbeddedData = false;
  let finalSfntBytes: Uint8Array | null = rebuilt?.sfntBytes ?? null;

  if (
    rebuilt &&
    typeof document !== 'undefined' &&
    typeof FontFace !== 'undefined'
  ) {
    const descriptors: FontFaceDescriptors = {
      weight: '100 900',
      style: inspected.italic ? 'italic' : 'normal',
    };
    // Restrict the browser shaper strictly to validated outlines so missing/stripped chars
    // NEVER touch this subset face and fall straight through to the full-charset companion!
    if (rebuilt.unicodeRange) {
      descriptors.unicodeRange = rebuilt.unicodeRange;
    }

    try {
      const face = new FontFace(cssFamily, rebuilt.sfntBytes.slice(), descriptors);
      await face.load();
      document.fonts.add(face);
      fontFace = face;
      hasEmbeddedData = true;
    } catch {
      // Retry once with aggressive OTS sanitization (strips corrupt hinting/OS2/name/post tables)
      const sanitized = sanitizeSfntForOts(
        rebuilt.sfntBytes,
        inspected.baseFamilyName || cssFamily,
        inspected.exactWeight,
        inspected.italic
      );
      if (sanitized) {
        try {
          const retryFace = new FontFace(cssFamily, sanitized.slice(), descriptors);
          await retryFace.load();
          document.fonts.add(retryFace);
          fontFace = retryFace;
          finalSfntBytes = sanitized;
          hasEmbeddedData = true;
        } catch {
          fontFace = null;
          hasEmbeddedData = false;
        }
      }
    }
  } else if (rebuilt) {
    // Non-browser environment (e.g. Node tests)
    hasEmbeddedData = true;
  }

  let webFontSlug = resolveWebFontSlug(inspected.baseFamilyName);
  // If font name was obfuscated but weight is non-standard (300/500/600/800),
  // pick a clean weight-rich companion slug so missing glyphs match exact stroke weight
  if (!webFontSlug && ![400, 700].includes(inspected.exactWeight)) {
    webFontSlug = getCategoryFallbackWebSlug(inspected.family, inspected.exactWeight);
  }

  let displayName = inspected.displayName;
  if (!displayName) {
    const wTag = formatWeightLabel(inspected.exactWeight, inspected.italic);
    const num = unnamedCounter++;
    displayName = wTag ? `PDF Font ${num} (${wTag})` : `PDF Font ${num}`;
  }

  const entry: DocumentFontEntry = {
    id,
    pdfFontName,
    displayName,
    baseFamilyName: inspected.baseFamilyName,
    cssFamily,
    weight: inspected.exactWeight,
    italic: inspected.italic,
    fallbackFamily: inspected.family,
    webFontSlug,
    hasEmbeddedData,
    // TrueType embeds with `subset: true`; CFF `OTTO` embeds with `subset: false` (already PDF-subsetted)
    // so BOTH TrueType and CFF embedded PDF fonts preserve 100% exact glyph outlines on export!
    canEmbedInPdf: Boolean(rebuilt && finalSfntBytes),
    isTrueType: Boolean(rebuilt?.isTrueType),
    glyphCount: rebuilt?.glyphCount ?? 0,
    sfntBytes: finalSfntBytes,
    charset: rebuilt?.charset ?? new Set<number>(),
    unicodeRange: rebuilt?.unicodeRange ?? '',
    ascentRatio: rebuilt?.ascentRatio ?? 0.89,
    descentRatio: rebuilt?.descentRatio ?? 0.22,
    fontFace,
    canvasCssFont: hasEmbeddedData ? null : inspected.canvasCssFont,
  };

  entriesById.set(id, entry);

  // Kick off companion full-charset web font download in background (non-blocking for instant render!)
  // If the primary slug gets HTTP 404 (proprietary font), ensureWebFontLoaded automatically
  // loads the weight-rich category companion and notifies subscribers to re-render.
  if (entry.webFontSlug) {
    void ensureWebFontLoaded(
      entry.webFontSlug,
      entry.weight,
      entry.italic,
      sampleText,
      entry.fallbackFamily
    );
  }

  return entry;
}

/**
 * Update a document font's weight/label if visual stroke-thickness analysis refined it
 * (e.g. an obfuscated font name or Chrome Type3 variable font detected as Medium/SemiBold/Bold).
 */
export function refineDocumentFontStyle(
  id: string,
  weight: number,
  fallbackFamily: FontFamily
) {
  const entry = entriesById.get(id);
  if (!entry) return;
  entry.fallbackFamily = fallbackFamily;
  if (weight !== entry.weight) {
    entry.weight = weight;
    if (entry.baseFamilyName) {
      const wTag = formatWeightLabel(weight, entry.italic);
      entry.displayName = wTag ? `${entry.baseFamilyName} ${wTag}` : entry.baseFamilyName;
    }
    if (!entry.webFontSlug && ![400, 700].includes(weight)) {
      entry.webFontSlug = getCategoryFallbackWebSlug(fallbackFamily, weight);
    }
    if (entry.webFontSlug) {
      void ensureWebFontLoaded(
        entry.webFontSlug,
        weight,
        entry.italic,
        '',
        fallbackFamily
      );
    }
  }
}

export function getDocumentFont(id: string | undefined): DocumentFontEntry | undefined {
  if (!id) return undefined;
  return entriesById.get(id);
}

/**
 * Return other embedded subsets in the same PDF that share the exact same family, weight & italic
 * (common in multi-page PDFs where each page embeds a separate subset of the same typeface).
 */
export function getSiblingDocumentFonts(entry: DocumentFontEntry): DocumentFontEntry[] {
  if (!entry.baseFamilyName) return [];
  const normBase = entry.baseFamilyName.toLowerCase();
  const siblings: DocumentFontEntry[] = [];
  for (const other of entriesById.values()) {
    if (other.id === entry.id || !other.hasEmbeddedData) continue;
    if (
      other.baseFamilyName.toLowerCase() === normBase &&
      other.weight === entry.weight &&
      other.italic === entry.italic
    ) {
      siblings.push(other);
    }
  }
  return siblings;
}

/**
 * Find a matching variant in the same PDF family when the user toggles Bold or Italic.
 * Prefers embedded fonts over non-embedded system-substituted document fonts.
 */
export function findDocumentFontVariant(
  baseFamilyName: string,
  targetBold: boolean,
  targetItalic: boolean
): DocumentFontEntry | undefined {
  if (!baseFamilyName) return undefined;
  const normBase = baseFamilyName.toLowerCase();
  let best: DocumentFontEntry | undefined;
  let bestScore = Infinity;
  const targetWeight = targetBold ? 700 : 400;

  for (const cand of entriesById.values()) {
    if (!cand.hasEmbeddedData && !cand.canvasCssFont) continue;
    if (cand.baseFamilyName.toLowerCase() !== normBase) continue;
    if (cand.italic !== targetItalic) continue;
    const isCandBold = cand.weight >= 600;
    if (isCandBold !== targetBold) continue;

    const score = Math.abs(cand.weight - targetWeight) + (cand.hasEmbeddedData ? 0 : 1000);
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

/**
 * List unique UI-ready document font choices for the font selector dropdown.
 * Deduplicates multi-page subsets of the identical family + weight + italic
 * by keeping the subset with the largest glyph coverage.
 */
export function listDocumentFontsForUi(): DocumentFontInfo[] {
  const bestByKey = new Map<string, DocumentFontEntry>();

  for (const entry of entriesById.values()) {
    // Only surface fonts that have embedded outlines, a PDF.js canvas font, or a matched web font
    if (!entry.hasEmbeddedData && !entry.canvasCssFont && !entry.webFontSlug) continue;
    const dedupKey = entry.baseFamilyName
      ? `${entry.baseFamilyName.toLowerCase()}|${entry.weight}|${entry.italic ? 1 : 0}`
      : entry.id;
    const prev = bestByKey.get(dedupKey);
    if (!prev || entry.glyphCount > prev.glyphCount) {
      bestByKey.set(dedupKey, entry);
    }
  }

  return Array.from(bestByKey.values()).map((e) => ({
    id: e.id,
    pdfFontName: e.pdfFontName,
    displayName: e.displayName,
    baseFamilyName: e.baseFamilyName,
    cssFamily: e.cssFamily,
    weight: e.weight,
    italic: e.italic,
    fallbackFamily: e.fallbackFamily,
    webFontSlug: e.webFontSlug,
    hasEmbeddedData: e.hasEmbeddedData,
    canEmbedInPdf: e.canEmbedInPdf,
    isTrueType: e.isTrueType,
    glyphCount: e.glyphCount,
  }));
}

const GENERIC_CSS_FAMILIES = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
]);

/**
 * Strip generic CSS keywords (`sans-serif`, `serif`, `monospace`) from a PDF.js `canvasCssFont`
 * so inserting it before a matched Fontsource companion never short-circuits the fallback chain.
 */
function stripGenericCssNames(cssStack: string): string {
  const cleaned = cssStack
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !GENERIC_CSS_FAMILIES.has(p.replace(/^['"]|['"]$/g, '').toLowerCase()));
  return cleaned.join(', ');
}

/**
 * Build the complete CSS `font-family` fallback stack for an editable text block:
 *   1) Exact embedded PDF font (plus multi-page sibling subsets, strictly unicodeRange-gated)
 *      OR exact named PDF.js system font stack (stripped of generic tails) when not embedded
 *   2) Exact matched Fontsource companion web font at exact numeric weight (auto-fallback on 404)
 *   3) Bundled local TTF family fallback
 */
export function buildCssFontStack(
  docFontId: string | undefined,
  webFontSlug: string | null | undefined,
  fallbackFamily: FontFamily,
  fallbackCss: string,
  weight: number,
  italic: boolean
): string {
  const parts: string[] = [];

  const docFont = getDocumentFont(docFontId);
  if (docFont?.hasEmbeddedData) {
    parts.push(`'${docFont.cssFamily}'`);
    for (const sib of getSiblingDocumentFonts(docFont)) {
      parts.push(`'${sib.cssFamily}'`);
    }
  } else if (docFont?.canvasCssFont) {
    // Non-embedded PDF font: reuse named system fonts PDF.js rendered on canvas,
    // stripping generic tails so our matched Fontsource companion & bundled TTF stay reachable.
    const namedOnly = stripGenericCssNames(docFont.canvasCssFont);
    if (namedOnly) {
      parts.push(namedOnly);
    }
  }

  const effectiveSlug = resolveEffectiveWebSlug(
    webFontSlug ?? docFont?.webFontSlug,
    fallbackFamily,
    weight
  );
  if (effectiveSlug) {
    parts.push(`'${getWebFontCssFamily(effectiveSlug, weight, italic)}'`);
  }

  parts.push(fallbackCss);
  return parts.join(', ');
}

export function clearDocumentFonts() {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    for (const entry of entriesById.values()) {
      if (entry.fontFace) {
        try {
          document.fonts.delete(entry.fontFace);
        } catch {
          // ignore
        }
      }
    }
  }
  entriesById.clear();
  unnamedCounter = 1;
}
