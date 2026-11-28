import * as pdfjsLib from 'pdfjs-dist';
import type { PDFPageProxy } from './pdfLoader';
import type { FontFamily, TextBlock } from '../types/editor';
import {
  calibrateFontAndSpacing,
  ensureBrowserFontLoaded,
} from './fontManager';
import {
  detectStrokeBoldFonts,
  inspectPdfJsFont,
  type InspectedFontStyle,
} from './fontInspector';
import {
  refineDocumentFontStyle,
  registerDocumentFont,
  type DocumentFontEntry,
} from './documentFontRegistry';
import {
  estimateVisualWeight,
  isVisuallyBold,
  measureVisualBoldness,
  sampleBoxColors,
  type VisualBoldMetrics,
} from './backgroundPatch';

interface RawRun {
  str: string;
  pdfFontName: string;
  baseFamilyName: string;
  x: number;
  y: number;
  width: number;
  height: number;
  baselineY: number;
  fontSize: number;
  fontFamily: FontFamily;
  familyConfidence: 'exact' | 'category' | 'unknown';
  fontWeight: number;
  bold: boolean;
  boldCertainty: 'explicit' | 'unknown';
  italic: boolean;
  textColor: string;
  bgColor: string;
  isTexturedBg: boolean;
  visualBold: VisualBoldMetrics;
  isRotated: boolean;
}

interface PdfJsTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  hasEOL?: boolean;
}

interface PdfJsTextStyle {
  fontFamily?: string;
  ascent?: number;
  descent?: number;
}

