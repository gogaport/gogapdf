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
  detectUnderline,
  estimateVisualWeight,
  isVisuallyBold,
  measureVisualBoldness,
  refineBlockInkBounds,
  sampleBoxColors,
  type VisualBoldMetrics,
} from './backgroundPatch';
import {
  getRotatedBoxAabb,
  getRotationVectors,
  normalizeTextAngle,
} from './textGeometry';

interface RawRun {
  str: string;
  charWeight: number;
  pdfFontName: string;
  baseFamilyName: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ascent: number;
  baselineX: number;
  baselineY: number;
  rotation: number;
  along: number;
  perp: number;
  fontSize: number;
  fontFamily: FontFamily;
  familyConfidence: 'exact' | 'category' | 'unknown';
  fontWeight: number;
  bold: boolean;
  boldCertainty: 'explicit' | 'unknown';
  italic: boolean;
  underline: boolean;
  underlineReliable: boolean;
  underlineOffset: number;
  underlineThickness: number;
  textColor: string;
  bgColor: string;
  isTexturedBg: boolean;
  visualBold: VisualBoldMetrics;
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
 *  2) PDF.js FontFaceObject metadata, exact canvas systemFontInfo & Fontsource companion resolution
 *  3) Operator-list stroke bold (Tr=2) + double-strike fake bold deduplication + shear italic
 *  4) Rendered canvas visual stem-thickness, ink-bound snapping & underline analysis
 *
 * Supports horizontal, vertical (±90°), upside-down (180°), and arbitrarily rotated runs.
 * Keeps different PDF fonts, underline states, and bold/regular runs cleanly separated.
 */
