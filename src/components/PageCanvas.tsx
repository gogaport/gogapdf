import React, { useEffect, useRef, useState } from 'react';
import { ScanText } from 'lucide-react';
import type { PDFDocumentProxy } from '../engine/pdfLoader';
import { renderPageToOffscreenCanvas } from '../engine/pdfLoader';
import { extractTextBlocksFromPage } from '../engine/textGrouping';
import { registerPageCanvas, getPageCanvas } from '../engine/canvasRegistry';
import { sampleBackgroundHex } from '../engine/backgroundPatch';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import type { PageMeta } from '../types/editor';
import { EditableTextLayer } from './EditableTextLayer';
import { OverlayObjects } from './OverlayObjects';
import { FloatingToolbar } from './FloatingToolbar';

interface PageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageMeta: PageMeta;
  onRunOcr: (pageIndex: number) => void;
}

export const PageCanvas: React.FC<PageCanvasProps> = ({
  pdfDoc,
  pageMeta,
  onRunOcr,
}) => {
  const { pageIndex, width, height, isLikelyScan, ocrDone } = pageMeta;

  const locale = useEditorStore((s) => s.locale);
  const zoom = useEditorStore((s) => s.zoom);
  const tool = useEditorStore((s) => s.tool);
  const setTool = useEditorStore((s) => s.setTool);
  const setSelection = useEditorStore((s) => s.setSelection);
  const setEditingId = useEditorStore((s) => s.setEditingId);
  const setActivePageIndex = useEditorStore((s) => s.setActivePageIndex);
  const setPageTextBlocks = useEditorStore((s) => s.setPageTextBlocks);
  const addOverlay = useEditorStore((s) => s.addOverlay);
  const selection = useEditorStore((s) => s.selection);
  const activePageIndex = useEditorStore((s) => s.activePageIndex);
  const ocrState = useEditorStore((s) => s.ocrState);
  const blocks = useEditorStore((s) => s.textBlocks[pageIndex]) ?? [];
  const overlays = useEditorStore((s) => s.overlays[pageIndex]) ?? [];

  const t = getT(locale);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const extractedRef = useRef(false);
  const [rendered, setRendered] = useState(false);

  // Track which page is primarily visible when scrolling multi-page documents
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.45) {
            setActivePageIndex(pageIndex);
          }
        }
      },
      { threshold: [0.45, 0.7] }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageIndex, setActivePageIndex]);

  // Whiteout drag-to-draw state
  const [draftRect, setDraftRect] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const draftStartRef = useRef<{ x: number; y: number } | null>(null);

  // Render visible PDF page onto canvas whenever pdfDoc or zoom changes
  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageIndex + 1);
        if (cancelled) return;

        const canvas = canvasRef.current;
        if (!canvas) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2.2);
        const viewport = page.getViewport({ scale: zoom * dpr });

        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          canvas,
        });
        await renderTask.promise;
        if (cancelled) return;
        setRendered(true);

        // Extract digital text + register clean offscreen sample canvas once per page
        if (!extractedRef.current) {
          extractedRef.current = true;
          const sampleScale = 2.5;
          const sampleCanvas = await renderPageToOffscreenCanvas(page, sampleScale);
          if (cancelled) return;
          registerPageCanvas(pageIndex, sampleCanvas, sampleScale);

          const { blocks: found, isLikelyScan: scan } =
            await extractTextBlocksFromPage(page, pageIndex, sampleCanvas, sampleScale);
          if (!cancelled) {
            setPageTextBlocks(pageIndex, found, scan);
          }
        }
      } catch (err) {
        // Ignore expected PDF.js render cancellation when zooming rapidly
        if (
          err &&
          typeof err === 'object' &&
          'name' in err &&
          (err as { name?: string }).name === 'RenderingCancelledException'
        ) {
          return;
        }
        console.error('Page render error:', err);
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, pageIndex, zoom, setPageTextBlocks]);

  const toPageCoords = (e: React.MouseEvent | React.PointerEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width, (e.clientX - rect.left) / zoom)),
      y: Math.max(0, Math.min(height, (e.clientY - rect.top) / zoom)),
    };
  };

  const handleSurfaceClick = (e: React.MouseEvent<HTMLDivElement>) => {
    setActivePageIndex(pageIndex);

    if (tool === 'text') {
      // Prevent click from bubbling up to <main> which clears selection & editingId
      e.stopPropagation();
      const pt = toPageCoords(e);
      const id = `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      addOverlay({
        id,
        kind: 'text',
        pageIndex,
        x: Math.max(4, Math.min(width - 140, pt.x)),
        y: Math.max(4, Math.min(height - 30, pt.y - 8)),
        width: 170,
        height: 30,
        text: '',
        fontSize: 13,
        fontFamily: 'arial',
        bold: false,
        italic: false,
        underline: false,
        color: '#111827',
        bgColor: null,
      });
      setTool('select');
      // Keep newly created text focused immediately for typing
      setEditingId(id);
      return;
    }

    if (tool === 'select') {
      e.stopPropagation();
      setSelection(null);
      setEditingId(null);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setActivePageIndex(pageIndex);
    if (tool !== 'whiteout') return;

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toPageCoords(e);
    draftStartRef.current = pt;
    setDraftRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool !== 'whiteout' || !draftStartRef.current) return;
    const pt = toPageCoords(e);
    const start = draftStartRef.current;
    setDraftRect({
      x: Math.min(start.x, pt.x),
      y: Math.min(start.y, pt.y),
      w: Math.abs(pt.x - start.x),
      h: Math.abs(pt.y - start.y),
    });
  };

  const handlePointerUp = () => {
    if (tool !== 'whiteout' || !draftStartRef.current) return;
    const rect = draftRect;
    draftStartRef.current = null;
    setDraftRect(null);

    if (!rect) return;
    const finalW = rect.w < 8 ? 110 : rect.w;
    const finalH = rect.h < 8 ? 22 : rect.h;
    const finalX = Math.max(0, Math.min(width - finalW, rect.x));
    const finalY = Math.max(0, Math.min(height - finalH, rect.y));

    const entry = getPageCanvas(pageIndex);
    const autoColor = entry
      ? sampleBackgroundHex(
          entry.canvas,
          entry.scale,
          finalX,
          finalY,
          finalW,
          finalH
        )
      : '#ffffff';

    addOverlay({
      id: `wo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'whiteout',
      pageIndex,
      x: finalX,
      y: finalY,
      width: finalW,
      height: finalH,
      color: autoColor,
    });
    setTool('select');
  };

  const selectedTextBlock =
    selection?.type === 'textBlock' && selection.pageIndex === pageIndex
      ? blocks.find((b) => b.id === selection.id)
      : undefined;

  const selectedOverlay =
    selection?.type === 'overlay' && selection.pageIndex === pageIndex
      ? overlays.find((o) => o.id === selection.id)
      : undefined;

  const isOcrRunningHere =
    ocrState.running && ocrState.pageIndex === pageIndex;

  const ocrPhaseLabel =
    ocrState.phase === 'init'
      ? t.ocrProgressInit
      : ocrState.phase === 'lang'
        ? t.ocrProgressLang
        : t.ocrProgressRun;

  return (
    <div
      ref={containerRef}
      id={`pdf-page-${pageIndex}`}
      className="flex flex-col items-center"
      onMouseEnter={() => setActivePageIndex(pageIndex)}
    >
      {/* Scan detection banner */}
      {isLikelyScan && !ocrDone && !isOcrRunningHere && (
        <div className="mb-3 flex flex-wrap items-center justify-center gap-3 px-3.5 py-2 rounded-md bg-[#fafaf9] dark:bg-[#1b1b1a] border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs">
          <div className="flex items-center gap-2">
            <ScanText className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400 shrink-0" />
            <span>{t.scanBannerText}</span>
          </div>
          <button
            type="button"
            disabled={ocrState.running}
            onClick={() => onRunOcr(pageIndex)}
            className="px-2.5 py-1 rounded-[5px] bg-neutral-900 hover:bg-neutral-800 dark:bg-neutral-100 dark:hover:bg-white text-white dark:text-neutral-900 font-medium transition-colors cursor-pointer disabled:opacity-50"
          >
            {t.scanBannerBtn}
          </button>
        </div>
      )}

      {/* Tool hint strip when placing text or whiteout */}
      {(tool === 'text' || tool === 'whiteout') && pageIndex === activePageIndex && (
        <div className="mb-2 px-2.5 py-1 rounded-md bg-neutral-900/7 dark:bg-white/10 text-neutral-700 dark:text-neutral-200 text-[11px] font-medium">
          {tool === 'text' ? t.clickToPlaceText : t.dragToWhiteout}
        </div>
      )}

      {/* Actual PDF Page Container */}
      <div
        onClick={handleSurfaceClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        style={{
          width: `${width * zoom}px`,
          height: `${height * zoom}px`,
        }}
        className={`relative bg-white shadow-[0_1px_3px_rgba(0,0,0,0.08),0_8px_24px_-6px_rgba(0,0,0,0.12)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.45),0_12px_32px_-8px_rgba(0,0,0,0.6)] ring-1 ring-black/8 dark:ring-white/10 select-none ${
          tool === 'text'
            ? 'cursor-text'
            : tool === 'whiteout'
              ? 'cursor-crosshair'
              : 'cursor-default'
        }`}
      >
        <canvas
          ref={canvasRef}
          style={{
            width: `${width * zoom}px`,
            height: `${height * zoom}px`,
          }}
          className={`block transition-opacity duration-150 ${
            rendered ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Interactive detected text & OCR blocks */}
        <EditableTextLayer
          pageIndex={pageIndex}
          pageWidth={width}
          pageHeight={height}
          scale={zoom}
          blocks={blocks}
        />

        {/* User overlays: whiteout, images, signatures, new text */}
        <OverlayObjects
          pageIndex={pageIndex}
          pageWidth={width}
          pageHeight={height}
          scale={zoom}
          items={overlays}
        />

        {/* Whiteout live drawing preview */}
        {draftRect && (
          <div
            style={{
              position: 'absolute',
              left: `${draftRect.x * zoom}px`,
              top: `${draftRect.y * zoom}px`,
              width: `${draftRect.w * zoom}px`,
              height: `${draftRect.h * zoom}px`,
            }}
            className="pointer-events-none border border-dashed border-[#0969da] bg-[#0969da]/12 z-30"
          />
        )}

        {/* Contextual Floating Formatting Toolbar */}
        <FloatingToolbar
          pageIndex={pageIndex}
          pageWidth={width}
          scale={zoom}
          selectedTextBlock={selectedTextBlock}
          selectedOverlay={selectedOverlay}
        />

        {/* OCR Progress Overlay */}
        {isOcrRunningHere && (
          <div className="absolute inset-0 z-40 bg-white/80 dark:bg-[#121211]/80 flex flex-col items-center justify-center p-6">
            <div className="w-full max-w-[260px] rounded-lg bg-white dark:bg-[#1b1b1a] border border-neutral-200 dark:border-neutral-700 shadow-md p-4">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-neutral-800 dark:text-neutral-200 truncate">
                  {ocrPhaseLabel}
                </span>
                <span className="font-mono text-[11px] text-neutral-400 tabular-nums shrink-0">
                  {Math.round(ocrState.progress * 100)}%
                </span>
              </div>
              <div className="mt-2.5 h-1 w-full rounded-full bg-neutral-200 dark:bg-neutral-800 overflow-hidden">
                <div
                  className="h-full bg-neutral-900 dark:bg-neutral-100 transition-all duration-200 rounded-full"
                  style={{ width: `${Math.max(8, Math.round(ocrState.progress * 100))}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Subtle page number caption */}
      <div className="mt-2 text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-500 select-none">
        {t.page} {pageIndex + 1}
      </div>
    </div>
  );
};
