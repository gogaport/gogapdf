import type { FontFamily } from '../types/editor';
import { buildCssFontStack, getDocumentFont } from './documentFontRegistry';

export type FontKey =
  | 'arial-regular'
  | 'arial-bold'
  | 'arial-italic'
  | 'arial-bold-italic'
  | 'times-regular'
  | 'times-bold'
  | 'times-italic'
  | 'times-bold-italic'
  | 'modern-regular'
  | 'modern-bold'
  | 'modern-italic'
  | 'modern-bold-italic'
  | 'georgia-regular'
  | 'georgia-bold'
  | 'georgia-italic'
  | 'georgia-bold-italic'
  | 'mono-regular'
  | 'mono-bold'
  | 'mono-italic'
  | 'mono-bold-italic';

const FONT_URLS: Record<FontKey, string> = {
  'arial-regular': './fonts/LiberationSans-Regular.ttf',
  'arial-bold': './fonts/LiberationSans-Bold.ttf',
  'arial-italic': './fonts/LiberationSans-Italic.ttf',
  'arial-bold-italic': './fonts/LiberationSans-BoldItalic.ttf',

  'times-regular': './fonts/LiberationSerif-Regular.ttf',
  'times-bold': './fonts/LiberationSerif-Bold.ttf',
  'times-italic': './fonts/LiberationSerif-Italic.ttf',
  'times-bold-italic': './fonts/LiberationSerif-BoldItalic.ttf',

  'modern-regular': './fonts/NotoSans-Regular.ttf',
  'modern-bold': './fonts/NotoSans-Bold.ttf',
  'modern-italic': './fonts/NotoSans-Italic.ttf',
  'modern-bold-italic': './fonts/NotoSans-BoldItalic.ttf',

  'georgia-regular': './fonts/NotoSerif-Regular.ttf',
  'georgia-bold': './fonts/NotoSerif-Bold.ttf',
  'georgia-italic': './fonts/NotoSerif-Italic.ttf',
  'georgia-bold-italic': './fonts/NotoSerif-BoldItalic.ttf',

  'mono-regular': './fonts/LiberationMono-Regular.ttf',
  'mono-bold': './fonts/LiberationMono-Bold.ttf',
  'mono-italic': './fonts/LiberationMono-Italic.ttf',
  'mono-bold-italic': './fonts/LiberationMono-BoldItalic.ttf',
};

const fontCache = new Map<FontKey, ArrayBuffer>();
const baselineCache = new Map<string, number>();
let measureCanvas: HTMLCanvasElement | null = null;

export function clearFontMetricsCache() {
  baselineCache.clear();
}

export function resolveFontKey(
  family: FontFamily,
  bold: boolean,
  italic: boolean
): FontKey {
  const variant =
    bold && italic
      ? 'bold-italic'
      : bold
        ? 'bold'
        : italic
          ? 'italic'
          : 'regular';
  return `${family}-${variant}` as FontKey;
}

export function getCssFontFamily(family: FontFamily): string {
  switch (family) {
    case 'arial':
      return "'GogaArial', 'GogaModern', Arial, Helvetica, sans-serif";
    case 'times':
      return "'GogaTimes', 'GogaGeorgia', 'Times New Roman', Times, serif";
    case 'georgia':
      return "'GogaGeorgia', Georgia, Cambria, serif";
    case 'mono':
      return "'GogaMono', 'GogaModern', 'Courier New', Consolas, monospace";
    default:
      return "'GogaModern', 'Segoe UI', Roboto, sans-serif";
  }
}

/**
 * Resolve the complete CSS `font-family` stack for any block or overlay:
 * Embedded PDF font (1:1 outlines) -> Matched Fontsource companion (exact weight) -> Bundled TTF.
 */
export function getResolvedCssFontFamily(
  family: FontFamily,
  docFontId?: string,
  webFontSlug?: string | null,
  weight = 400,
  italic = false
): string {
  const baseCss = getCssFontFamily(family);
  if (!docFontId && !webFontSlug) return baseCss;
  return buildCssFontStack(docFontId, webFontSlug, family, baseCss, weight, italic);
}

