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
      className={`group w-full flex flex-col items-center gap-1.5 p-2 rounded-md transition-colors cursor-pointer ${
        active
          ? 'bg-neutral-200/75 dark:bg-neutral-800/90'
          : 'hover:bg-neutral-200/45 dark:hover:bg-neutral-800/50'
      }`}
    >
      <div
        className={`relative bg-white rounded-[3px] shadow-2xs overflow-hidden w-[104px] ${
          active
            ? 'ring-2 ring-neutral-900 dark:ring-neutral-200'
            : 'ring-1 ring-black/10 dark:ring-white/10'
        }`}
      >
        <canvas ref={canvasRef} className="w-full h-auto block" />
        {hasEdits && (
          <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#0969da] ring-2 ring-white" />
        )}
      </div>
      <span
        className={`text-[11px] font-mono tabular-nums ${
          active
            ? 'text-neutral-900 dark:text-neutral-100 font-medium'
            : 'text-neutral-500 dark:text-neutral-400'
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
    <aside className="w-36 shrink-0 border-r border-neutral-200 dark:border-neutral-800 bg-[#f5f5f3] dark:bg-[#151514] overflow-y-auto p-2.5 flex flex-col gap-1.5 select-none">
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
