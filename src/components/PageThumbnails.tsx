import React, { useEffect, useRef } from 'react';
import type { PDFDocumentProxy } from '../engine/pdfLoader';
import { useEditorStore } from '../store/editorStore';

interface PageThumbnailsProps {
  pdfDoc: PDFDocumentProxy;
}

const ThumbnailItem: React.FC<{
  pdfDoc: PDFDocumentProxy;
  pageIndex: number;
  active: boolean;
  hasEdits: boolean;
  onSelect: () => void;
}> = ({ pdfDoc, pageIndex, active, hasEdits, onSelect }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageIndex + 1);
        if (cancelled) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const baseVp = page.getViewport({ scale: 1 });
        const thumbScale = 140 / Math.max(1, baseVp.width);
        const vp = page.getViewport({ scale: thumbScale });
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        task = page.render({ canvasContext: ctx, viewport: vp, canvas });
        await task.promise;
      } catch {
        // ignore cancellation
      }
    })();

    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageIndex]);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`group w-full flex flex-col items-center gap-1.5 p-2 rounded-xl transition-all cursor-pointer ${
        active
          ? 'bg-blue-50 dark:bg-blue-950/50 ring-1.5 ring-blue-500'
          : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/70'
      }`}
    >
      <div className="relative bg-white rounded shadow-xs ring-1 ring-black/8 overflow-hidden w-[112px]">
        <canvas ref={canvasRef} className="w-full h-auto block" />
        {hasEdits && (
          <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-blue-600 ring-2 ring-white" />
        )}
      </div>
      <span
        className={`text-[11px] font-medium tabular-nums ${
          active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-500'
        }`}
      >
        {pageIndex + 1}
      </span>
    </button>
  );
};

export const PageThumbnails: React.FC<PageThumbnailsProps> = ({ pdfDoc }) => {
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen);
  const pages = useEditorStore((s) => s.pages);
  const activePageIndex = useEditorStore((s) => s.activePageIndex);
  const setActivePageIndex = useEditorStore((s) => s.setActivePageIndex);
  const textBlocks = useEditorStore((s) => s.textBlocks);
  const overlays = useEditorStore((s) => s.overlays);

  if (!sidebarOpen) return null;

  const scrollToPage = (idx: number) => {
    setActivePageIndex(idx);
    const el = document.getElementById(`pdf-page-${idx}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <aside className="w-40 shrink-0 border-r border-zinc-200/90 dark:border-zinc-800/90 bg-white/80 dark:bg-zinc-950/80 overflow-y-auto p-3 flex flex-col gap-2 select-none">
      {pages.map((p) => {
        const blocks = textBlocks[p.pageIndex] ?? [];
        const ovs = overlays[p.pageIndex] ?? [];
        const hasEdits =
          ovs.length > 0 || blocks.some((b) => b.isModified || b.isDeleted);
        return (
          <ThumbnailItem
            key={p.pageIndex}
            pdfDoc={pdfDoc}
            pageIndex={p.pageIndex}
            active={activePageIndex === p.pageIndex}
            hasEdits={hasEdits}
            onSelect={() => scrollToPage(p.pageIndex)}
          />
        );
      })}
    </aside>
  );
};
