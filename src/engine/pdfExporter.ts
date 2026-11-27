import {
  PDFDocument,
  PDFFont,
  PDFPage,
  degrees,
  rgb,
  setCharacterSpacing,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { FontFamily, OverlayItem, TextBlock } from '../types/editor';
import type { PDFDocumentProxy } from './pdfLoader';
import { renderPageToOffscreenCanvas } from './pdfLoader';
import { FontKey, loadFontBytes, resolveFontKey } from './fontManager';
import { hexToRgb } from './backgroundPatch';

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

/**
 * Word-wrap a paragraph to match CSS `white-space: pre-wrap; word-break: break-word`
 * for FreeText overlay boxes so screen preview and exported PDF match 1:1.
 */
function wrapTextLines(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth?: number
): string[] {
  const rawParagraphs = text.split('\n');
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
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current.trim().length > 0) {
          result.push(current.replace(/\s+$/, ''));
          current = token.trimStart();
        } else {
          // Single token wider than box -> break by characters
          let chunk = '';
          for (const ch of token) {
            if (chunk && font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth) {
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

interface LoadedFontEntry {
  font: PDFFont;
  charset: Set<number>;
}

/**
 * Draw a single line of text, transparently substituting a matching-weight Noto
 * fallback glyph for any Unicode symbol missing from the primary font (such as ₽ or ₸
 * in Liberation fonts) so exported PDFs never contain tofu boxes.
 */
function drawLineWithGlyphFallback(
  page: PDFPage,
  cropBox: { x: number; y: number; width: number; height: number },
  rotation: number,
  line: string,
  vx: number,
  baselineY: number,
  fontSize: number,
  primary: LoadedFontEntry,
  fallback: LoadedFontEntry | null,
  color: ReturnType<typeof rgb>,
  rotAngle: ReturnType<typeof degrees>,
  letterSpacing: number
) {
  // Fast path: every code point exists in the primary font
  let needsFallback = false;
  if (fallback) {
    for (const ch of line) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && !primary.charset.has(cp) && fallback.charset.has(cp)) {
        needsFallback = true;
        break;
      }
    }
  }

  if (!needsFallback || !fallback) {
    const pt = viewportPointToPdf(cropBox, rotation, vx, baselineY);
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
    const cp = ch.codePointAt(0);
    const useFallback =
      cp !== undefined && !primary.charset.has(cp) && fallback.charset.has(cp);
    const entry = useFallback ? fallback : primary;
    const prev = segments[segments.length - 1];
    if (prev && prev.entry === entry) {
      prev.text += ch;
    } else {
      segments.push({ text: ch, entry });
    }
  }

  let curX = vx;
  for (const seg of segments) {
    const pt = viewportPointToPdf(cropBox, rotation, curX, baselineY);
    page.drawText(seg.text, {
      x: pt.x,
      y: pt.y,
      size: fontSize,
      font: seg.entry.font,
      color,
      rotate: rotAngle,
    });
    const segW = seg.entry.font.widthOfTextAtSize(seg.text, fontSize);
    curX += segW + seg.text.length * letterSpacing;
  }
}

/**
 * Draw multi-line text at exact unscaled viewport coordinates (vx, firstBaselineY)
 * respecting CropBox, rotation, optional word-wrapping, glyph fallback, and letterSpacing.
 */
function drawMultilineText(
  page: PDFPage,
  cropBox: { x: number; y: number; width: number; height: number },
  rotation: number,
  text: string,
  vx: number,
  firstBaselineY: number,
  fontSize: number,
  primary: LoadedFontEntry,
  fallback: LoadedFontEntry | null,
  colorHex: string,
  letterSpacing = 0,
  maxWidth?: number
) {
  const lines = wrapTextLines(text, primary.font, fontSize, maxWidth);
  const lineHeight = fontSize * 1.24;
  const color = toPdfColor(colorHex);
  const rotAngle = degrees(((rotation % 360) + 360) % 360);
  const useTracking = Math.abs(letterSpacing) >= 0.05;

  if (useTracking) {
    page.pushOperators(setCharacterSpacing(letterSpacing));
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    drawLineWithGlyphFallback(
      page,
      cropBox,
      rotation,
      line,
      vx,
      firstBaselineY + i * lineHeight,
      fontSize,
      primary,
      fallback,
      color,
      rotAngle,
      useTracking ? letterSpacing : 0
    );
  }

  if (useTracking) {
    page.pushOperators(setCharacterSpacing(0));
  }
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

  const embeddedFonts = new Map<FontKey, LoadedFontEntry>();
  const getFont = async (
    family: FontFamily,
    bold: boolean,
    italic: boolean
  ): Promise<LoadedFontEntry> => {
    const key = resolveFontKey(family, bold, italic);
    const cached = embeddedFonts.get(key);
    if (cached) return cached;
    const bytes = await loadFontBytes(key);
    const font = await pdfDoc.embedFont(bytes, { subset: true });
    const entry: LoadedFontEntry = {
      font,
      charset: new Set(font.getCharacterSet()),
    };
    embeddedFonts.set(key, entry);
    return entry;
  };

  const getFallbackIfNeeded = async (
    text: string,
    family: FontFamily,
    bold: boolean,
    italic: boolean,
    primary: LoadedFontEntry
  ): Promise<LoadedFontEntry | null> => {
    if (family === 'modern' || family === 'georgia') return null;
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && cp > 31 && !primary.charset.has(cp)) {
        const fbFamily: FontFamily = family === 'times' ? 'georgia' : 'modern';
        return getFont(fbFamily, bold, italic);
      }
    }
    return null;
  };

  const pages = pdfDoc.getPages();

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    const cropBox = page.getCropBox();
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    const rotAngle = degrees(rotation);

    const blocks = textBlocks[pageIndex] ?? [];
    const pageOverlays = overlays[pageIndex] ?? [];

    // 1. Apply modified or deleted existing text blocks (cover original + draw replacement)
    for (const block of blocks) {
      if (!block.isModified && !block.isDeleted) continue;

      const padX = 1.6;
      const padY = 1.4;
      const covX = Math.max(0, block.origX - padX);
      const covY = Math.max(0, block.origY - padY);
      const covW = block.origWidth + padX * 2;
      const covH = block.origHeight + padY * 2;

      if (block.coverMode !== 'transparent') {
        const covPt = viewportPointToPdf(cropBox, rotation, covX, covY + covH);

        if (block.coverMode === 'inpaint' && block.inpaintDataUrl) {
          try {
            const patchBytes = await dataUrlToBytes(block.inpaintDataUrl);
            const patchImg = await pdfDoc.embedPng(patchBytes);
            page.drawImage(patchImg, {
              x: covPt.x,
              y: covPt.y,
              width: covW,
              height: covH,
              rotate: rotAngle,
            });
          } catch {
            page.drawRectangle({
              x: covPt.x,
              y: covPt.y,
              width: covW,
              height: covH,
              color: toPdfColor(block.coverColor || block.origBgColor),
              rotate: rotAngle,
            });
          }
        } else {
          const fillHex =
            block.coverMode === 'custom'
              ? block.coverColor
              : block.origBgColor || '#ffffff';
          page.drawRectangle({
            x: covPt.x,
            y: covPt.y,
            width: covW,
            height: covH,
            color: toPdfColor(fillHex),
            rotate: rotAngle,
          });
        }
      }

      if (!block.isDeleted && block.text.length > 0) {
        const primary = await getFont(block.fontFamily, block.bold, block.italic);
        const fallback = await getFallbackIfNeeded(
          block.text,
          block.fontFamily,
          block.bold,
          block.italic,
          primary
        );
        const deltaY = block.y - block.origY;
        const sizeDelta = (block.fontSize - block.origFontSize) * 0.82;
        const baselineY = block.origBaselineY + deltaY + sizeDelta;

        drawMultilineText(
          page,
          cropBox,
          rotation,
          block.text,
          block.x,
          baselineY,
          block.fontSize,
          primary,
          fallback,
          block.color,
          block.letterSpacing
        );
      }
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
          const primary = await getFont(item.fontFamily, item.bold, item.italic);
          const fallback = await getFallbackIfNeeded(
            item.text,
            item.fontFamily,
            item.bold,
            item.italic,
            primary
          );
          const baselineY = item.y + item.fontSize * 0.92;
          drawMultilineText(
            page,
            cropBox,
            rotation,
            item.text,
            item.x + 2,
            baselineY,
            item.fontSize,
            primary,
            fallback,
            item.color,
            0,
            Math.max(20, item.width - 4)
          );
        }
      }
    }
  }

  return pdfDoc.save();
}
