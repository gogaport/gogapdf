export interface PageRangeResult {
  /** 0-based page indices in requested order, deduplicated */
  pages: number[];
  error?: 'empty' | 'syntax' | 'out_of_bounds';
}

/**
 * Parse a 1-indexed human page range expression such as "1-3, 5, 8-10"
 * into deduplicated 0-indexed page numbers validated against `totalPages`.
 */
export function parsePageRange(input: string, totalPages: number): PageRangeResult {
  if (totalPages <= 0) {
    return { pages: [], error: 'out_of_bounds' };
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return { pages: [], error: 'empty' };
  }

  const parts = trimmed
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (parts.length === 0) {
    return { pages: [], error: 'empty' };
  }

  const result: number[] = [];
  const seen = new Set<number>();

  for (const part of parts) {
    const dashMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (dashMatch) {
      const start = Number(dashMatch[1]);
      const end = Number(dashMatch[2]);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 1 ||
        end < 1 ||
        start > totalPages ||
        end > totalPages
      ) {
        return { pages: [], error: 'out_of_bounds' };
      }
      const step = start <= end ? 1 : -1;
      for (let p = start; step > 0 ? p <= end : p >= end; p += step) {
        const idx = p - 1;
        if (!seen.has(idx)) {
          seen.add(idx);
          result.push(idx);
        }
      }
      continue;
    }

    const singleMatch = /^(\d+)$/.exec(part);
    if (singleMatch) {
      const p = Number(singleMatch[1]);
      if (!Number.isInteger(p) || p < 1 || p > totalPages) {
        return { pages: [], error: 'out_of_bounds' };
      }
      const idx = p - 1;
      if (!seen.has(idx)) {
        seen.add(idx);
        result.push(idx);
      }
      continue;
    }

    return { pages: [], error: 'syntax' };
  }

  if (result.length === 0) {
    return { pages: [], error: 'empty' };
  }

  return { pages: result };
}

/**
 * Format 0-based page indices into a compact 1-based range string like "1-3, 5".
 */
export function formatPageRange(indices: number[]): string {
  if (indices.length === 0) return '';
  const uniqueSorted = Array.from(new Set(indices)).sort((a, b) => a - b);
  const parts: string[] = [];
  let start = uniqueSorted[0];
  let prev = uniqueSorted[0];

  for (let i = 1; i < uniqueSorted.length; i++) {
    const cur = uniqueSorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
      start = cur;
      prev = cur;
    }
  }
  parts.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
  return parts.join(', ');
}

/**
 * Remap a page-indexed record (e.g. textBlocks or overlays) according to `newOrder`,
 * where `newOrder[newIdx] = oldIdx` (or `-1` for newly inserted blank/merged pages).
 */
export function remapPageRecord<T>(
  record: Record<number, T[]>,
  newOrder: number[],
  updatePageIndex: (item: T, newPageIndex: number) => T
): Record<number, T[]> {
  const next: Record<number, T[]> = {};
  for (let newIdx = 0; newIdx < newOrder.length; newIdx++) {
    const oldIdx = newOrder[newIdx];
    if (oldIdx < 0) continue;
    const list = record[oldIdx];
    if (list && list.length > 0) {
      next[newIdx] = list.map((item) => updatePageIndex(item, newIdx));
    }
  }
  return next;
}

/**
 * Transform an axis-aligned box in unscaled viewport coordinates (top-left origin)
 * when the page of size `(pageWidth, pageHeight)` is rotated by +90° (CW) or -90° (CCW).
 */
export function rotateBoxCoords(
  box: { x: number; y: number; width: number; height: number },
  pageWidth: number,
  pageHeight: number,
  deltaDegrees: 90 | -90
): { x: number; y: number; width: number; height: number } {
  if (deltaDegrees === 90) {
    // 90° clockwise: (x, y) -> (H - y, x), new page dimensions (H, W)
    const nx = Math.max(0, pageHeight - (box.y + box.height));
    const ny = Math.max(0, box.x);
    return {
      x: nx,
      y: ny,
      width: box.height,
      height: box.width,
    };
  }
  // 90° counter-clockwise: (x, y) -> (y, W - x), new page dimensions (H, W)
  const nx = Math.max(0, box.y);
  const ny = Math.max(0, pageWidth - (box.x + box.width));
  return {
    x: nx,
    y: ny,
    width: box.height,
    height: box.width,
  };
}
