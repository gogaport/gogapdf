import * as pdfjsLib from 'pdfjs-dist';
import type { PDFPageProxy } from './pdfLoader';
import type { CoverRect, FontFamily, TextBlock } from '../types/editor';
import {
  calibrateFontAndSpacing,
  ensureBrowserFontLoaded,
  getResolvedCssFontFamily,
  measureTextWidthWithCss,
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
  findCleanVerticalSeparator,
  hasHorizontalDividerBetween,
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
  horizScale: number;
  fontFamily: FontFamily;
  familyConfidence: 'exact' | 'category' | 'unknown';
  fontWeight: number;
  bold: boolean;
  isSyntheticBold: boolean;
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
    const rawHorizScale = scaleY > 0.5 && scaleX > 0.5 ? scaleX / scaleY : 1;
    const horizScale =
      Math.abs(rawHorizScale - 1) > 0.025 && rawHorizScale > 0.45 && rawHorizScale < 2.2
        ? Math.round(rawHorizScale * 1000) / 1000
        : 1;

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
      if (!duplicate.bold) {
        duplicate.isSyntheticBold = true;
      }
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
      horizScale,
      fontFamily: meta.family,
      familyConfidence: meta.familyConfidence,
      fontWeight: meta.exactWeight,
      bold: meta.bold,
      isSyntheticBold: false,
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
        r.isSyntheticBold = true;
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
        const sameHorizScale = Math.abs(prev.horizScale - run.horizScale) <= 0.04;
        const sameStyle =
          prev.fontFamily === run.fontFamily &&
          prev.bold === run.bold &&
          prev.isSyntheticBold === run.isSyntheticBold &&
          prev.fontWeight === run.fontWeight &&
          prev.italic === run.italic &&
          sameHorizScale &&
          sameUnderline;
        const sameBroadStyle =
          prev.fontFamily === run.fontFamily &&
          prev.bold === run.bold &&
          prev.isSyntheticBold === run.isSyntheticBold &&
          prev.italic === run.italic &&
          sameHorizScale &&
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

  // Precompute BOTH horizontal (column) AND vertical (adjacent line) neighbor bounds
  // so no block cover EVER clips a single pixel of an adjacent line or column!
  const neighborLimits = new Map<
    number,
    { leftLimit: number; rightLimit: number; topLimit: number; bottomLimit: number }
  >();
  for (let i = 0; i < grouped.length; i++) {
    const g = grouped[i];
    if (g.rotation !== 0) continue;
    let leftLimit = 0;
    let rightLimit = viewport.width - 1;
    let topLimit = 0;
    let bottomLimit = viewport.height - 1;

    let closestAbove: RawRun | null = null;
    let closestAboveGap = Infinity;
    let closestBelow: RawRun | null = null;
    let closestBelowGap = Infinity;

    for (let j = 0; j < grouped.length; j++) {
      if (i === j) continue;
      const other = grouped[j];
      if (other.rotation !== 0) continue;

      const tolY = Math.max(g.fontSize, other.fontSize) * 0.65;
      if (Math.abs(other.baselineY - g.baselineY) <= tolY) {
        // Horizontal neighbor on the same visual line
        if (other.x + other.width <= g.x + 2) {
          leftLimit = Math.max(leftLimit, other.x + other.width + 0.8);
        } else if (other.x >= g.x + 2) {
          rightLimit = Math.min(rightLimit, other.x - 0.8);
        }
        continue;
      }

      // Check horizontal overlap for vertical neighbors
      const ovLeft = Math.max(g.x - 2, other.x - 2);
      const ovRight = Math.min(g.x + g.width + 2, other.x + other.width + 2);
      if (ovRight <= ovLeft) continue;

      if (other.baselineY < g.baselineY) {
        const dy = g.baselineY - other.baselineY;
        if (dy < closestAboveGap && dy <= Math.max(g.fontSize, other.fontSize) * 2.8) {
          closestAboveGap = dy;
          closestAbove = other;
        }
      } else {
        const dy = other.baselineY - g.baselineY;
        if (dy < closestBelowGap && dy <= Math.max(g.fontSize, other.fontSize) * 2.8) {
          closestBelowGap = dy;
          closestBelow = other;
        }
      }
    }

    if (closestAbove) {
      const x0 = Math.max(g.x, closestAbove.x);
      const x1 = Math.min(g.x + g.width, closestAbove.x + closestAbove.width);
      topLimit = findCleanVerticalSeparator(
        sampleCanvas,
        sampleScale,
        x0,
        Math.max(x0 + 4, x1),
        closestAbove.baselineY,
        closestAbove.fontSize,
        g.baselineY,
        g.fontSize,
        g.bgColor,
        g.textColor
      );
    }
    if (closestBelow) {
      const x0 = Math.max(g.x, closestBelow.x);
      const x1 = Math.min(g.x + g.width, closestBelow.x + closestBelow.width);
      bottomLimit = findCleanVerticalSeparator(
        sampleCanvas,
        sampleScale,
        x0,
        Math.max(x0 + 4, x1),
        g.baselineY,
        g.fontSize,
        closestBelow.baselineY,
        closestBelow.fontSize,
        g.bgColor,
        g.textColor
      );
    }

    neighborLimits.set(i, { leftLimit, rightLimit, topLimit, bottomLimit });
  }

  // Convert grouped runs to finalized line TextBlocks with ink-verified bounds + exact font calibration
  const lineBlocks: TextBlock[] = grouped.map((g, idx) => {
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

    // Snap horizontal block bounds to real rendered canvas ink while strictly respecting vertical/horizontal neighbors
    let boxX = g.x;
    let boxY = g.y;
    let boxWidth = g.width;
    let boxHeight = rawHeight;
    let origCoverRects: CoverRect[] | undefined;

    if (g.rotation === 0) {
      const limits = neighborLimits.get(idx) ?? {
        leftLimit: 0,
        rightLimit: viewport.width - 1,
        topLimit: 0,
        bottomLimit: viewport.height - 1,
      };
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
        ul.underlined,
        limits.topLimit,
        limits.bottomLimit
      );
      boxX = refined.x;
      boxY = refined.y;
      boxWidth = refined.width;
      boxHeight = refined.height;
      origCoverRects = [
        {
          x: refined.coverX,
          y: refined.coverY,
          width: refined.coverWidth,
          height: refined.coverHeight,
        },
      ];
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

    // For native embedded fonts, calibrate against raw PDF advance width (divided by horizScale)
    // so tiny ink padding doesn't inject artificial letter-spacing on short words.
    const rawVisualWidth =
      g.rotation === 0 && !docFont?.hasEmbeddedData
        ? Math.max(3, boxX + boxWidth - g.baselineX - 0.6)
        : g.width;
    const calibrationWidth = rawVisualWidth / (g.horizScale || 1);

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
      origCoverRects,
      horizScale: g.horizScale !== 1 ? g.horizScale : undefined,
      isSyntheticBold: g.isSyntheticBold || undefined,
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

  // Group multi-line wrapped prose paragraphs into unified editable paragraph blocks
  const blocks = groupBlocksIntoParagraphs(lineBlocks, sampleCanvas, sampleScale);
  const isLikelyScan = totalNonSpaceChars < 12;

  return { blocks, isLikelyScan };
}

const LIST_PREFIX_RE = /^\s*(?:[•●▪◦‣⁃–—*]|\d{1,3}[.)]|[a-zA-Zа-яА-Я][.)]|-\s)/;

