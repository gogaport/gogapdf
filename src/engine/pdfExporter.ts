import {
  PDFDocument,
  PDFFont,
  PDFPage,
  TextRenderingMode,
  degrees,
  rgb,
  setCharacterSpacing,
  setCharacterSqueeze,
  setLineWidth,
  setStrokingRgbColor,
  setTextRenderingMode,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { FontFamily, OverlayItem, TextBlock } from '../types/editor';
import type { PDFDocumentProxy } from './pdfLoader';
import { renderPageToOffscreenCanvas } from './pdfLoader';
import { FontKey, loadFontBytes, resolveFontKey } from './fontManager';
import {
  getDocumentFont,
  getSiblingDocumentFonts,
  type DocumentFontEntry,
} from './documentFontRegistry';
import {
  ensureWebFontLoaded,
  getLoadedWebFontSubsets,
} from './webFontLoader';
import { hexToRgb } from './backgroundPatch';
import { getRotatedBoxAabb, getRotationVectors } from './textGeometry';

function toPdfColor(hex: string) {
  const { r, g, b } = hexToRgb(hex);
  return rgb(r / 255, g / 255, b / 255);
}

/**
 * Convert an unscaled viewport point (scale=1, top-left origin)
 * into PDF user-space coordinates accounting for CropBox and page rotation.
 */
function viewportPointToPdf(
  cropBox: { x: number; y: number; width: number; height: number },
  rotation: number,
  vx: number,
  vy: number
): { x: number; y: number } {
  const rot = ((rotation % 360) + 360) % 360;
  switch (rot) {
    case 90:
      return {
        x: cropBox.x + vy,
        y: cropBox.y + vx,
      };
    case 180:
      return {
        x: cropBox.x + (cropBox.width - vx),
        y: cropBox.y + vy,
      };
    case 270:
      return {
        x: cropBox.x + (cropBox.width - vy),
        y: cropBox.y + (cropBox.height - vx),
      };
    default:
      return {
        x: cropBox.x + vx,
        y: cropBox.y + (cropBox.height - vy),
      };
  }
}

async function dataUrlToBytes(dataUrl: string): Promise<Uint8Array> {
  const base64 = dataUrl.split(',')[1];
  if (!base64) throw new Error('Invalid data URL');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface LoadedFontEntry {
  font: PDFFont;
  charset: Set<number>;
}

function pickFontEntryForChar(
  ch: string,
  fontChain: LoadedFontEntry[]
): LoadedFontEntry {
  const cp = ch.codePointAt(0);
  if (cp !== undefined) {
    for (const entry of fontChain) {
      if (entry.charset.has(cp)) return entry;
    }
  }
  return fontChain[fontChain.length - 1];
}

function measureWidthInChain(
  text: string,
  fontChain: LoadedFontEntry[],
  fontSize: number
): number {
  if (!text) return 0;
  const primary = fontChain[0];
  let allPrimary = true;
  if (fontChain.length > 1) {
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && !primary.charset.has(cp)) {
        allPrimary = false;
        break;
      }
    }
  }
  if (allPrimary) {
    return primary.font.widthOfTextAtSize(text, fontSize);
  }

  let total = 0;
  let segText = '';
  let segEntry: LoadedFontEntry | null = null;
  for (const ch of text) {
    const entry = pickFontEntryForChar(ch, fontChain);
    if (segEntry === entry) {
      segText += ch;
    } else {
      if (segEntry && segText) {
        total += segEntry.font.widthOfTextAtSize(segText, fontSize);
      }
      segEntry = entry;
      segText = ch;
    }
  }
  if (segEntry && segText) {
    total += segEntry.font.widthOfTextAtSize(segText, fontSize);
  }
  return total;
}

/**
 * Sanitize control & zero-width characters that never exist in TTF cmaps
 * so pasted tabs / BOM / zero-width spaces never render as `.notdef` tofu boxes in PDFs.
 */