export async function extractTextBlocksFromPage(
  page: PDFPageProxy,
  pageIndex: number,
  sampleCanvas: HTMLCanvasElement,
  sampleScale: number
): Promise<{ blocks: TextBlock[]; isLikelyScan: boolean }> {
  const viewport = page.getViewport({ scale: 1 });
  const vpScale = Math.hypot(viewport.transform[0], viewport.transform[1]) || 1;
  const pageDiag = Math.hypot(viewport.width, viewport.height);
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

    const trimmedLen = str.trim().length;
    totalNonSpaceChars += trimmedLen;

    const prevSample = sampleTextByFont.get(item.fontName) ?? '';
    if (prevSample.length < 160) {
      sampleTextByFont.set(item.fontName, prevSample + str);
    }

    // Transform item matrix into unscaled viewport coordinates (top-left origin)
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const scaleX = Math.hypot(tx[0], tx[1]);
    const scaleY = Math.hypot(tx[2], tx[3]);
    const fontSize = Math.max(5, scaleY || scaleX || 12);

    // Exact screen-space rotation angle along baseline (0° right, -90° up, 90° down, 180° left)
    const rotation =
      scaleX > 1e-3 ? normalizeTextAngle(Math.atan2(tx[1], tx[0])) : 0;
    const { ux, uy, dx, dy } = getRotationVectors(rotation);

    // Detect synthetic oblique shear in text matrix (works for horizontal and rotated runs)
    const shearCos =
      scaleX > 1 && scaleY > 1
        ? Math.abs((tx[0] * tx[2] + tx[1] * tx[3]) / (scaleX * scaleY))
        : 0;
    const isShearedItalic = shearCos > 0.09 && shearCos < 0.6;

    const style = styles[item.fontName];
    const ascent =
      style?.ascent && style.ascent > 0 && style.ascent < 1.5 ? style.ascent : 0.86;
    const descent =
      style?.descent && style.descent < 0 && style.descent > -0.6
        ? Math.abs(style.descent)
        : 0.22;

    const baselineX = tx[4];
    const baselineY = tx[5];
    const hasFontMetrics =
      Boolean(style?.ascent && style.ascent > 0 && style.ascent < 1.5);
    const height = hasFontMetrics
      ? fontSize * (ascent + descent)
      : Math.max(fontSize * (ascent + descent), (item.height || 0) * vpScale || fontSize * 1.12);

    // Local top-left anchor (so CSS rotate(rotation) around 0 0 aligns baseline to (baselineX, baselineY))
    const x = baselineX - fontSize * ascent * dx;
    const y = baselineY - fontSize * ascent * dy;

    let width = item.width > 0 ? item.width * vpScale : str.length * fontSize * 0.52;
    width = Math.max(3, Math.min(width, pageDiag));

    const along = baselineX * ux + baselineY * uy;
    const perp = baselineX * dx + baselineY * dy;

    // Check for double-strike fake bold (identical string overprinted within ~1.25pt)
    const duplicate = runs.find(
      (r) =>
        r.str === str &&
        Math.abs(r.rotation - rotation) <= 2 &&
        Math.abs(r.baselineX - baselineX) <= 1.25 &&
        Math.abs(r.baselineY - baselineY) <= 1.25 &&
        Math.abs(r.fontSize - fontSize) <= 0.6
    );
    if (duplicate) {
      duplicate.bold = true;
      duplicate.fontWeight = Math.max(duplicate.fontWeight, 700);
      duplicate.boldCertainty = 'explicit';
      duplicate.width = Math.max(duplicate.width, along + width - duplicate.along);
      continue;
    }

    const meta = getFontMeta(item.fontName);
    const aabb = getRotatedBoxAabb(x, y, width, height, rotation);
    const colors = sampleBoxColors(
      sampleCanvas,
      sampleScale,
      aabb.x,
      aabb.y,
      aabb.width,
      aabb.height
    );
    const visualBold =
      rotation === 0
        ? measureVisualBoldness(
            sampleCanvas,
            sampleScale,
            aabb.x,
            aabb.y,
            aabb.width,
            aabb.height,
            fontSize,
            colors.bgColor,
            colors.textColor
          )
        : { stemRatio: 0, inkDensity: 0, samples: 0 };

    const underlineReliable = width >= Math.max(6, fontSize * 0.6);
    const ul = underlineReliable
      ? detectUnderline(
          sampleCanvas,
          sampleScale,
          baselineX,
          baselineY,
          width,
          fontSize,
          rotation,
          colors.bgColor,
          colors.textColor,
          ux,
          uy,
          dx,
          dy
        )
      : { underlined: false, offset: 0, thickness: 0 };

    runs.push({
      str,
      charWeight: Math.max(1, trimmedLen),
      pdfFontName: item.fontName,
      baseFamilyName: meta.baseFamilyName.toLowerCase(),
      x,
      y,
      width,
      height,
      ascent,
      baselineX,
      baselineY,
      rotation,
      along,
      perp,
      fontSize,
      fontFamily: meta.family,
      familyConfidence: meta.familyConfidence,
      fontWeight: meta.exactWeight,
      bold: meta.bold,
      boldCertainty: meta.boldCertainty,
      italic: meta.italic || isShearedItalic,
      underline: ul.underlined,
      underlineReliable,
      underlineOffset: ul.offset,
      underlineThickness: ul.thickness,
      textColor: colors.textColor,
      bgColor: colors.bgColor,
      isTexturedBg: colors.isTexturedBg,
      visualBold,
    });
  }

  // --- Layer 4: Aggregate visual stem thickness per pdfFontName across the page ---
  const perFontVisual = new Map<
    string,
    { stems: Array<{ value: number; weight: number }>; dens: Array<{ value: number; weight: number }>; totalSamples: number }
  >();

  for (const r of runs) {
    if (r.rotation !== 0 || r.visualBold.samples < 5) continue;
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

  // Bucket runs by rotation angle (quantized to 2°), then cluster into visual lines
  // strictly by `perp` first and sort each line strictly by `along` (100% transitive).
  const buckets = new Map<number, RawRun[]>();
  for (const run of runs) {
    const key = Math.round(run.rotation / 2) * 2;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(run);
  }

  const grouped: RawRun[] = [];
  for (const bucketRuns of buckets.values()) {
    // Pass 1: Sort strictly by perpendicular coordinate (`perp`)
    bucketRuns.sort((a, b) => a.perp - b.perp || a.along - b.along);

    // Cluster into visual lines
    const visualLines: Array<{ perpSum: number; weightSum: number; maxFs: number; items: RawRun[] }> = [];
    for (const run of bucketRuns) {
      const lastLine = visualLines[visualLines.length - 1];
      if (lastLine) {
        const linePerp = lastLine.perpSum / lastLine.weightSum;
        const tol = Math.min(lastLine.maxFs, run.fontSize) * 0.32;
        if (Math.abs(run.perp - linePerp) <= tol) {
          lastLine.items.push(run);
          lastLine.perpSum += run.perp * run.charWeight;
          lastLine.weightSum += run.charWeight;
          if (run.fontSize > lastLine.maxFs) lastLine.maxFs = run.fontSize;
          continue;
        }
      }
      visualLines.push({
        perpSum: run.perp * run.charWeight,
        weightSum: run.charWeight,
        maxFs: run.fontSize,
        items: [run],
      });
    }

    // Pass 2: Sort each visual line strictly by reading-axis position (`along`) and merge runs
    for (const line of visualLines) {
      line.items.sort((a, b) => a.along - b.along);
      const lineGrouped: RawRun[] = [];

      for (const run of line.items) {
        const prev = lineGrouped[lineGrouped.length - 1];
        if (!prev || Math.abs(prev.rotation - run.rotation) > 2) {
          lineGrouped.push({ ...run });
          continue;
        }

        const maxFs = Math.max(prev.fontSize, run.fontSize);
        const sameLine = Math.abs(prev.perp - run.perp) <= maxFs * 0.26;
        const sameSize = Math.abs(prev.fontSize - run.fontSize) <= maxFs * 0.06;
        const sameUnderline =
          !prev.underlineReliable ||
          !run.underlineReliable ||
          prev.underline === run.underline;
        const sameStyle =
          prev.fontFamily === run.fontFamily &&
          prev.bold === run.bold &&
          prev.fontWeight === run.fontWeight &&
          prev.italic === run.italic &&
          sameUnderline;
        const sameBroadStyle =
          prev.fontFamily === run.fontFamily &&
          prev.bold === run.bold &&
          prev.italic === run.italic &&
          sameUnderline &&
          Math.abs(prev.fontWeight - run.fontWeight) <= 100;

        const prevEnd = prev.along + prev.width;
        const gap = run.along - prevEnd;

        const sameTypefaceFamily =
          Boolean(prev.baseFamilyName) && prev.baseFamilyName === run.baseFamilyName;
        const isIntraWordFallback =
          sameBroadStyle && gap >= -maxFs * 0.22 && gap <= maxFs * 0.12;
        const isShortFallbackGlyph =
          sameStyle &&
          run.str.trim().length <= 2 &&
          gap >= -maxFs * 0.22 &&
          gap <= maxFs * 0.35;
        const samePdfFont =
          prev.pdfFontName === run.pdfFontName ||
          isIntraWordFallback ||
          isShortFallbackGlyph ||
          (sameStyle && sameTypefaceFamily && gap >= -maxFs * 0.22 && gap <= maxFs * 0.48);

        // Allow slightly wider gaps for justified paragraphs while keeping table columns separate
        const reasonableGap = gap >= -maxFs * 0.32 && gap <= maxFs * 1.05;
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
          const spaceCount = !needsSpace
            ? 0
            : gap > maxFs * 0.55
              ? Math.min(4, Math.max(2, Math.round(gap / (maxFs * 0.28))))
              : 1;
          const { ux, uy, dx, dy } = getRotationVectors(prev.rotation);
          const totalW = prev.charWeight + run.charWeight;
          prev.str = prev.str + (spaceCount > 0 ? ' '.repeat(spaceCount) : '') + run.str;
          const newEnd = Math.max(prevEnd, run.along + run.width);
          prev.width = newEnd - prev.along;
          prev.height = Math.max(prev.height, run.height);
          prev.ascent = Math.max(prev.ascent, run.ascent);
          prev.fontSize =
            (prev.fontSize * prev.charWeight + run.fontSize * run.charWeight) / totalW;
          prev.perp =
            (prev.perp * prev.charWeight + run.perp * run.charWeight) / totalW;
          prev.charWeight = totalW;
          prev.baselineX = prev.along * ux + prev.perp * dx;
          prev.baselineY = prev.along * uy + prev.perp * dy;
          prev.x = prev.baselineX - prev.fontSize * prev.ascent * dx;
          prev.y = prev.baselineY - prev.fontSize * prev.ascent * dy;
          if (run.underlineReliable && !prev.underlineReliable) {
            prev.underline = run.underline;
            prev.underlineReliable = true;
            prev.underlineOffset = run.underlineOffset;
            prev.underlineThickness = run.underlineThickness;
          }
        } else {
          lineGrouped.push({ ...run });
        }
      }
      grouped.push(...lineGrouped);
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

  // Precompute neighbor column bounds on the same visual line for horizontal ink-bound snapping
  const neighborLimits = new Map<number, { leftLimit: number; rightLimit: number }>();
  for (let i = 0; i < grouped.length; i++) {
    const g = grouped[i];
    if (g.rotation !== 0) continue;
    let leftLimit = 0;
    let rightLimit = viewport.width - 1;
    for (let j = 0; j < grouped.length; j++) {
      if (i === j) continue;
      const other = grouped[j];
      if (other.rotation !== 0) continue;
      const tolY = Math.max(g.fontSize, other.fontSize) * 0.65;
      if (Math.abs(other.baselineY - g.baselineY) > tolY) continue;
      if (other.x + other.width <= g.x + 2) {
        leftLimit = Math.max(leftLimit, other.x + other.width + 1.5);
      } else if (other.x >= g.x + 2) {
        rightLimit = Math.min(rightLimit, other.x - 1.5);
      }
    }
    neighborLimits.set(i, { leftLimit, rightLimit });
  }

  // Convert grouped runs to finalized TextBlocks with ink-verified bounds + exact font calibration
  const blocks: TextBlock[] = grouped.map((g, idx) => {
    const aabb = getRotatedBoxAabb(g.x, g.y, g.width, g.height, g.rotation);
    const colors = sampleBoxColors(
      sampleCanvas,
      sampleScale,
      aabb.x,
      aabb.y,
      aabb.width,
      aabb.height
    );

    const { ux, uy, dx, dy } = getRotationVectors(g.rotation);
    const ul = detectUnderline(
      sampleCanvas,
      sampleScale,
      g.baselineX,
      g.baselineY,
      g.width,
      g.fontSize,
      g.rotation,
      colors.bgColor,
      colors.textColor,
      ux,
      uy,
      dx,
      dy
    );

    const rawHeight = ul.underlined
      ? Math.max(g.height, g.fontSize * g.ascent + ul.offset + ul.thickness / 2 + 0.25)
      : g.height;

    // Snap horizontal block bounds to real rendered canvas ink (fixes truncated boxes & trailing ghosting)
    let boxX = g.x;
    let boxY = g.y;
    let boxWidth = g.width;
    let boxHeight = rawHeight;
    if (g.rotation === 0) {
      const limits = neighborLimits.get(idx) ?? { leftLimit: 0, rightLimit: viewport.width - 1 };
      const refined = refineBlockInkBounds(
        sampleCanvas,
        sampleScale,
        g.x,
        g.y,
        g.width,
        rawHeight,
        g.baselineY,
        g.fontSize,
        colors.bgColor,
        colors.textColor,
        limits.leftLimit,
        limits.rightLimit,
        ul.underlined
      );
      boxX = refined.x;
      boxY = refined.y;
      boxWidth = refined.width;
      boxHeight = refined.height;
    }

    // Keep 0.1pt precision so small fonts (e.g. 8.2pt -> 8.5pt) never visibly jump in size
    const preciseFs = Math.round(g.fontSize * 10) / 10;
    const trimmedText = g.str.replace(/\s+$/, '');
    const docFont = docFontByPdfName.get(g.pdfFontName);
    const activeDocFontId =
      docFont && (docFont.hasEmbeddedData || docFont.canvasCssFont || docFont.webFontSlug)
        ? docFont.id
        : undefined;
    const activeWebSlug = docFont?.webFontSlug ?? null;

    // Calibrate against the ink-verified visual width so edited text matches canvas extent 1:1
    const calibrationWidth =
      g.rotation === 0
        ? Math.max(3, boxX + boxWidth - g.baselineX - 0.6)
        : boxWidth;

    const calibrated = calibrateFontAndSpacing(
      trimmedText,
      calibrationWidth,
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
      id: `pdf-p${pageIndex}-${idx}-${Math.round(boxX)}-${Math.round(boxY)}`,
      pageIndex,
      source: 'pdf',
      origX: boxX,
      origY: boxY,
      origWidth: boxWidth,
      origHeight: boxHeight,
      origBaselineX: g.baselineX,
      origBaselineY: g.baselineY,
      rotation: g.rotation,
      origText: trimmedText,
      origFontSize: preciseFs,
      origFontFamily: calibrated.fontFamily,
      origDocFontId: activeDocFontId,
      origFontWeight: g.fontWeight,
      origWebFontSlug: activeWebSlug,
      origBold: g.bold,
      origItalic: g.italic,
      origUnderline: ul.underlined,
      underlineOffset: ul.underlined ? ul.offset : undefined,
      underlineThickness: ul.underlined ? ul.thickness : undefined,
      origColor: colors.textColor,
      origBgColor: colors.bgColor,
      origLetterSpacing: calibrated.letterSpacing,
      isTexturedBg: colors.isTexturedBg,
      text: trimmedText,
      x: boxX,
      y: boxY,
      width: boxWidth,
      height: boxHeight,
      fontSize: preciseFs,
      fontFamily: calibrated.fontFamily,
      docFontId: activeDocFontId,
      fontWeight: g.fontWeight,
      webFontSlug: activeWebSlug,
      bold: g.bold,
      italic: g.italic,
      underline: ul.underlined,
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