export function getFontAscentRatio(family: FontFamily, docFontId?: string): number {
  if (docFontId) {
    const docFont = getDocumentFont(docFontId);
    if (docFont?.hasEmbeddedData && docFont.ascentRatio > 0.5 && docFont.ascentRatio < 1.35) {
      return docFont.ascentRatio;
    }
  }
  switch (family) {
    case 'arial':
      return 0.905;
    case 'times':
      return 0.891;
    case 'mono':
      return 0.833;
    case 'georgia':
      return 0.92;
    default:
      return 0.91;
  }
}

/**
 * Measure the exact distance (as a ratio of `fontSize`) from the top of a CSS
 * line box (`line-height: lineHeight`) down to the text baseline using the browser's
 * real `fontBoundingBoxAscent` & `fontBoundingBoxDescent` metrics.
 * Guarantees zero vertical jump when clicking PDF text to edit inline.
 */
export function getExactBaselineOffsetRatio(
  cssFontFamily: string,
  weight: number,
  italic: boolean,
  lineHeight: number,
  fallbackAscentRatio: number,
  fallbackDescentRatio = 0.22,
  sampleText?: string
): number {
  // Use the block's first visible alphanumeric glyph when available so subsetted FontFaces with
  // narrow unicodeRange (or leading punctuation/bullets) measure their real font box
  const alphaProbe = sampleText?.match(/[A-Za-zА-Яа-яЁёÀ-ÖØ-öø-ÿ0-9]+/)?.[0]?.slice(0, 4);
  const probe = (alphaProbe || sampleText?.replace(/\s+/g, '').slice(0, 4) || 'Hxg0');
  const cacheKey = `${cssFontFamily}|${weight}|${italic ? 1 : 0}|${lineHeight}|${probe.charCodeAt(0) || 0}`;
  const cached = baselineCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let ratio =
    fallbackAscentRatio + (lineHeight - (fallbackAscentRatio + fallbackDescentRatio)) / 2;

  if (typeof document !== 'undefined') {
    try {
      if (!measureCanvas) {
        measureCanvas = document.createElement('canvas');
      }
      const ctx = measureCanvas.getContext('2d');
      if (ctx) {
        const testSize = 100;
        ctx.font = `${italic ? 'italic' : 'normal'} ${weight} ${testSize}px ${cssFontFamily}`;
        const m = ctx.measureText(probe);
        if (
          typeof m.fontBoundingBoxAscent === 'number' &&
          typeof m.fontBoundingBoxDescent === 'number' &&
          m.fontBoundingBoxAscent > 20 &&
          m.fontBoundingBoxAscent < 150 &&
          m.fontBoundingBoxDescent >= 0 &&
          m.fontBoundingBoxDescent < 90
        ) {
          const asc = m.fontBoundingBoxAscent / testSize;
          const desc = m.fontBoundingBoxDescent / testSize;
          ratio = asc + (lineHeight - (asc + desc)) / 2;
        }
      }
    } catch {
      // keep formula fallback
    }
  }

  baselineCache.set(cacheKey, ratio);
  return ratio;
}

