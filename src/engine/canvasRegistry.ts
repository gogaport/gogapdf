/**
 * Stores references to each page's high-resolution original (unmodified) rendered canvas
 * so pixel color sampling, whiteout auto-matching, and scan background inpainting
 * always sample clean original PDF pixels without any UI overlays.
 */

export interface PageCanvasEntry {
  canvas: HTMLCanvasElement;
  scale: number;
}

const registry = new Map<number, PageCanvasEntry>();

export function registerPageCanvas(
  pageIndex: number,
  canvas: HTMLCanvasElement,
  scale: number
) {
  registry.set(pageIndex, { canvas, scale });
}

export function getPageCanvas(pageIndex: number): PageCanvasEntry | undefined {
  return registry.get(pageIndex);
}

export function clearPageCanvases() {
  registry.clear();
}
