import type { PDFPageProxy } from './pdfLoader';
import { renderPageToOffscreenCanvas } from './pdfLoader';
import type { TextBlock } from '../types/editor';
import {
  createInpaintPatch,
  detectUnderline,
  isVisuallyBold,
  measureVisualBoldness,
  sampleBoxColors,
  type VisualBoldMetrics,
} from './backgroundPatch';
import {
  calibrateFontAndSpacing,
  ensureBrowserFontLoaded,
} from './fontManager';

import { groupBlocksIntoParagraphs } from './textGrouping';

export interface OcrProgressEvent {
  phase: 'init' | 'lang' | 'recognize';
  progress: number; // 0..1
}

/**
 * Lazy-loaded client-side OCR using Tesseract.js (WASM, rus + eng).
 * Works cleanly on static GitHub Pages without requiring COOP/COEP headers.
 * Also runs visual stroke-thickness analysis so bold headings in scans stay bold!
 */
export async function runOcrOnPage(
  page: PDFPageProxy,
  pageIndex: number,
  onProgress?: (ev: OcrProgressEvent) => void
): Promise<TextBlock[]> {
  onProgress?.({ phase: 'init', progress: 0.05 });

  const baseViewport = page.getViewport({ scale: 1 });
  const maxDim = Math.max(baseViewport.width, baseViewport.height);
  const ocrScale = Math.min(2.6, Math.max(1.8, 2200 / Math.max(1, maxDim)));

  const canvas = await renderPageToOffscreenCanvas(page, ocrScale);

  const Tesseract = await import('tesseract.js');

  const worker = await Tesseract.createWorker(['rus', 'eng'], Tesseract.OEM.LSTM_ONLY, {
    logger: (m) => {
      if (!onProgress) return;
      const st = (m.status || '').toLowerCase();
      if (st.includes('loading tesseract') || st.includes('initializing tesseract')) {
        onProgress({ phase: 'init', progress: Math.max(0.05, m.progress * 0.25) });
      } else if (st.includes('loading language') || st.includes('initializing api')) {
        onProgress({ phase: 'lang', progress: 0.25 + m.progress * 0.35 });
      } else if (st.includes('recognizing text')) {
        onProgress({ phase: 'recognize', progress: 0.6 + m.progress * 0.4 });
      }
    },
  });

  try {
    const result = await worker.recognize(canvas, {}, { blocks: true, text: true });
    const blocksData = result.data.blocks ?? [];

    // Ensure browser sans fonts are ready for metric matching
    await Promise.all([
      ensureBrowserFontLoaded('arial', false, false),
      ensureBrowserFontLoaded('arial', true, false),
      ensureBrowserFontLoaded('modern', false, false),
      ensureBrowserFontLoaded('modern', true, false),
    ]);

    interface RawOcrLine {
      text: string;
      x: number;
      y: number;
      width: number;
      height: number;
      baselineY: number;
      fontSize: number;
      textColor: string;
      bgColor: string;
      inpaintDataUrl?: string;
      visual: VisualBoldMetrics;
      underline: boolean;
      underlineOffset?: number;
      underlineThickness?: number;
    }

    const rawLines: RawOcrLine[] = [];

    for (const block of blocksData) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          const text = (line.text || '').replace(/\s+/g, ' ').trim();
          if (!text || text.length < 1) continue;
          if (line.confidence < 32 && text.length < 3) continue;

          const { x0, y0, x1, y1 } = line.bbox;
          const x = x0 / ocrScale;
          const y = y0 / ocrScale;
          const width = Math.max(8, (x1 - x0) / ocrScale);
          const height = Math.max(7, (y1 - y0) / ocrScale);

          if (height > baseViewport.height * 0.35) continue;

          const baselineY = line.baseline?.has_baseline
            ? (line.baseline.y0 + line.baseline.y1) / 2 / ocrScale
            : y + height * 0.82;

          const rawFs =
            line.rowAttributes?.row_height && line.rowAttributes.row_height > 4
              ? (line.rowAttributes.row_height / ocrScale) * 0.9
              : height * 0.82;
          const fontSize = Math.max(6, Math.min(72, Math.round(rawFs * 2) / 2));

          const colors = sampleBoxColors(canvas, ocrScale, x, y, width, height);
          const visual = measureVisualBoldness(
            canvas,
            ocrScale,
            x,
            y,
            width,
            height,
            fontSize,
            colors.bgColor,
            colors.textColor
          );
          const ul = detectUnderline(
            canvas,
            ocrScale,
            x,
            baselineY,
            width,
            fontSize,
            0,
            colors.bgColor,
            colors.textColor,
            1,
            0,
            0,
            1
          );
          const inpaintDataUrl = createInpaintPatch(canvas, ocrScale, x, y, width, height);

          rawLines.push({
            text,
            x,
            y,
            width,
            height,
            baselineY,
            fontSize,
            textColor: colors.textColor,
            bgColor: colors.bgColor,
            inpaintDataUrl,
            visual,
            underline: ul.underlined,
            underlineOffset: ul.underlined ? ul.offset : undefined,
            underlineThickness: ul.underlined ? ul.thickness : undefined,
          });
        }
      }
    }

    // Compute baseline stem width across detected OCR lines on this page
    const stems = rawLines
      .filter((l) => l.visual.samples >= 8 && l.visual.stemRatio > 0.05)
      .map((l) => l.visual.stemRatio)
      .sort((a, b) => a - b);
    const pageBaselineStem =
      stems.length >= 2 ? stems[Math.floor(stems.length * 0.3)] : undefined;

    const extracted: TextBlock[] = rawLines.map((l, idx) => {
      const detectedBold = isVisuallyBold(l.visual, pageBaselineStem);
      const calibrated = calibrateFontAndSpacing(
        l.text,
        l.width,
        l.fontSize,
        'modern',
        'unknown',
        detectedBold,
        false
      );

      return {
        id: `ocr-p${pageIndex}-${idx}-${Math.round(l.x)}-${Math.round(l.y)}`,
        pageIndex,
        source: 'ocr',
        origX: l.x,
        origY: l.y,
        origWidth: l.width,
        origHeight: l.height,
        origBaselineX: l.x,
        origBaselineY: l.baselineY,
        origCoverRects: [
          {
            x: Math.max(0, l.x - 0.5),
            y: Math.max(0, l.y - 0.35),
            width: l.width + 1.0,
            height: l.height + 0.7,
          },
        ],
        rotation: 0,
        origText: l.text,
        origFontSize: l.fontSize,
        origFontFamily: calibrated.fontFamily,
        origFontWeight: detectedBold ? 700 : 400,
        origBold: detectedBold,
        origItalic: false,
        origUnderline: l.underline,
        underlineOffset: l.underlineOffset,
        underlineThickness: l.underlineThickness,
        origColor: l.textColor,
        origBgColor: l.bgColor,
        origLetterSpacing: calibrated.letterSpacing,
        isTexturedBg: true,
        text: l.text,
        x: l.x,
        y: l.y,
        width: l.width,
        height: l.height,
        fontSize: l.fontSize,
        fontFamily: calibrated.fontFamily,
        fontWeight: detectedBold ? 700 : 400,
        bold: detectedBold,
        italic: false,
        underline: l.underline,
        color: l.textColor,
        letterSpacing: calibrated.letterSpacing,
        coverMode: l.inpaintDataUrl ? 'inpaint' : 'auto-solid',
        coverColor: l.bgColor,
        inpaintDataUrl: l.inpaintDataUrl,
        isModified: false,
        isDeleted: false,
      };
    });

    const grouped = groupBlocksIntoParagraphs(extracted, canvas, ocrScale);
    onProgress?.({ phase: 'recognize', progress: 1 });
    return grouped;
  } finally {
    await worker.terminate();
  }
}
