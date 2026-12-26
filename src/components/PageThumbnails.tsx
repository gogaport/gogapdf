import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  FilePlus2,
  GripVertical,
  RotateCcw,
  RotateCw,
  Scissors,
  Trash2,
} from 'lucide-react';
import type { PDFDocumentProxy } from '../engine/pdfLoader';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';

interface PageThumbnailsProps {
  pdfDoc: PDFDocumentProxy;
  busy?: boolean;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRotate: (pageIndex: number, delta: 90 | -90) => void;
  onDelete: (pageIndex: number) => void;
  onMergeFiles: (files: File[]) => void;
  onOpenSplit: () => void;
}

const ThumbnailItem: React.FC<{
  pdfDoc: PDFDocumentProxy;
  pageIndex: number;
  totalPages: number;
  rotation: number;
  active: boolean;
  hasEdits: boolean;
  busy: boolean;
  isDragging: boolean;
  dropPosition: 'before' | 'after' | null;
  onSelect: () => void;
  onRotate: (delta: 90 | -90) => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
  onDragStart: () => void;
  onDragOver: (pos: 'before' | 'after') => void;
  onDrop: () => void;
  onDragEnd: () => void;
}> = ({
  pdfDoc,
  pageIndex,
  totalPages,
  rotation,
  active,
  hasEdits,
  busy,
  isDragging,
  dropPosition,
  onSelect,
  onRotate,
  onMove,
  onDelete,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const t = getT(locale);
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
        const thumbScale = 148 / Math.max(1, baseVp.width);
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
  }, [pdfDoc, pageIndex, rotation]);

  return (
    <div
      draggable={!busy && totalPages > 1}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(pageIndex));
        onDragStart();
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = e.currentTarget.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        onDragOver(e.clientY < midY ? 'before' : 'after');
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        onDrop();
      }}
      onDragEnd={onDragEnd}
      className={`relative group rounded-md p-2 transition-colors ${
        active
          ? 'bg-zinc-200/75 dark:bg-[#18181c]'
          : 'hover:bg-zinc-200/45 dark:hover:bg-[#18181c]/70'
      } ${isDragging ? 'opacity-40' : ''}`}
    >
      {/* Drag drop indicator line */}
      {dropPosition === 'before' && (
        <div className="absolute -top-1 left-2 right-2 h-0.5 rounded-full bg-[#3b82f6] dark:bg-[#60a5fa] z-20 pointer-events-none" />
      )}
      {dropPosition === 'after' && (
        <div className="absolute -bottom-1 left-2 right-2 h-0.5 rounded-full bg-[#3b82f6] dark:bg-[#60a5fa] z-20 pointer-events-none" />
      )}

      <div
        role="button"
        tabIndex={0}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
          }
        }}
        className="w-full flex flex-col items-center gap-1.5 cursor-pointer outline-none"
      >
        <div
          className={`relative bg-white rounded-[3px] shadow-2xs overflow-hidden w-[112px] ${
            active
              ? 'ring-2 ring-zinc-900 dark:ring-[#60a5fa]'
              : 'ring-1 ring-black/10 dark:ring-[#27272a]'
          }`}
        >
          <canvas ref={canvasRef} className="w-full h-auto block" />
          {hasEdits && (
            <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#3b82f6] dark:bg-[#60a5fa] ring-2 ring-white" />
          )}
          {totalPages > 1 && (
            <span className="opacity-0 group-hover:opacity-100 transition-opacity absolute top-1 left-1 p-0.5 rounded bg-black/50 text-white cursor-grab">
              <GripVertical className="w-3 h-3" />
            </span>
          )}
        </div>

        {/* Page number + quick hover action bar */}
        <div className="w-full flex items-center justify-between gap-1 px-0.5">
          <span
            className={`text-[11px] font-mono tabular-nums ${
              active
                ? 'text-zinc-900 dark:text-[#fafafa] font-medium'
                : 'text-zinc-500 dark:text-[#71717a]'
            }`}
          >
            {pageIndex + 1}
          </span>

          <div
            className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => onRotate(-90)}
              title={t.pageRotateCcw}
              aria-label={t.pageRotateCcw}
              className="p-1 rounded text-zinc-500 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-300/60 dark:hover:bg-[#27272a] disabled:opacity-30 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRotate(90)}
              title={t.pageRotateCw}
              aria-label={t.pageRotateCw}
              className="p-1 rounded text-zinc-500 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-300/60 dark:hover:bg-[#27272a] disabled:opacity-30 cursor-pointer"
            >
              <RotateCw className="w-3 h-3" />
            </button>
            {totalPages > 1 && (
              <>
                <button
                  type="button"
                  disabled={busy || pageIndex === 0}
                  onClick={() => onMove(-1)}
                  title={t.pageMoveUp}
                  aria-label={t.pageMoveUp}
                  className="p-1 rounded text-zinc-500 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-300/60 dark:hover:bg-[#27272a] disabled:opacity-25 cursor-pointer"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={busy || pageIndex === totalPages - 1}
                  onClick={() => onMove(1)}
                  title={t.pageMoveDown}
                  aria-label={t.pageMoveDown}
                  className="p-1 rounded text-zinc-500 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-300/60 dark:hover:bg-[#27272a] disabled:opacity-25 cursor-pointer"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onDelete}
                  title={t.pageDelete}
                  aria-label={t.pageDelete}
                  className="p-1 rounded text-zinc-500 dark:text-[#a1a1aa] hover:text-red-600 dark:hover:text-red-400 hover:bg-red-100/70 dark:hover:bg-red-950/40 disabled:opacity-30 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export const PageThumbnails: React.FC<PageThumbnailsProps> = ({
  pdfDoc,
  busy = false,
  onReorder,
  onRotate,
  onDelete,
  onMergeFiles,
  onOpenSplit,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen);
  const pages = useEditorStore((s) => s.pages);
  const activePageIndex = useEditorStore((s) => s.activePageIndex);
  const setActivePageIndex = useEditorStore((s) => s.setActivePageIndex);
  const textBlocks = useEditorStore((s) => s.textBlocks);
  const overlays = useEditorStore((s) => s.overlays);
  const t = getT(locale);

  const mergeInputRef = useRef<HTMLInputElement>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    index: number;
    pos: 'before' | 'after';
  } | null>(null);

  if (!sidebarOpen) return null;

  const scrollToPage = (idx: number) => {
    setActivePageIndex(idx);
    const el = document.getElementById(`pdf-page-${idx}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const commitDrop = () => {
    if (dragFrom === null || !dropTarget) {
      setDragFrom(null);
      setDropTarget(null);
      return;
    }
    let toIdx = dropTarget.pos === 'before' ? dropTarget.index : dropTarget.index + 1;
    if (dragFrom < toIdx) toIdx--;
    if (toIdx !== dragFrom && toIdx >= 0 && toIdx < pages.length) {
      onReorder(dragFrom, toIdx);
    }
    setDragFrom(null);
    setDropTarget(null);
  };

  return (
    <aside className="w-44 shrink-0 border-r border-zinc-200 dark:border-[#27272a] bg-[#fafafa] dark:bg-[#121215] flex flex-col select-none">
      {/* Page Manager Header Bar */}
      <div className="px-2.5 py-2 border-b border-zinc-200 dark:border-[#27272a] space-y-2 shrink-0">
        <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-[#a1a1aa]">
          <span>{t.pagesTitle}</span>
          <span className="font-mono tabular-nums">{pages.length}</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => mergeInputRef.current?.click()}
            title={t.mergePdfTitle}
            className="inline-flex items-center justify-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#18181c] hover:bg-zinc-100 dark:hover:bg-[#27272a] text-[11px] font-medium text-zinc-700 dark:text-[#e4e4e7] cursor-pointer disabled:opacity-40 transition-colors"
          >
            <FilePlus2 className="w-3 h-3 shrink-0" />
            <span className="truncate">{t.mergePdfBtn}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onOpenSplit}
            title={t.splitPdfTitle}
            className="inline-flex items-center justify-center gap-1 px-2 py-1 rounded border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#18181c] hover:bg-zinc-100 dark:hover:bg-[#27272a] text-[11px] font-medium text-zinc-700 dark:text-[#e4e4e7] cursor-pointer disabled:opacity-40 transition-colors"
          >
            <Scissors className="w-3 h-3 shrink-0" />
            <span className="truncate">{t.splitPdfBtn}</span>
          </button>
        </div>
        <input
          ref={mergeInputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            if (list.length > 0) onMergeFiles(list);
            e.target.value = '';
          }}
        />
      </div>

      {/* Thumbnails List */}
      <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1.5">
        {pages.map((p) => {
          const blocks = textBlocks[p.pageIndex] ?? [];
          const ovs = overlays[p.pageIndex] ?? [];
          const hasEdits =
            ovs.length > 0 || blocks.some((b) => b.isModified || b.isDeleted);
          return (
            <ThumbnailItem
              key={`${p.pageIndex}-${p.rotation}`}
              pdfDoc={pdfDoc}
              pageIndex={p.pageIndex}
              totalPages={pages.length}
              rotation={p.rotation}
              active={activePageIndex === p.pageIndex}
              hasEdits={hasEdits}
              busy={busy}
              isDragging={dragFrom === p.pageIndex}
              dropPosition={
                dropTarget && dropTarget.index === p.pageIndex ? dropTarget.pos : null
              }
              onSelect={() => scrollToPage(p.pageIndex)}
              onRotate={(delta) => onRotate(p.pageIndex, delta)}
              onMove={(delta) => onReorder(p.pageIndex, p.pageIndex + delta)}
              onDelete={() => onDelete(p.pageIndex)}
              onDragStart={() => setDragFrom(p.pageIndex)}
              onDragOver={(pos) => setDropTarget({ index: p.pageIndex, pos })}
              onDrop={commitDrop}
              onDragEnd={() => {
                setDragFrom(null);
                setDropTarget(null);
              }}
            />
          );
        })}
      </div>

      {pages.length > 1 && (
        <div className="px-2.5 py-1.5 border-t border-zinc-200 dark:border-[#27272a] text-[10px] text-center text-zinc-400 dark:text-[#71717a] shrink-0">
          {t.pageDragHint}
        </div>
      )}
    </aside>
  );
};