function simulateWordWrapCount(
  text: string,
  maxWidth: number,
  cssFont: string,
  fontSize: number,
  weight: number,
  italic: boolean,
  letterSpacing: number,
  horizScale: number
): string[] {
  const words = text.split(/(\s+)/);
  const lines: string[] = [];
  let cur = '';
  const measure = (s: string) =>
    (measureTextWidthWithCss(s, cssFont, fontSize, weight, italic) +
      Math.max(0, s.length - 1) * letterSpacing) *
    horizScale;

  for (const tok of words) {
    const cand = cur + tok;
    if (!cur || measure(cand) <= maxWidth) {
      cur = cand;
    } else {
      lines.push(cur.trimEnd());
      cur = tok.trimStart();
    }
  }
  if (cur.length > 0) lines.push(cur.trimEnd());
  return lines;
}

/**
 * Group consecutive horizontally-aligned wrapped prose lines into unified editable
 * multi-line paragraph blocks while keeping headings, table cells, key-value fields,
 * list items, and distinct columns cleanly separated.
 */
export function groupBlocksIntoParagraphs(
  blocks: TextBlock[],
  sampleCanvas?: HTMLCanvasElement,
  sampleScale = 1
): TextBlock[] {
  if (blocks.length < 2) return blocks;

  // Work on indices sorted top-to-bottom, left-to-right
  const order = blocks
    .map((_, idx) => idx)
    .sort(
      (ia, ib) =>
        blocks[ia].origBaselineY - blocks[ib].origBaselineY ||
        blocks[ia].origX - blocks[ib].origX
    );

  // Detect blocks that sit next to another block on the same visual line (e.g. inline styled runs or key: value)
  const hasCloseLeftNeighbor = new Set<number>();
  const hasCloseRightNeighbor = new Set<number>();
  for (let a = 0; a < blocks.length; a++) {
    const ba = blocks[a];
    if (ba.rotation !== 0) continue;
    for (let b = 0; b < blocks.length; b++) {
      if (a === b) continue;
      const bb = blocks[b];
      if (bb.rotation !== 0) continue;
      const tolY = Math.max(ba.origFontSize, bb.origFontSize) * 0.55;
      if (Math.abs(ba.origBaselineY - bb.origBaselineY) > tolY) continue;
      const gapRight = bb.origX - (ba.origX + ba.origWidth);
      if (gapRight >= -4 && gapRight <= ba.origFontSize * 2.8) {
        hasCloseRightNeighbor.add(a);
        hasCloseLeftNeighbor.add(b);
      }
    }
  }

  const used = new Set<number>();
  const result: TextBlock[] = [];

  for (let oi = 0; oi < order.length; oi++) {
    const startIdx = order[oi];
    if (used.has(startIdx)) continue;
    const first = blocks[startIdx];

    if (
      first.rotation !== 0 ||
      !first.origText.trim() ||
      hasCloseLeftNeighbor.has(startIdx) ||
      hasCloseRightNeighbor.has(startIdx)
    ) {
      used.add(startIdx);
      result.push(first);
      continue;
    }

    const groupIndices: number[] = [startIdx];
    const lineGaps: number[] = [];
    let paraLeft = first.origBaselineX;
    let paraRight = first.origX + first.origWidth;
    let paraCenter = first.origX + first.origWidth / 2;
    let isCentered = false;
    let hasFirstLineIndent = false;

    // Greedily collect subsequent wrapped lines belonging to the same paragraph
    while (true) {
      const prevIdx = groupIndices[groupIndices.length - 1];
      const prev = blocks[prevIdx];
      const prevText = prev.origText.trim();
      const fs = prev.origFontSize;

      // Never merge if previous line ends with a colon (label/header)
      if (prevText.endsWith(':')) break;

      let bestNextIdx = -1;
      let bestDy = Infinity;

      for (let oj = oi + 1; oj < order.length; oj++) {
        const candIdx = order[oj];
        if (used.has(candIdx) || groupIndices.includes(candIdx)) continue;
        const cand = blocks[candIdx];
        if (cand.rotation !== 0 || !cand.origText.trim()) continue;

        const dy = cand.origBaselineY - prev.origBaselineY;
        if (dy < fs * 0.90) continue;
        if (dy > fs * 1.72) break; // sorted by baselineY, so no closer line below

        // Reject if candidate has a close same-line neighbor (key-value / mixed style row)
        if (hasCloseLeftNeighbor.has(candIdx) || hasCloseRightNeighbor.has(candIdx)) {
          continue;
        }

        // Exact style & font match
        if (
          cand.origDocFontId !== prev.origDocFontId ||
          cand.origFontFamily !== prev.origFontFamily ||
          cand.origFontWeight !== prev.origFontWeight ||
          cand.origBold !== prev.origBold ||
          cand.origItalic !== prev.origItalic ||
          cand.origUnderline !== prev.origUnderline ||
          Boolean(cand.isSyntheticBold) !== Boolean(prev.isSyntheticBold) ||
          Math.abs((cand.horizScale ?? 1) - (prev.horizScale ?? 1)) > 0.03
        ) {
          continue;
        }

        const maxFs = Math.max(fs, cand.origFontSize);
        if (Math.abs(cand.origFontSize - fs) > Math.max(0.35, maxFs * 0.04)) continue;
        if (hexColorDistance(cand.origColor, prev.origColor) >= 38) continue;
        if (hexColorDistance(cand.origBgColor, prev.origBgColor) >= 24) continue;

        // Consistent leading across the paragraph (splits consecutive paragraphs cleanly!)
        if (lineGaps.length > 0) {
          const avgGap = lineGaps.reduce((s, v) => s + v, 0) / lineGaps.length;
          if (Math.abs(dy - avgGap) > Math.max(1.8, avgGap * 0.16)) continue;
        }

        // Don't merge list items
        if (LIST_PREFIX_RE.test(cand.origText)) continue;

        // Alignment check: left-aligned (including first-line indent) OR centered
        const candLeft = cand.origBaselineX;
        const candRight = cand.origX + cand.origWidth;
        const candCenter = cand.origX + cand.origWidth / 2;

        const leftAligned = Math.abs(candLeft - paraLeft) <= maxFs * 0.55;
        const firstIndentMatch =
          groupIndices.length === 1 &&
          paraLeft - candLeft >= maxFs * 0.6 &&
          paraLeft - candLeft <= maxFs * 3.8 &&
          Math.abs(prev.origX + prev.origWidth - candRight) <= maxFs * 3.0;
        const centerAligned =
          !leftAligned &&
          !firstIndentMatch &&
          Math.abs(candCenter - paraCenter) <= maxFs * 0.75 &&
          prev.origWidth >= maxFs * 10;

        if (!leftAligned && !firstIndentMatch && !centerAligned) continue;
        if (isCentered && !centerAligned) continue;
        if (!isCentered && groupIndices.length >= 2 && !leftAligned) continue;

        // Ensure no OTHER block sits horizontally overlapping this column vertically between prev and cand
        const colLeft = Math.min(paraLeft, cand.origX);
        const colRight = Math.max(paraRight, candRight);
        let blockedByOther = false;
        for (let k = 0; k < blocks.length; k++) {
          if (k === prevIdx || k === candIdx || groupIndices.includes(k)) continue;
          const ob = blocks[k];
          if (
            ob.origBaselineY > prev.origBaselineY + 1 &&
            ob.origBaselineY < cand.origBaselineY - 1 &&
            ob.origX + ob.origWidth > colLeft + 2 &&
            ob.origX < colRight - 2
          ) {
            blockedByOther = true;
            break;
          }
        }
        if (blockedByOther) continue;

        // Check for horizontal table border / divider drawn on canvas between prev and cand
        if (
          sampleCanvas &&
          hasHorizontalDividerBetween(
            sampleCanvas,
            sampleScale,
            colLeft,
            colRight,
            prev.origBaselineY,
            prev.origFontSize,
            cand.origBaselineY,
            cand.origFontSize,
            prev.origBgColor
          )
        ) {
          continue;
        }

        // Word-wrap proof: could cand's first word have easily fit on the end of prev?
        const firstWord = cand.origText.trim().split(/\s+/)[0] || '';
        const estFirstWordW =
          cand.origText.length > 0
            ? (firstWord.length / cand.origText.length) * cand.origWidth
            : maxFs * 2;
        const estColRight = Math.max(paraRight, candRight);
        const prevEndsHyphen = /[-‐‑]$/.test(prevText);
        const couldHaveFit =
          !prevEndsHyphen &&
          !centerAligned &&
          prev.origX + prev.origWidth + maxFs * 0.25 + estFirstWordW < estColRight - maxFs * 1.15;

        if (couldHaveFit) continue;

        // Guard against merging very short 2-line standalone labels/fields
        if (
          groupIndices.length === 1 &&
          prev.origWidth < maxFs * 10 &&
          prevText.length < 18 &&
          !prevEndsHyphen
        ) {
          continue;
        }

        if (dy < bestDy) {
          bestDy = dy;
          bestNextIdx = candIdx;
          if (firstIndentMatch) {
            hasFirstLineIndent = true;
            paraLeft = candLeft;
          }
          if (centerAligned) {
            isCentered = true;
          }
        }
      }

      if (bestNextIdx === -1) break;
      const nextBlock = blocks[bestNextIdx];
      groupIndices.push(bestNextIdx);
      lineGaps.push(bestDy);
      paraRight = Math.max(paraRight, nextBlock.origX + nextBlock.origWidth);
      if (!isCentered && !hasFirstLineIndent) {
        paraLeft = Math.min(paraLeft, nextBlock.origBaselineX);
      }
      paraCenter =
        groupIndices.reduce(
          (s, idx) => s + blocks[idx].origX + blocks[idx].origWidth / 2,
          0
        ) / groupIndices.length;
    }

    const totalChars = groupIndices.reduce(
      (s, idx) => s + blocks[idx].origText.trim().length,
      0
    );

    // Only finalize as a paragraph when it has >= 2 lines and substantial prose
    // (or >= 3 stacked wrapped lines), avoiding merging tiny 2-line short captions.
    const shouldMerge =
      groupIndices.length >= 3 ||
      (groupIndices.length === 2 &&
        totalChars >= 36 &&
        blocks[groupIndices[0]].origWidth >= blocks[groupIndices[0]].origFontSize * 11 &&
        !hasFirstLineIndent);

    if (!shouldMerge) {
      used.add(startIdx);
      result.push(first);
      continue;
    }

    const lines = groupIndices.map((idx) => blocks[idx]);
    for (const idx of groupIndices) used.add(idx);

    const firstLine = lines[0];
    const lastLine = lines[lines.length - 1];
    const fs = firstLine.origFontSize;
    const avgGap = lineGaps.reduce((s, v) => s + v, 0) / lineGaps.length;
    const lineHeightRatio = Math.round((avgGap / fs) * 1000) / 1000;

    const minX = Math.min(...lines.map((l) => l.origX));
    const maxRight = Math.max(...lines.map((l) => l.origX + l.origWidth));
    const minBaselineX = Math.min(...lines.map((l) => l.origBaselineX));
    const paraWidth = Math.max(4, maxRight - minX);
    const paraHeight = Math.max(
      firstLine.origHeight,
      lastLine.origY + lastLine.origHeight - firstLine.origY
    );

    // Build tight per-line cover rects with sealed internal seams between lines of THIS paragraph,
    // while keeping outer top/bottom/right edges strictly clamped so neighboring blocks & icons are untouched!
    const coverRects: CoverRect[] = lines.map((l) => {
      const base = l.origCoverRects?.[0];
      return base
        ? { ...base }
        : { x: l.origX - 0.5, y: l.origY - 0.3, width: l.origWidth + 1.0, height: l.origHeight + 0.6 };
    });
    for (let i = 0; i < coverRects.length - 1; i++) {
      const upper = coverRects[i];
      const lower = coverRects[i + 1];
      const upperBot = upper.y + upper.height;
      if (lower.y > upperBot) {
        const mid = (upperBot + lower.y) / 2;
        upper.height = mid - upper.y + 0.3;
        const nextBot = lower.y + lower.height;
        lower.y = mid - 0.3;
        lower.height = Math.max(2, nextBot - lower.y);
      }
    }

    // Use median letterSpacing of non-last lines (or 0 if embedded font matches cleanly)
    const nonLastSpacings = lines.slice(0, -1).map((l) => l.origLetterSpacing);
    nonLastSpacings.sort((a, b) => a - b);
    const paraSpacing =
      nonLastSpacings.length > 0
        ? nonLastSpacings[Math.floor(nonLastSpacings.length / 2)]
        : firstLine.origLetterSpacing;

    // Decide whether space-joined flowing prose wraps identically to the original lines
    // (zero visual jump on click + true live reflow!) or preserve explicit '\n' breaks
    const cssFont = getResolvedCssFontFamily(
      firstLine.origFontFamily,
      firstLine.origDocFontId,
      firstLine.origWebFontSlug,
      firstLine.origFontWeight,
      firstLine.origItalic
    );
    const joinedProse = lines
      .map((l, i) => {
        const t = l.origText.trim();
        if (i < lines.length - 1 && /[a-zA-Zа-яА-ЯёЁ]-$/.test(t)) {
          return t;
        }
        return i < lines.length - 1 ? t + ' ' : t;
      })
      .join('')
      .replace(/([a-zA-Zа-яА-ЯёЁ])-\s+/g, '$1- ');

    const simulated = simulateWordWrapCount(
      joinedProse,
      paraWidth + fs * 0.25,
      cssFont,
      fs,
      firstLine.origFontWeight,
      firstLine.origItalic,
      paraSpacing,
      firstLine.horizScale ?? 1
    );

    const exactLineMatch =
      !isCentered &&
      !hasFirstLineIndent &&
      simulated.length === lines.length &&
      simulated.every((simLine, idx) => {
        const origFirst = lines[idx].origText.trim().split(/\s+/)[0] || '';
        const simFirst = simLine.trim().split(/\s+/)[0] || '';
        return origFirst === simFirst;
      });

    const finalText = exactLineMatch
      ? joinedProse
      : lines.map((l) => l.origText.trim()).join('\n');

    const anyTextured = lines.some((l) => l.isTexturedBg);

    result.push({
      ...firstLine,
      id: `para-${firstLine.id}`,
      origX: minX,
      origY: firstLine.origY,
      origWidth: paraWidth,
      origHeight: paraHeight,
      origBaselineX: minBaselineX,
      origBaselineY: firstLine.origBaselineY,
      origCoverRects: coverRects,
      isParagraph: true,
      lineHeightRatio,
      textAlign: isCentered ? 'center' : 'left',
      origText: finalText,
      origLetterSpacing: paraSpacing,
      isTexturedBg: anyTextured,
      text: finalText,
      x: minX,
      y: firstLine.origY,
      width: paraWidth,
      height: paraHeight,
      letterSpacing: paraSpacing,
      coverMode: anyTextured ? 'inpaint' : 'auto-solid',
      inpaintDataUrl: undefined,
    });
  }

  return result;
}