function hexColorDistance(hexA: string, hexB: string): number {
  const parse = (h: string) => {
    const n = parseInt(h.replace('#', '').slice(0, 6), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [r1, g1, b1] = parse(hexA);
  const [r2, g2, b2] = parse(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

function weightedAvg(items: Array<{ value: number; weight: number }>): number {
  let sum = 0;
  let wSum = 0;
  for (const it of items) {
    sum += it.value * it.weight;
    wSum += it.weight;
  }
  return wSum > 0 ? sum / wSum : 0;
}

/**
 * Extract digital text items from a PDF page with native embedded font reconstruction
 * plus 4-layer style/weight detection:
 *  1) Rebuilt embedded OpenType/TrueType binary (exact glyphs, exact weights 100-900, clean Unicode cmap)
 *  2) PDF.js FontFaceObject metadata & Fontsource companion resolution
 *  3) Operator-list stroke bold (Tr=2) + double-strike fake bold deduplication + shear italic
 *  4) Rendered canvas visual stem-thickness & active-ink density analysis
 *
 * Keeps different PDF fonts and bold/regular runs cleanly separated so editing one phrase
 * never turns adjacent bold text into regular or alters untouched portions of a line.
 */
export async function extractTextBlocksFromPage(
  page: PDFPageProxy,
  pageIndex: number,
  sampleCanvas: HTMLCanvasElement,
  sampleScale: number
): Promise<{ blocks: TextBlock[]; isLikelyScan: boolean }> {
  const viewport = page.getViewport({ scale: 1 });
  const [textContent, strokeBoldFonts] = await Promise.all([
    page.getTextContent({ includeMarkedContent: false }),
    detectStrokeBoldFonts(page),
  ]);
  const styles = (textContent.styles ?? {}) as Record<string, PdfJsTextStyle>;

  // Cache font inspection per unique pdfFontName on this page
  const fontMetaMap = new Map<string, InspectedFontStyle>();
  const sampleTextByFont = new Map<string, string>();
  const getFontMeta = (pdfFontName: string): InspectedFontStyle => {
    let cached = fontMetaMap.get(pdfFontName);
    if (!cached) {
      cached = inspectPdfJsFont(page, pdfFontName, styles[pdfFontName]?.fontFamily);
      fontMetaMap.set(pdfFontName, cached);
    }
    return cached;
  };

  const runs: RawRun[] = [];
  let totalNonSpaceChars = 0;

  for (const raw of textContent.items) {
    if (!('str' in raw)) continue;
    const item = raw as PdfJsTextItem;
    const str = item.str.replace(/\u0000/g, '');
    if (!str || str.trim().length === 0) continue;

    totalNonSpaceChars += str.trim().length;

    const prevSample = sampleTextByFont.get(item.fontName) ?? '';
    if (prevSample.length < 160) {
      sampleTextByFont.set(item.fontName, prevSample + str);
    }

    // Transform item matrix into unscaled viewport coordinates (top-left origin)
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontSize = Math.max(
      5,
      Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 12
    );

    // Detect vertical/rotated text (e.g., 90° margin stamp)
    const isRotated = Math.abs(tx[1]) > fontSize * 0.18;

    // Detect synthetic italic (oblique shear in text matrix: non-zero tx[2] relative to tx[3])
    const shearRatio = !isRotated && Math.abs(tx[3]) > 1 ? Math.abs(tx[2] / tx[3]) : 0;
    const isShearedItalic = shearRatio > 0.09 && shearRatio < 0.7;

    const style = styles[item.fontName];
    const ascent =
      style?.ascent && style.ascent > 0 && style.ascent < 1.5 ? style.ascent : 0.86;
    const descent =
      style?.descent && style.descent < 0 && style.descent > -0.6
        ? Math.abs(style.descent)
        : 0.22;

    const baselineY = tx[5];
    const x = tx[4];
    const height = Math.max(fontSize * (ascent + descent), item.height || fontSize * 1.12);
    const y = baselineY - fontSize * ascent;

    let width = item.width > 0 ? item.width : str.length * fontSize * 0.52;
    width = Math.max(3, Math.min(width, viewport.width));

    // Check for double-strike fake bold (identical string overprinted within ~1.2pt)
    const duplicate = runs.find(
      (r) =>
        r.str === str &&
        Math.abs(r.x - x) <= 1.25 &&
        Math.abs(r.baselineY - baselineY) <= 1.25 &&
        Math.abs(r.fontSize - fontSize) <= 0.6
    );
    if (duplicate) {
      duplicate.bold = true;
      duplicate.fontWeight = Math.max(duplicate.fontWeight, 700);
      duplicate.boldCertainty = 'explicit';
      duplicate.width = Math.max(duplicate.width, x + width - duplicate.x);
      continue;
    }

    const meta = getFontMeta(item.fontName);
    const colors = sampleBoxColors(sampleCanvas, sampleScale, x, y, width, height);
    const visualBold = measureVisualBoldness(
      sampleCanvas,
      sampleScale,
      x,
      y,
      width,
      height,
      fontSize,
      colors.bgColor,
      colors.textColor
    );

    runs.push({
      str,
      pdfFontName: item.fontName,
      baseFamilyName: meta.baseFamilyName.toLowerCase(),
      x,
      y,
      width,
      height,
      baselineY,
      fontSize,
      fontFamily: meta.family,
      familyConfidence: meta.familyConfidence,
      fontWeight: meta.exactWeight,
      bold: meta.bold,
      boldCertainty: meta.boldCertainty,
      italic: meta.italic || isShearedItalic,
      textColor: colors.textColor,
      bgColor: colors.bgColor,
      isTexturedBg: colors.isTexturedBg,
      visualBold,
      isRotated,
    });
  }

  // --- Layer 4: Aggregate visual stem thickness per pdfFontName across the page ---
  const perFontVisual = new Map<
    string,
    { stems: Array<{ value: number; weight: number }>; dens: Array<{ value: number; weight: number }>; totalSamples: number }
  >();

  for (const r of runs) {
    if (r.isRotated || r.visualBold.samples < 5) continue;
    let agg = perFontVisual.get(r.pdfFontName);
    if (!agg) {
      agg = { stems: [], dens: [], totalSamples: 0 };
      perFontVisual.set(r.pdfFontName, agg);
    }
    agg.stems.push({ value: r.visualBold.stemRatio, weight: r.visualBold.samples });
    agg.dens.push({ value: r.visualBold.inkDensity, weight: r.visualBold.samples });
    agg.totalSamples += r.visualBold.samples;
  }

  // Estimate page baseline regular stem thickness (lowest 25th percentile of fonts on page)
  const fontStemRatios: number[] = [];
  const fontAggMetrics = new Map<string, VisualBoldMetrics>();
  for (const [fName, agg] of perFontVisual.entries()) {
    const m: VisualBoldMetrics = {
      stemRatio: weightedAvg(agg.stems),
      inkDensity: weightedAvg(agg.dens),
      samples: agg.totalSamples,
    };
    fontAggMetrics.set(fName, m);
    if (m.samples >= 10 && m.stemRatio > 0.05) {
      fontStemRatios.push(m.stemRatio);
    }
  }
  fontStemRatios.sort((a, b) => a - b);
  const bodyStemCandidates = fontStemRatios.filter((r) => r >= 0.068);
  const stemPool = bodyStemCandidates.length >= 2 ? bodyStemCandidates : fontStemRatios;
  const pageBaselineStem =
    stemPool.length >= 2
      ? stemPool[Math.floor((stemPool.length - 1) * 0.2)]
      : undefined;

  // Apply visual & Tr=2 bold resolution to runs
  const visuallyUpgradedWeightByFont = new Map<string, number>();
  for (const r of runs) {
    if (r.bold) continue;

    const fontAgg = fontAggMetrics.get(r.pdfFontName);
    const usesStrokeBold = strokeBoldFonts.has(r.pdfFontName);

    if (usesStrokeBold) {
      if (
        isVisuallyBold(r.visualBold, pageBaselineStem) ||
        (r.visualBold.samples < 6 && fontAgg && isVisuallyBold(fontAgg, pageBaselineStem))
      ) {
        r.bold = true;
        r.fontWeight = Math.max(r.fontWeight, 700);
      }
    } else if (r.boldCertainty === 'unknown') {
      // Obfuscated font name (e.g. CIDFont+F2 / TT1) or Chrome Type3 variable font:
      // use page-wide font visual weight (can recover 500 Medium / 600 SemiBold / 700 Bold!)
      const estW = fontAgg
        ? estimateVisualWeight(fontAgg, pageBaselineStem)
        : estimateVisualWeight(r.visualBold, pageBaselineStem);
      if (estW > r.fontWeight) {
        r.fontWeight = estW;
        r.bold = estW >= 600;
        if (fontAgg) {
          const prevW = visuallyUpgradedWeightByFont.get(r.pdfFontName) ?? 400;
          if (estW > prevW) {
            visuallyUpgradedWeightByFont.set(r.pdfFontName, estW);
          }
        }
      }
    } else if (
      // Safety net: even if font name looked regular, catch isolated per-run synthetic bold
      r.fontWeight <= 400 &&
      pageBaselineStem &&
      r.visualBold.samples >= 12 &&
      r.visualBold.stemRatio >= pageBaselineStem * 1.48 &&
      r.visualBold.inkDensity >= 0.42
    ) {
      r.bold = true;
      r.fontWeight = 700;
    }
  }

  // Register every unique PDF font on this page (rebuilds embedded SFNT -> FontFace + triggers web companion)
  const docFontByPdfName = new Map<string, DocumentFontEntry>();
  await Promise.all(
    Array.from(fontMetaMap.entries()).map(async ([pdfFontName, meta]) => {
      const entry = await registerDocumentFont(
        pageIndex,
        pdfFontName,
        meta,
        sampleTextByFont.get(pdfFontName) ?? ''
      );
      const upgradedW = visuallyUpgradedWeightByFont.get(pdfFontName);
      if (upgradedW && upgradedW > entry.weight) {
        refineDocumentFontStyle(entry.id, upgradedW, entry.fallbackFamily);
      }
      docFontByPdfName.set(pdfFontName, entry);
    })
  );

  // Sort runs top-to-bottom, then left-to-right within same baseline tolerance
  runs.sort((a, b) => {
    const dy = a.baselineY - b.baselineY;
    if (Math.abs(dy) > Math.min(a.fontSize, b.fontSize) * 0.35) {
      return dy;
    }
    return a.x - b.x;
  });

  // Group adjacent runs ONLY when they share the exact same style and PDF font
  const grouped: RawRun[] = [];
  for (const run of runs) {
    const prev = grouped[grouped.length - 1];
    if (!prev || prev.isRotated || run.isRotated) {
      grouped.push({ ...run });
      continue;
    }

    const maxFs = Math.max(prev.fontSize, run.fontSize);
    const sameLine = Math.abs(prev.baselineY - run.baselineY) <= maxFs * 0.25;
    const sameSize = Math.abs(prev.fontSize - run.fontSize) <= maxFs * 0.06;
    const sameStyle =
      prev.fontFamily === run.fontFamily &&
      prev.bold === run.bold &&
      prev.fontWeight === run.fontWeight &&
      prev.italic === run.italic;
    const sameBroadStyle =
      prev.fontFamily === run.fontFamily &&
      prev.bold === run.bold &&
      prev.italic === run.italic &&
      Math.abs(prev.fontWeight - run.fontWeight) <= 100;

    const prevRight = prev.x + prev.width;
    const gap = run.x - prevRight;

    // Never merge across different PDF font objects unless:
    //  a) literally touching characters inside the same word (gap <= 0.08 * fs, e.g. fallback glyph), OR
    //  b) both subsets belong to the exact same typeface family + style separated by a normal word space
    const sameTypefaceFamily =
      Boolean(prev.baseFamilyName) && prev.baseFamilyName === run.baseFamilyName;
    const isIntraWordFallback =
      sameBroadStyle && gap >= -maxFs * 0.2 && gap <= maxFs * 0.08;
    const samePdfFont =
      prev.pdfFontName === run.pdfFontName ||
      isIntraWordFallback ||
      (sameStyle && sameTypefaceFamily && gap >= -maxFs * 0.2 && gap <= maxFs * 0.45);

    // Keep distant table columns / form fields cleanly separate
    const reasonableGap = gap >= -maxFs * 0.3 && gap <= maxFs * 0.88;
    const sameColor =
      gap <= maxFs * 0.2 || hexColorDistance(prev.textColor, run.textColor) < 42;

    if (
      sameLine &&
      sameSize &&
      (sameStyle || isIntraWordFallback) &&
      samePdfFont &&
      reasonableGap &&
      sameColor
    ) {
      const needsSpace =
        gap > maxFs * 0.16 &&
        !prev.str.endsWith(' ') &&
        !run.str.startsWith(' ');
      prev.str = prev.str + (needsSpace ? ' ' : '') + run.str;
      const newRight = Math.max(prevRight, run.x + run.width);
      prev.width = newRight - prev.x;
      prev.y = Math.min(prev.y, run.y);
      const bottom = Math.max(prev.y + prev.height, run.y + run.height);
      prev.height = bottom - prev.y;
      prev.baselineY = (prev.baselineY + run.baselineY) / 2;
      prev.fontSize = (prev.fontSize + run.fontSize) / 2;
    } else {
      grouped.push({ ...run });
    }
  }

  // Ensure needed browser bundled TTF variants are loaded as fallback before width calibration
  const variantsToLoad = new Set<string>();
  const loadPromises: Promise<void>[] = [];
  for (const g of grouped) {
    const familiesToPreload: FontFamily[] =
      g.familyConfidence === 'exact' || g.fontFamily === 'mono'
        ? [g.fontFamily]
        : g.fontFamily === 'times' || g.fontFamily === 'georgia'
          ? ['times', 'georgia']
          : ['arial', 'modern'];

    for (const fam of familiesToPreload) {
      const key = `${fam}-${g.bold ? 1 : 0}-${g.italic ? 1 : 0}`;
      if (!variantsToLoad.has(key)) {
        variantsToLoad.add(key);
        loadPromises.push(ensureBrowserFontLoaded(fam, g.bold, g.italic));
      }
    }
  }
  await Promise.all(loadPromises);

  // Convert grouped runs to finalized TextBlocks with exact embedded font + 0.1pt size precision
  const blocks: TextBlock[] = grouped.map((g, idx) => {
    const colors = sampleBoxColors(
      sampleCanvas,
      sampleScale,
      g.x,
      g.y,
      g.width,
      g.height
    );

    // Keep 0.1pt precision so small fonts (e.g. 8.2pt -> 8.5pt) never visibly jump in size
    const preciseFs = Math.round(g.fontSize * 10) / 10;
    const trimmedText = g.str.replace(/\s+$/, '');
    const docFont = docFontByPdfName.get(g.pdfFontName);
    const activeDocFontId =
      docFont && (docFont.hasEmbeddedData || docFont.webFontSlug)
        ? docFont.id
        : undefined;
    const activeWebSlug = docFont?.webFontSlug ?? null;

    const calibrated = calibrateFontAndSpacing(
      trimmedText,
      g.width,
      preciseFs,
      g.fontFamily,
      g.familyConfidence,
      g.bold,
      g.italic,
      activeDocFontId,
      activeWebSlug,
      g.fontWeight
    );

    return {
      id: `pdf-p${pageIndex}-${idx}-${Math.round(g.x)}-${Math.round(g.y)}`,
      pageIndex,
      source: 'pdf',
      origX: g.x,
      origY: g.y,
      origWidth: g.width,
      origHeight: g.height,
      origBaselineY: g.baselineY,
      origText: trimmedText,
      origFontSize: preciseFs,
      origFontFamily: calibrated.fontFamily,
      origDocFontId: activeDocFontId,
      origFontWeight: g.fontWeight,
      origWebFontSlug: activeWebSlug,
      origBold: g.bold,
      origItalic: g.italic,
      origColor: colors.textColor,
      origBgColor: colors.bgColor,
      origLetterSpacing: calibrated.letterSpacing,
      isTexturedBg: colors.isTexturedBg,
      text: trimmedText,
      x: g.x,
      y: g.y,
      width: g.width,
      height: g.height,
      fontSize: preciseFs,
      fontFamily: calibrated.fontFamily,
      docFontId: activeDocFontId,
      fontWeight: g.fontWeight,
      webFontSlug: activeWebSlug,
      bold: g.bold,
      italic: g.italic,
      color: colors.textColor,
      letterSpacing: calibrated.letterSpacing,
      coverMode: colors.isTexturedBg ? 'inpaint' : 'auto-solid',
      coverColor: colors.bgColor,
      isModified: false,
      isDeleted: false,
    };
  });

  const isLikelyScan = totalNonSpaceChars < 12;

  return { blocks, isLikelyScan };
}