function sanitizePdfText(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/\t/g, '    ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200d\ufeff]/g, '');
}

function measureEffectiveLineWidth(
  text: string,
  fontChain: LoadedFontEntry[],
  fontSize: number,
  letterSpacing: number,
  horizScale: number
): number {
  const baseW = measureWidthInChain(text, fontChain, fontSize);
  const chars = Array.from(text).length;
  const tracking =
    Math.abs(letterSpacing) >= 0.05 && chars > 1 ? (chars - 1) * letterSpacing : 0;
  return (baseW + tracking) * horizScale;
}

/**
 * Word-wrap a paragraph to match CSS `white-space: pre-wrap; word-break: break-word`
 * for multi-line paragraphs and FreeText overlay boxes so screen preview and exported PDF match 1:1.
 */
function wrapTextLines(
  text: string,
  fontChain: LoadedFontEntry[],
  fontSize: number,
  maxWidth?: number,
  letterSpacing = 0,
  horizScale = 1
): string[] {
  const rawParagraphs = sanitizePdfText(text).split('\n');
  if (!maxWidth || maxWidth <= 10) return rawParagraphs;

  const result: string[] = [];
  for (const para of rawParagraphs) {
    if (!para) {
      result.push('');
      continue;
    }
    const words = para.split(/(\s+)/);
    let current = '';

    for (const token of words) {
      const candidate = current + token;
      if (
        measureEffectiveLineWidth(candidate, fontChain, fontSize, letterSpacing, horizScale) <=
        maxWidth
      ) {
        current = candidate;
      } else {
        if (current.trim().length > 0) {
          result.push(current.replace(/\s+$/, ''));
          current = token.trimStart();
        } else {
          // Single token wider than box -> break by characters
          let chunk = '';
          for (const ch of token) {
            if (
              chunk &&
              measureEffectiveLineWidth(
                chunk + ch,
                fontChain,
                fontSize,
                letterSpacing,
                horizScale
              ) > maxWidth
            ) {
              result.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    result.push(current);
  }
  return result;
}

/**
 * Draw a single line of text across a prioritized font fallback chain:
 *   1) Original PDF embedded font (1:1 identical glyphs for all characters in the document)
 *   2) Exact matched Fontsource web font at exact numeric weight (for newly typed chars)
 *   3) Bundled local TTF + Noto currency fallback (₽, ₸, etc.)
 */
function drawLineWithFontChain(
  page: PDFPage,
  cropBox: { x: number; y: number; width: number; height: number },
  pageRotation: number,
  line: string,
  vx: number,
  baselineY: number,
  fontSize: number,
  fontChain: LoadedFontEntry[],
  color: ReturnType<typeof rgb>,
  rotAngle: ReturnType<typeof degrees>,
  letterSpacing: number,
  horizScale: number,
  ux: number,
  uy: number,
  syntheticBold = false
) {
  const primary = fontChain[0];

  // Fast path: every code point exists in the primary (usually embedded document) font
  let allInPrimary = true;
  if (fontChain.length > 1) {
    for (const ch of line) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && !primary.charset.has(cp)) {
        allInPrimary = false;
        break;
      }
    }
  }

  if (allInPrimary) {
    const pt = viewportPointToPdf(cropBox, pageRotation, vx, baselineY);
    page.drawText(line, {
      x: pt.x,
      y: pt.y,
      size: fontSize,
      font: primary.font,
      color,
      rotate: rotAngle,
    });
    return;
  }

  // Split line into minimal contiguous runs per font
  const segments: Array<{ text: string; entry: LoadedFontEntry }> = [];
  for (const ch of line) {
    const entry = pickFontEntryForChar(ch, fontChain);
    const prev = segments[segments.length - 1];
    if (prev && prev.entry === entry) {
      prev.text += ch;
    } else {
      segments.push({ text: ch, entry });
    }
  }

  let curX = vx;
  let curY = baselineY;
  let strokeActive = syntheticBold;
  for (const seg of segments) {
    if (syntheticBold) {
      const wantStroke = seg.entry === primary;
      if (wantStroke !== strokeActive) {
        page.pushOperators(
          setTextRenderingMode(wantStroke ? TextRenderingMode.FillAndOutline : TextRenderingMode.Fill)
        );
        strokeActive = wantStroke;
      }
    }
    const pt = viewportPointToPdf(cropBox, pageRotation, curX, curY);
    page.drawText(seg.text, {
      x: pt.x,
      y: pt.y,
      size: fontSize,
      font: seg.entry.font,
      color,
      rotate: rotAngle,
    });
    const segW = seg.entry.font.widthOfTextAtSize(seg.text, fontSize);
    const advance = (segW + Array.from(seg.text).length * letterSpacing) * horizScale;
    curX += advance * ux;
    curY += advance * uy;
  }
  if (syntheticBold && !strokeActive) {
    page.pushOperators(setTextRenderingMode(TextRenderingMode.FillAndOutline));
  }
}

/**
 * Draw multi-line text at exact unscaled viewport coordinates (vx, firstBaselineY)
 * respecting CropBox, page rotation, text rotation, word-wrapping, exact lineHeightRatio,
 * textAlign, horizontal scaling (Tz), synthetic bold (Tr=2), font fallback chain,
 * letterSpacing, and optional vector underline.
 */
function drawMultilineText(
  page: PDFPage,
  cropBox: { x: number; y: number; width: number; height: number },
  pageRotation: number,
  text: string,
  vx: number,
  firstBaselineY: number,
  fontSize: number,
  fontChain: LoadedFontEntry[],
  colorHex: string,
  letterSpacing = 0,
  maxWidth?: number,
  textRotation = 0,
  underline = false,
  underlineOffset?: number,
  underlineThickness?: number,
  lineHeightRatio = 1.24,
  textAlign: 'left' | 'center' | 'right' = 'left',
  horizScale = 1,
  syntheticBold = false
) {
  const safeHorizScale =
    Math.abs(horizScale - 1) > 0.02 && horizScale > 0.4 && horizScale < 2.5
      ? horizScale
      : 1;
  const lines = wrapTextLines(
    text,
    fontChain,
    fontSize,
    maxWidth,
    letterSpacing,
    safeHorizScale
  );
  const lineHeight = fontSize * (lineHeightRatio > 0.7 ? lineHeightRatio : 1.24);
  const color = toPdfColor(colorHex);
  const { ux, uy, dx, dy } = getRotationVectors(textRotation);
  const pdfAngle = (((pageRotation - textRotation) % 360) + 360) % 360;
  const rotAngle = degrees(pdfAngle);
  const useTracking = Math.abs(letterSpacing) >= 0.05;
  const useHorizScale = safeHorizScale !== 1;

  if (useTracking) {
    page.pushOperators(setCharacterSpacing(letterSpacing));
  }
  if (useHorizScale) {
    page.pushOperators(setCharacterSqueeze(Math.round(safeHorizScale * 1000) / 10));
  }
  if (syntheticBold) {
    const { r, g, b } = hexToRgb(colorHex);
    page.pushOperators(
      setTextRenderingMode(TextRenderingMode.FillAndOutline),
      setLineWidth(Math.max(0.2, fontSize * 0.028)),
      setStrokingRgbColor(r / 255, g / 255, b / 255)
    );
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    let alignOffset = 0;
    if (maxWidth && textAlign !== 'left') {
      const lineW = measureEffectiveLineWidth(
        line.replace(/\s+$/, ''),
        fontChain,
        fontSize,
        useTracking ? letterSpacing : 0,
        safeHorizScale
      );
      if (textAlign === 'center') {
        alignOffset = Math.max(0, (maxWidth - lineW) / 2);
      } else if (textAlign === 'right') {
        alignOffset = Math.max(0, maxWidth - lineW);
      }
    }

    const lineBaseX = vx + alignOffset * ux + i * lineHeight * dx;
    const lineBaseY = firstBaselineY + alignOffset * uy + i * lineHeight * dy;

    drawLineWithFontChain(
      page,
      cropBox,
      pageRotation,
      line,
      lineBaseX,
      lineBaseY,
      fontSize,
      fontChain,
      color,
      rotAngle,
      useTracking ? letterSpacing : 0,
      safeHorizScale,
      ux,
      uy,
      syntheticBold
    );

    if (underline && line.trim().length > 0) {
      const trimmedEnd = line.replace(/\s+$/, '');
      const lineW = measureEffectiveLineWidth(
        trimmedEnd,
        fontChain,
        fontSize,
        useTracking ? letterSpacing : 0,
        safeHorizScale
      );
      if (lineW > 0.5) {
        const ulOffset = underlineOffset ?? fontSize * 0.13;
        const ulThick = underlineThickness ?? Math.max(0.55, fontSize * 0.072);
        const ulBLX = lineBaseX + (ulOffset + ulThick / 2) * dx;
        const ulBLY = lineBaseY + (ulOffset + ulThick / 2) * dy;
        const ulPt = viewportPointToPdf(cropBox, pageRotation, ulBLX, ulBLY);
        page.drawRectangle({
          x: ulPt.x,
          y: ulPt.y,
          width: lineW,
          height: ulThick,
          color,
          rotate: rotAngle,
        });
      }
    }
  }

  if (syntheticBold) {
    page.pushOperators(setTextRenderingMode(TextRenderingMode.Fill));
  }
  if (useHorizScale) {
    page.pushOperators(setCharacterSqueeze(100));
  }
  if (useTracking) {
    page.pushOperators(setCharacterSpacing(0));
  }
}

function getUncoveredCodePoints(text: string, chain: LoadedFontEntry[]): Set<number> {
  const missing = new Set<number>();
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp < 32) continue;
    let covered = false;
    for (const entry of chain) {
      if (entry.charset.has(cp)) {
        covered = true;
        break;
      }
    }
    if (!covered) missing.add(cp);
  }
  return missing;
}

export interface ExportOptions {
  rawPdfBytes: Uint8Array;
  textBlocks: Record<number, TextBlock[]>;
  overlays: Record<number, OverlayItem[]>;
  fallbackPdfJsDoc?: PDFDocumentProxy | null;
}

/**
 * Fallback builder when a source PDF has strict DRM or malformed xref tables
 * that pdf-lib cannot parse directly: rasterizes pages cleanly via PDF.js at high DPI
 * into a fresh PDFDocument so edits can still be exported without failure.
 */
async function buildRasterizedFallbackDoc(
  pdfJsDoc: PDFDocumentProxy
): Promise<PDFDocument> {
  const fresh = await PDFDocument.create();
  for (let i = 0; i < pdfJsDoc.numPages; i++) {
    const p = await pdfJsDoc.getPage(i + 1);
    const baseVp = p.getViewport({ scale: 1 });
    const canvas = await renderPageToOffscreenCanvas(p, 2.2);
    const pngUrl = canvas.toDataURL('image/png');
    const pngBytes = await dataUrlToBytes(pngUrl);
    const img = await fresh.embedPng(pngBytes);
    const page = fresh.addPage([baseVp.width, baseVp.height]);
    page.drawImage(img, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
  }
  return fresh;
}

/**
 * Produce the final edited PDF bytes in memory using pdf-lib + fontkit.
 * Only modified/deleted text blocks and added overlays are written,
 * keeping all untouched PDF vectors, links, and original fonts 100% lossless.
 * Edited text reuses the document's own embedded font first, falling back per-glyph
 * to exact-weight Fontsource companions and bundled TTFs for newly typed glyphs.
 */
export async function exportEditedPdf({
  rawPdfBytes,
  textBlocks,
  overlays,
  fallbackPdfJsDoc,
}: ExportOptions): Promise<Uint8Array> {
  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(rawPdfBytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
  } catch (err) {
    if (!fallbackPdfJsDoc) throw err;
    pdfDoc = await buildRasterizedFallbackDoc(fallbackPdfJsDoc);
  }
  pdfDoc.registerFontkit(fontkit);

  const embeddedBundledFonts = new Map<FontKey, LoadedFontEntry>();
  const embeddedDocFonts = new Map<string, LoadedFontEntry | null>();
  const embeddedWebFonts = new Map<string, LoadedFontEntry | null>();

  const getBundledFont = async (
    family: FontFamily,
    bold: boolean,
    italic: boolean
  ): Promise<LoadedFontEntry> => {
    const key = resolveFontKey(family, bold, italic);
    const cached = embeddedBundledFonts.get(key);
    if (cached) return cached;
    const bytes = await loadFontBytes(key);
    const font = await pdfDoc.embedFont(bytes, { subset: true });
    const entry: LoadedFontEntry = {
      font,
      charset: new Set(font.getCharacterSet()),
    };
    embeddedBundledFonts.set(key, entry);
    return entry;
  };

  const getEmbeddedDocFont = async (
    docFont: DocumentFontEntry
  ): Promise<LoadedFontEntry | null> => {
    if (embeddedDocFonts.has(docFont.id)) {
      return embeddedDocFonts.get(docFont.id) ?? null;
    }
    if (!docFont.sfntBytes || !docFont.canEmbedInPdf) {
      embeddedDocFonts.set(docFont.id, null);
      return null;
    }
    // `@pdf-lib/fontkit`'s CFFSubset.encode can throw on PDF.js-compiled CFF `OTTO` fonts when
    // `subset: true`; since embedded PDF fonts are already tiny subsets, embed CFF with `subset: false`!
    const embedSubset = docFont.isTrueType;
    try {
      const font = await pdfDoc.embedFont(docFont.sfntBytes, { subset: embedSubset });
      const fkSet = new Set(font.getCharacterSet());
      // Intersect with our clean rebuilt Unicode charset so no stray/unmapped glyph is picked
      const safeCharset = new Set<number>();
      for (const cp of docFont.charset) {
        if (fkSet.has(cp)) safeCharset.add(cp);
      }
      if (safeCharset.size === 0) {
        embeddedDocFonts.set(docFont.id, null);
        return null;
      }
      const entry: LoadedFontEntry = { font, charset: safeCharset };
      embeddedDocFonts.set(docFont.id, entry);
      return entry;
    } catch {
      if (embedSubset) {
        // Retry once with `subset: false` in case TrueType subsetter choked on an unusual table
        try {
          const font = await pdfDoc.embedFont(docFont.sfntBytes, { subset: false });
          const fkSet = new Set(font.getCharacterSet());
          const safeCharset = new Set<number>();
          for (const cp of docFont.charset) {
            if (fkSet.has(cp)) safeCharset.add(cp);
          }
          if (safeCharset.size > 0) {
            const entry: LoadedFontEntry = { font, charset: safeCharset };
            embeddedDocFonts.set(docFont.id, entry);
            return entry;
          }
        } catch {
          // fall through to null
        }
      }
      embeddedDocFonts.set(docFont.id, null);
      return null;
    }
  };

  const getEmbeddedWebSubset = async (
    cacheKey: string,
    bytes: Uint8Array
  ): Promise<LoadedFontEntry | null> => {
    if (embeddedWebFonts.has(cacheKey)) {
      return embeddedWebFonts.get(cacheKey) ?? null;
    }
    try {
      const font = await pdfDoc.embedFont(bytes, { subset: true });
      const entry: LoadedFontEntry = {
        font,
        charset: new Set(font.getCharacterSet()),
      };
      embeddedWebFonts.set(cacheKey, entry);
      return entry;
    } catch {
      embeddedWebFonts.set(cacheKey, null);
      return null;
    }
  };

  const buildFontChain = async (params: {
    text: string;
    docFontId?: string;
    webFontSlug?: string | null;
    fontFamily: FontFamily;
    fontWeight: number;
    bold: boolean;
    italic: boolean;
  }): Promise<LoadedFontEntry[]> => {
    const chain: LoadedFontEntry[] = [];
    const cleanText = sanitizePdfText(params.text);
    const docFont = getDocumentFont(params.docFontId);

    // Tier 1: Exact embedded PDF font (and any multi-page sibling subsets)
    if (docFont) {
      const primaryDoc = await getEmbeddedDocFont(docFont);
      if (primaryDoc) chain.push(primaryDoc);

      if (getUncoveredCodePoints(cleanText, chain).size > 0) {
        for (const sib of getSiblingDocumentFonts(docFont)) {
          const missing = getUncoveredCodePoints(cleanText, chain);
          if (missing.size === 0) break;
          let sibHelps = false;
          for (const cp of missing) {
            if (sib.charset.has(cp)) {
              sibHelps = true;
              break;
            }
          }
          if (sibHelps) {
            const embSib = await getEmbeddedDocFont(sib);
            if (embSib) chain.push(embSib);
          }
        }
      }
    }

    // Tier 2: Exact matched Fontsource companion TTFs at exact numeric weight (e.g. Inter 500/600)
    // Automatically falls back to the verified weight-rich category companion if a proprietary slug 404s.
    const effectiveSlug = params.webFontSlug ?? docFont?.webFontSlug;
    if (effectiveSlug && (chain.length === 0 || getUncoveredCodePoints(cleanText, chain).size > 0)) {
      await ensureWebFontLoaded(
        effectiveSlug,
        params.fontWeight,
        params.italic,
        cleanText,
        params.fontFamily
      );
      const subsets = getLoadedWebFontSubsets(
        effectiveSlug,
        params.fontWeight,
        params.italic,
        params.fontFamily
      );
      for (const sub of subsets) {
        const missing = getUncoveredCodePoints(cleanText, chain);
        if (chain.length > 0 && missing.size === 0) break;
        const wKey = `${effectiveSlug}:${params.fontFamily}:${params.fontWeight}:${params.italic ? 'i' : 'n'}:${sub.subset}`;
        const embWeb = await getEmbeddedWebSubset(wKey, sub.bytes);
        if (embWeb) {
          // Only append subset if chain is empty or it actually covers at least one missing char
          let helps = chain.length === 0;
          if (!helps) {
            for (const cp of missing) {
              if (embWeb.charset.has(cp)) {
                helps = true;
                break;
              }
            }
          }
          if (helps) chain.push(embWeb);
        }
      }
    }

    // Tier 3: Bundled local TTF (always available 100% offline)
    if (chain.length === 0 || getUncoveredCodePoints(cleanText, chain).size > 0) {
      const bundled = await getBundledFont(
        params.fontFamily,
        params.bold,
        params.italic
      );
      chain.push(bundled);
    }

    // Tier 4: Noto currency/symbol fallback (₽, ₸, etc.) if still missing glyphs
    if (
      params.fontFamily !== 'modern' &&
      params.fontFamily !== 'georgia' &&
      getUncoveredCodePoints(cleanText, chain).size > 0
    ) {
      const fbFamily: FontFamily =
        params.fontFamily === 'times' ? 'georgia' : 'modern';
      const notoFallback = await getBundledFont(
        fbFamily,
        params.bold,
        params.italic
      );
      chain.push(notoFallback);
    }

    return chain;
  };

  const pages = pdfDoc.getPages();

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    const cropBox = page.getCropBox();
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    const rotAngle = degrees(rotation);

    const blocks = textBlocks[pageIndex] ?? [];
    const pageOverlays = overlays[pageIndex] ?? [];

    // 1A. Pass 1: Draw ALL cover patches for modified/deleted blocks first
    // so adjacent modified blocks can NEVER paint over each other's replacement text!
    for (const block of blocks) {
      if (!block.isModified && !block.isDeleted) continue;
      if (block.coverMode === 'transparent') continue;

      const blockRot = block.rotation || 0;
      const { ux, uy, dx, dy } = getRotationVectors(blockRot);
      const blockPdfAngle = degrees((((rotation - blockRot) % 360) + 360) % 360);

      const padX = 1.0;
      const padTop = 0.4;
      const padBottom = 0.4;
      const covW = block.origWidth + padX * 2;
      const covH = block.origHeight + padTop + padBottom;
      const covOriginX = block.origX - padX * ux - padTop * dx;
      const covOriginY = block.origY - padX * uy - padTop * dy;
      const covBLX = covOriginX + covH * dx;
      const covBLY = covOriginY + covH * dy;
      const covPt = viewportPointToPdf(cropBox, rotation, covBLX, covBLY);
      const fillHex =
        block.coverMode === 'custom'
          ? block.coverColor
          : block.origBgColor || '#ffffff';

      if (block.coverMode === 'inpaint' && block.inpaintDataUrl) {
        try {
          const patchBytes = await dataUrlToBytes(block.inpaintDataUrl);
          const patchImg = await pdfDoc.embedPng(patchBytes);
          const aabb = getRotatedBoxAabb(
            block.origX,
            block.origY,
            block.origWidth,
            block.origHeight,
            blockRot
          );
          const ix = Math.max(0, aabb.x - padX);
          const iy = Math.max(0, aabb.y - padTop);
          const iw = aabb.width + padX * 2;
          const ih = aabb.height + padTop + padBottom;
          const inpaintPt = viewportPointToPdf(cropBox, rotation, ix, iy + ih);
          page.drawImage(patchImg, {
            x: inpaintPt.x,
            y: inpaintPt.y,
            width: iw,
            height: ih,
            rotate: rotAngle,
          });
          continue;
        } catch {
          // fall through to solid rect
        }
      }

      if (blockRot === 0 && block.origCoverRects && block.origCoverRects.length > 0) {
        const fillColor = toPdfColor(fillHex);
        for (const rect of block.origCoverRects) {
          const rPt = viewportPointToPdf(cropBox, rotation, rect.x, rect.y + rect.height);
          page.drawRectangle({
            x: rPt.x,
            y: rPt.y,
            width: rect.width,
            height: rect.height,
            color: fillColor,
            rotate: rotAngle,
          });
        }
      } else {
        page.drawRectangle({
          x: covPt.x,
          y: covPt.y,
          width: covW,
          height: covH,
          color: toPdfColor(fillHex),
          rotate: blockPdfAngle,
        });
      }
    }

    // 1B. Pass 2: Draw ALL replacement texts cleanly on top of covers
    for (const block of blocks) {
      if (!block.isModified || block.isDeleted || block.text.length === 0) continue;

      const blockRot = block.rotation || 0;
      const { dx, dy } = getRotationVectors(blockRot);
      const docFont = getDocumentFont(block.docFontId);

      const fontChain = await buildFontChain({
        text: block.text,
        docFontId: block.docFontId,
        webFontSlug: block.webFontSlug,
        fontFamily: block.fontFamily,
        fontWeight: block.fontWeight || (block.bold ? 700 : 400),
        bold: block.bold,
        italic: block.italic,
      });

      const moveX = block.x - block.origX;
      const moveY = block.y - block.origY;
      const sizeDelta = (block.fontSize - block.origFontSize) * 0.82;
      const baseX = (block.origBaselineX ?? block.origX) + moveX + sizeDelta * dx;
      const baseY = block.origBaselineY + moveY + sizeDelta * dy;

      let wrapWidth: number | undefined;
      if (block.isParagraph) {
        const baseParaW = Math.max(block.width, block.origWidth) + block.fontSize * 0.45;
        if (block.text.includes('\n')) {
          // If the user/extractor kept explicit newlines, measure the widest explicit line so
          // a slightly wider edited line doesn't unexpectedly wrap in pdf-lib differently from screen
          let maxLineW = baseParaW;
          const availW = Math.max(baseParaW, cropBox.width - baseX - 6);
          for (const rawL of sanitizePdfText(block.text).split('\n')) {
            const w = measureEffectiveLineWidth(
              rawL,
              fontChain,
              block.fontSize,
              block.letterSpacing,
              block.horizScale ?? 1
            );
            if (w > maxLineW && w <= availW) {
              maxLineW = w + 2;
            }
          }
          wrapWidth = maxLineW;
        } else {
          wrapWidth = baseParaW;
        }
      }
      const useSyntheticBold = Boolean(
        block.isSyntheticBold &&
          block.bold &&
          docFont?.hasEmbeddedData &&
          docFont.weight < 600 &&
          fontChain[0] &&
          embeddedDocFonts.get(docFont.id) === fontChain[0]
      );

      drawMultilineText(
        page,
        cropBox,
        rotation,
        block.text,
        baseX,
        baseY,
        block.fontSize,
        fontChain,
        block.color,
        block.letterSpacing,
        wrapWidth,
        blockRot,
        Boolean(block.underline),
        block.underlineOffset,
        block.underlineThickness,
        block.lineHeightRatio || 1.24,
        block.isParagraph ? (block.textAlign ?? 'left') : 'left',
        block.horizScale ?? 1,
        useSyntheticBold
      );
    }

    // 2. Apply user overlays in z-order (whiteout, images/signatures, new free text)
    for (const item of pageOverlays) {
      if (item.kind === 'whiteout') {
        const pt = viewportPointToPdf(
          cropBox,
          rotation,
          item.x,
          item.y + item.height
        );
        page.drawRectangle({
          x: pt.x,
          y: pt.y,
          width: item.width,
          height: item.height,
          color: toPdfColor(item.color),
          rotate: rotAngle,
        });
      } else if (item.kind === 'image') {
        const bytes = await dataUrlToBytes(item.dataUrl);
        const embedded =
          item.mimeType === 'image/jpeg'
            ? await pdfDoc.embedJpg(bytes)
            : await pdfDoc.embedPng(bytes);
        const pt = viewportPointToPdf(
          cropBox,
          rotation,
          item.x,
          item.y + item.height
        );
        page.drawImage(embedded, {
          x: pt.x,
          y: pt.y,
          width: item.width,
          height: item.height,
          rotate: rotAngle,
        });
      } else if (item.kind === 'text') {
        if (item.bgColor) {
          const bgPt = viewportPointToPdf(
            cropBox,
            rotation,
            item.x - 2,
            item.y + item.height + 2
          );
          page.drawRectangle({
            x: bgPt.x,
            y: bgPt.y,
            width: item.width + 4,
            height: item.height + 4,
            color: toPdfColor(item.bgColor),
            rotate: rotAngle,
          });
        }
        if (item.text.trim().length > 0) {
          const fontChain = await buildFontChain({
            text: item.text,
            docFontId: item.docFontId,
            webFontSlug: item.webFontSlug,
            fontFamily: item.fontFamily,
            fontWeight: item.fontWeight || (item.bold ? 700 : 400),
            bold: item.bold,
            italic: item.italic,
          });
          const baselineY = item.y + 2 + item.fontSize * 0.96;
          drawMultilineText(
            page,
            cropBox,
            rotation,
            item.text,
            item.x + 2,
            baselineY,
            item.fontSize,
            fontChain,
            item.color,
            0,
            Math.max(20, item.width - 4),
            0,
            Boolean(item.underline)
          );
        }
      }
    }
  }

  return pdfDoc.save();
}

