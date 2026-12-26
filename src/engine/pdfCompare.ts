import type { PDFDocumentProxy } from './pdfLoader';

interface TextChunk {
  str: string;
  x: number;
  y: number;
  height: number;
}

/**
 * Extract cleanly reading-ordered text for every page of a PDFDocumentProxy.
 */
export async function extractAllPagesText(pdfDoc: PDFDocumentProxy): Promise<string[]> {
  const result: string[] = [];

  for (let i = 0; i < pdfDoc.numPages; i++) {
    const page = await pdfDoc.getPage(i + 1);
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();

    const chunks: TextChunk[] = [];
    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const str = raw.str;
      if (!str || !str.trim()) continue;
      const tx = raw.transform;
      // Convert PDF user coordinates into top-down viewport coordinates roughly via transform
      const x = tx[4];
      const y = vp.height - tx[5];
      const height = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.abs(tx[0]) || 10);
      chunks.push({ str, x, y, height });
    }

    // Sort into reading lines (group by vertical tolerance, then left-to-right)
    chunks.sort((a, b) => {
      const tol = Math.min(a.height, b.height) * 0.55;
      if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
      return a.x - b.x;
    });

    const lines: string[] = [];
    let currentLine: string[] = [];
    let lastY: number | null = null;
    let lastH = 12;

    for (const c of chunks) {
      if (lastY !== null && Math.abs(c.y - lastY) > Math.max(5, lastH * 0.65)) {
        lines.push(currentLine.join(' '));
        currentLine = [];
      }
      currentLine.push(c.str.trim());
      lastY = c.y;
      lastH = c.height;
    }
    if (currentLine.length > 0) {
      lines.push(currentLine.join(' '));
    }

    result.push(lines.join('\n'));
  }

  return result;
}

export interface VisualPageDiffResult {
  canvasA: HTMLCanvasElement;
  canvasB: HTMLCanvasElement;
  diffCanvas: HTMLCanvasElement;
  changedPercent: number;
  changedPixels: number;
  totalPixels: number;
  missingInA: boolean;
  missingInB: boolean;
}

async function renderPageWhiteBg(
  pdfDoc: PDFDocumentProxy,
  pageIndex: number,
  scale: number
): Promise<HTMLCanvasElement> {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
  return canvas;
}

function padCanvasToSize(
  src: HTMLCanvasElement | null,
  width: number,
  height: number
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  if (src) {
    ctx.drawImage(src, 0, 0);
  }
  return c;
}

/**
 * Render corresponding pages of PDF A and PDF B onto aligned canvases and compute
 * an overlay visual pixel diff highlighting changed pixels in vivid magenta/red.
 */
export async function renderVisualDiffPage(
  docA: PDFDocumentProxy,
  docB: PDFDocumentProxy,
  pageIndex: number,
  scale = 1.4,
  pixelThreshold = 24
): Promise<VisualPageDiffResult> {
  const hasA = pageIndex < docA.numPages;
  const hasB = pageIndex < docB.numPages;

  const rawA = hasA ? await renderPageWhiteBg(docA, pageIndex, scale) : null;
  const rawB = hasB ? await renderPageWhiteBg(docB, pageIndex, scale) : null;

  const width = Math.max(rawA?.width ?? 1, rawB?.width ?? 1);
  const height = Math.max(rawA?.height ?? 1, rawB?.height ?? 1);

  const canvasA = padCanvasToSize(rawA, width, height);
  const canvasB = padCanvasToSize(rawB, width, height);

  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = width;
  diffCanvas.height = height;

  const ctxA = canvasA.getContext('2d', { willReadFrequently: true })!;
  const ctxB = canvasB.getContext('2d', { willReadFrequently: true })!;
  const ctxDiff = diffCanvas.getContext('2d')!;

  const dataA = ctxA.getImageData(0, 0, width, height).data;
  const dataB = ctxB.getImageData(0, 0, width, height).data;
  const outImg = ctxDiff.createImageData(width, height);
  const out = outImg.data;

  const totalPixels = width * height;
  let changedPixels = 0;

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const rA = dataA[idx];
    const gA = dataA[idx + 1];
    const bA = dataA[idx + 2];

    const rB = dataB[idx];
    const gB = dataB[idx + 1];
    const bB = dataB[idx + 2];

    const dr = Math.abs(rA - rB);
    const dg = Math.abs(gA - gB);
    const db = Math.abs(bA - bB);
    const maxDiff = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;

    if (maxDiff > pixelThreshold) {
      changedPixels++;
      const lumA = 0.299 * rA + 0.587 * gA + 0.114 * bA;
      const lumB = 0.299 * rB + 0.587 * gB + 0.114 * bB;
      if (lumA + 12 < lumB) {
        // Ink present in A, removed in B -> vivid red
        out[idx] = 225;
        out[idx + 1] = 29;
        out[idx + 2] = 72;
        out[idx + 3] = 255;
      } else {
        // Ink added or altered in B -> vivid magenta
        out[idx] = 217;
        out[idx + 1] = 70;
        out[idx + 2] = 239;
        out[idx + 3] = 255;
      }
    } else {
      // Soft faded neutral preview of unchanged content so changes pop clearly
      const gray = Math.round(0.299 * rB + 0.587 * gB + 0.114 * bB);
      const faded = Math.round(255 - (255 - gray) * 0.28);
      out[idx] = faded;
      out[idx + 1] = faded;
      out[idx + 2] = faded;
      out[idx + 3] = 255;
    }
  }

  ctxDiff.putImageData(outImg, 0, 0);

  const changedPercent =
    totalPixels > 0 ? Math.round((changedPixels / totalPixels) * 10000) / 100 : 0;

  return {
    canvasA,
    canvasB,
    diffCanvas,
    changedPercent,
    changedPixels,
    totalPixels,
    missingInA: !hasA,
    missingInB: !hasB,
  };
}