export async function loadFontBytes(key: FontKey): Promise<ArrayBuffer> {
  const cached = fontCache.get(key);
  if (cached) return cached;

  const url = FONT_URLS[key];
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load font ${key} from ${url}`);
  }
  const buffer = await res.arrayBuffer();
  fontCache.set(key, buffer);
  return buffer;
}

/**
 * Ensure a browser CSS font variant is loaded so canvas text measurement
 * and inline textarea rendering use the exact TTF metrics immediately.
 */
export async function ensureBrowserFontLoaded(
  family: FontFamily,
  bold: boolean,
  italic: boolean
): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  const spec = `${italic ? 'italic' : 'normal'} ${bold ? 700 : 400} 16px ${getCssFontFamily(family)}`;
  try {
    await document.fonts.load(spec);
  } catch {
    // non-fatal
  }
}

/**
 * Measure the natural width (in unscaled pt/px) of text in a full CSS font stack & numeric weight.
 */
export function measureTextWidthWithCss(
  text: string,
  cssFontFamily: string,
  fontSize: number,
  weight: number,
  italic: boolean
): number {
  if (typeof document === 'undefined' || !text) return 0;
  if (!measureCanvas) {
    measureCanvas = document.createElement('canvas');
  }
  const ctx = measureCanvas.getContext('2d');
  if (!ctx) return 0;
  ctx.font = `${italic ? 'italic' : 'normal'} ${weight} ${fontSize}px ${cssFontFamily}`;
  return ctx.measureText(text).width;
}

/**
 * Measure the natural width (in unscaled pt/px) of text in one of our 5 bundled fonts.
 */
export function measureTextWidthInFont(
  text: string,
  family: FontFamily,
  fontSize: number,
  bold: boolean,
  italic: boolean
): number {
  return measureTextWidthWithCss(
    text,
    getCssFontFamily(family),
    fontSize,
    bold ? 700 : 400,
    italic
  );
}

/**
 * When a PDF font's family is ambiguous (e.g. obfuscated `CIDFont+F1`),
 * compare rendered string width against our metric-matched candidates
 * and pick the closest family + subtle letter-spacing calibration.
 * When an embedded document font or PDF.js system font is active, measures using
 * that exact CSS font stack so inline editing matches canvas width 1:1.
 */
export function calibrateFontAndSpacing(
  text: string,
  targetWidth: number,
  fontSize: number,
  initialFamily: FontFamily,
  familyConfidence: 'exact' | 'category' | 'unknown',
  bold: boolean,
  italic: boolean,
  docFontId?: string,
  webFontSlug?: string | null,
  fontWeight?: number
): { fontFamily: FontFamily; letterSpacing: number } {
  if (!text || text.trim().length < 2 || targetWidth <= 2) {
    return { fontFamily: initialFamily, letterSpacing: 0 };
  }

  const effectiveWeight = fontWeight ?? (bold ? 700 : 400);
  const docFont = getDocumentFont(docFontId);
  const hasNativeCanvasFont = Boolean(docFont?.hasEmbeddedData || docFont?.canvasCssFont);

  let bestFamily = initialFamily;
  let bestMeasured: number;

  if (hasNativeCanvasFont) {
    const css = getResolvedCssFontFamily(
      initialFamily,
      docFontId,
      webFontSlug,
      effectiveWeight,
      italic
    );
    bestMeasured = measureTextWidthWithCss(text, css, fontSize, effectiveWeight, italic);
  } else {
    bestMeasured = measureTextWidthInFont(text, initialFamily, fontSize, bold, italic);

    // If font family was only inferred by generic category or unknown, compare metric fit
    if (familyConfidence !== 'exact' && initialFamily !== 'mono') {
      const candidates: FontFamily[] =
        initialFamily === 'times' || initialFamily === 'georgia'
          ? ['times', 'georgia']
          : ['arial', 'modern'];

      let bestErr = Math.abs(bestMeasured - targetWidth);
      for (const cand of candidates) {
        const w = measureTextWidthInFont(text, cand, fontSize, bold, italic);
        if (w <= 0) continue;
        const err = Math.abs(w - targetWidth);
        if (err < bestErr) {
          bestErr = err;
          bestFamily = cand;
          bestMeasured = w;
        }
      }
    }
  }

  // Calibrate subtle letter-spacing only if width differs meaningfully (e.g. tracked titles,
  // justified lines, or remeasured fallback fonts).
  // For native embedded fonts, require a wider threshold (>=5% over >=4 chars) so exact embedded
  // glyph advances are never distorted by tiny box rounding.
  let letterSpacing = 0;
  const charGaps = Math.max(1, text.length - 1);
  const minChars = docFont?.hasEmbeddedData ? 4 : 3;
  if (bestMeasured > 0 && text.length >= minChars && (hasNativeCanvasFont || !webFontSlug)) {
    const ratio = targetWidth / bestMeasured;
    const minDiff = docFont?.hasEmbeddedData ? 0.05 : 0.025;
    if (Math.abs(ratio - 1) > minDiff && ratio > 0.72 && ratio < 1.45) {
      const rawSpacing = (targetWidth - bestMeasured) / charGaps;
      const maxNeg = -Math.min(0.6, fontSize * 0.055);
      const maxPos = Math.min(2.6, fontSize * 0.20);
      const clamped = Math.max(maxNeg, Math.min(maxPos, rawSpacing));
      letterSpacing = Math.round(clamped * 20) / 20;
      if (Math.abs(letterSpacing) < 0.06) letterSpacing = 0;
    }
  }

  return { fontFamily: bestFamily, letterSpacing };
}

