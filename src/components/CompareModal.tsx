import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Columns2,
  FileDiff,
  FileText,
  Hash,
  Layers,
  Upload,
  X,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import {
  loadBytesAsPdf,
  loadFileAsPdf,
  type PDFDocumentProxy,
} from '../engine/pdfLoader';
import { exportEditedPdf } from '../engine/pdfExporter';
import { diffPagesText, type PageTextDiff } from '../engine/textDiff';
import {
  extractAllPagesText,
  renderVisualDiffPage,
  type VisualPageDiffResult,
} from '../engine/pdfCompare';

interface CompareModalProps {
  open: boolean;
  currentPdfDoc: PDFDocumentProxy | null;
  onClose: () => void;
  onJumpToEditorPage?: (pageIndex: number) => void;
}

interface LoadedSide {
  name: string;
  doc: PDFDocumentProxy;
  isOwned: boolean; // destroy when replaced/closed
}

interface VisualSnapshot {
  urlA: string;
  urlB: string;
  urlDiff: string;
  changedPercent: number;
  missingInA: boolean;
  missingInB: boolean;
}

export const CompareModal: React.FC<CompareModalProps> = ({
  open,
  currentPdfDoc,
  onClose,
  onJumpToEditorPage,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const currentFileName = useEditorStore((s) => s.fileName);
  const addToast = useEditorStore((s) => s.addToast);
  const t = getT(locale);

  const [sideA, setSideA] = useState<LoadedSide | null>(null);
  const [sideB, setSideB] = useState<LoadedSide | null>(null);
  const [tab, setTab] = useState<'text' | 'visual'>('text');
  const [visualMode, setVisualMode] = useState<'overlay' | 'side-by-side'>('overlay');
  const [activePage, setActivePage] = useState(0);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [textDiffs, setTextDiffs] = useState<PageTextDiff[]>([]);
  const [visualCache, setVisualCache] = useState<Record<number, VisualSnapshot>>({});
  const [isRenderingVisual, setIsRenderingVisual] = useState(false);

  const inputARef = useRef<HTMLInputElement>(null);
  const inputBRef = useRef<HTMLInputElement>(null);
  const ownedDocsRef = useRef<Set<PDFDocumentProxy>>(new Set());

  const trackOwned = (doc: PDFDocumentProxy) => {
    ownedDocsRef.current.add(doc);
  };

  const cleanupOwned = () => {
    for (const d of ownedDocsRef.current) {
      d.destroy().catch(() => {});
    }
    ownedDocsRef.current.clear();
  };

  // Pre-populate Side A with the currently open editor PDF (including edits if any)
  useEffect(() => {
    if (!open) {
      cleanupOwned();
      setSideA(null);
      setSideB(null);
      setTextDiffs([]);
      setVisualCache({});
      setActivePage(0);
      return;
    }

    let cancelled = false;
    (async () => {
      if (!currentPdfDoc || !currentFileName) return;
      const state = useEditorStore.getState();
      if (state.getEditsCount() > 0 && state.rawPdfBytes) {
        try {
          const editedBytes = await exportEditedPdf({
            rawPdfBytes: state.rawPdfBytes,
            textBlocks: state.textBlocks,
            overlays: state.overlays,
            fallbackPdfJsDoc: currentPdfDoc,
          });
          if (cancelled) return;
          const loaded = await loadBytesAsPdf(editedBytes, currentFileName);
          if (cancelled) {
            loaded.pdfDoc.destroy().catch(() => {});
            return;
          }
          trackOwned(loaded.pdfDoc);
          setSideA({ name: currentFileName, doc: loaded.pdfDoc, isOwned: true });
          return;
        } catch {
          // fallback to currentPdfDoc
        }
      }
      if (!cancelled) {
        setSideA({ name: currentFileName, doc: currentPdfDoc, isOwned: false });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, currentPdfDoc, currentFileName]);

  // Run text diff automatically whenever both A and B are loaded
  useEffect(() => {
    if (!open || !sideA || !sideB) {
      setTextDiffs([]);
      setVisualCache({});
      return;
    }

    let cancelled = false;
    setIsAnalyzing(true);
    setVisualCache({});

    (async () => {
      try {
        const [textsA, textsB] = await Promise.all([
          extractAllPagesText(sideA.doc),
          extractAllPagesText(sideB.doc),
        ]);
        if (cancelled) return;
        const diffs = diffPagesText(textsA, textsB);
        setTextDiffs(diffs);

        // Jump automatically to first changed page if any
        const firstChanged = diffs.findIndex((d) => d.hasChanges);
        setActivePage(firstChanged >= 0 ? firstChanged : 0);
      } catch (err) {
        console.error('Compare text diff failed:', err);
        if (!cancelled) {
          addToast(t.compareErrorToast, 'error');
        }
      } finally {
        if (!cancelled) setIsAnalyzing(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, sideA, sideB, addToast, t.compareErrorToast]);

  // Lazily render visual pixel diff for activePage (and cache it)
  useEffect(() => {
    if (!open || !sideA || !sideB || tab !== 'visual') return;
    if (visualCache[activePage]) return;

    let cancelled = false;
    setIsRenderingVisual(true);

    (async () => {
      try {
        const res: VisualPageDiffResult = await renderVisualDiffPage(
          sideA.doc,
          sideB.doc,
          activePage,
          1.35
        );
        if (cancelled) return;
        const snap: VisualSnapshot = {
          urlA: res.canvasA.toDataURL('image/png'),
          urlB: res.canvasB.toDataURL('image/png'),
          urlDiff: res.diffCanvas.toDataURL('image/png'),
          changedPercent: res.changedPercent,
          missingInA: res.missingInA,
          missingInB: res.missingInB,
        };
        setVisualCache((prev) => ({ ...prev, [activePage]: snap }));
      } catch (err) {
        console.error('Visual diff failed:', err);
      } finally {
        if (!cancelled) setIsRenderingVisual(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, sideA, sideB, tab, activePage, visualCache]);

  if (!open) return null;

  const handlePickSide = async (slot: 'A' | 'B', file: File) => {
    try {
      const loaded = await loadFileAsPdf(file);
      trackOwned(loaded.pdfDoc);
      const next: LoadedSide = { name: loaded.fileName, doc: loaded.pdfDoc, isOwned: true };
      if (slot === 'A') setSideA(next);
      else setSideB(next);
    } catch (err) {
      console.error('Failed to load PDF for compare:', err);
      addToast(t.compareErrorToast, 'error');
    }
  };

  const handleSwap = () => {
    const a = sideA;
    const b = sideB;
    setSideA(b);
    setSideB(a);
  };

  const totalPages = Math.max(sideA?.doc.numPages ?? 0, sideB?.doc.numPages ?? 0);
  const changedPagesCount = textDiffs.filter((d) => d.hasChanges).length;
  const activeTextDiff = textDiffs[activePage];
  const activeVisual = visualCache[activePage];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl h-[88vh] rounded-lg bg-white dark:bg-[#121215] border border-zinc-200 dark:border-[#27272a] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#27272a] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileDiff className="w-4 h-4 text-zinc-500 dark:text-[#a1a1aa] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-semibold text-sm truncate">{t.compareTitle}</h2>
              <p className="text-[11px] text-zinc-500 dark:text-[#a1a1aa] truncate hidden sm:block">
                {t.compareDesc}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.sigCancel}
            className="p-1 rounded-md text-zinc-400 dark:text-[#71717a] hover:text-zinc-700 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* File Pickers Bar */}
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#27272a] bg-zinc-50/70 dark:bg-[#09090b] flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
          {/* Side A */}
          <div className="flex-1 flex items-center justify-between gap-2 px-3 py-2 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] min-w-0">
            <div className="min-w-0">
              <div className="text-[10px] font-medium uppercase tracking-wide text-zinc-400 dark:text-[#71717a]">
                {t.compareDocA}
              </div>
              <div className="text-xs font-medium text-zinc-900 dark:text-[#fafafa] truncate">
                {sideA ? `${sideA.name} (${sideA.doc.numPages} ${t.page.toLowerCase()})` : '—'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => inputARef.current?.click()}
              className="px-2.5 py-1 rounded border border-zinc-200 dark:border-[#27272a] text-[11px] font-medium text-zinc-700 dark:text-[#e4e4e7] hover:bg-zinc-100 dark:hover:bg-[#18181c] cursor-pointer shrink-0"
            >
              {t.comparePickFile}
            </button>
            <input
              ref={inputARef}
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handlePickSide('A', f);
                e.target.value = '';
              }}
            />
          </div>

          <button
            type="button"
            disabled={!sideA && !sideB}
            onClick={handleSwap}
            title={t.compareSwap}
            className="self-center p-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white cursor-pointer disabled:opacity-40 shrink-0"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
          </button>

          {/* Side B */}
          <div className="flex-1 flex items-center justify-between gap-2 px-3 py-2 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] min-w-0">
            <div className="min-w-0">
              <div className="text-[10px] font-medium uppercase tracking-wide text-zinc-400 dark:text-[#71717a]">
                {t.compareDocB}
              </div>
              <div className="text-xs font-medium text-zinc-900 dark:text-[#fafafa] truncate">
                {sideB ? `${sideB.name} (${sideB.doc.numPages} ${t.page.toLowerCase()})` : '—'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => inputBRef.current?.click()}
              className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white dark:text-[#fafafa] text-[11px] font-medium cursor-pointer shrink-0"
            >
              {t.comparePickFile}
            </button>
            <input
              ref={inputBRef}
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handlePickSide('B', f);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {/* Main Content */}
        {!sideA || !sideB ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="w-10 h-10 rounded-full bg-zinc-100 dark:bg-[#18181c] flex items-center justify-center text-zinc-400 dark:text-[#71717a] mb-3">
              <Upload className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-zinc-800 dark:text-[#fafafa]">
              {t.comparePickSecondHint}
            </p>
            <button
              type="button"
              onClick={() => (!sideA ? inputARef.current?.click() : inputBRef.current?.click())}
              className="mt-4 px-3.5 py-2 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white text-xs font-medium cursor-pointer"
            >
              {t.comparePickFile}
            </button>
          </div>
        ) : isAnalyzing ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8">
            <span className="w-6 h-6 border-2 border-zinc-400 dark:border-[#60a5fa] border-t-transparent rounded-full animate-spin" />
            <p className="text-xs text-zinc-500 dark:text-[#a1a1aa]">{t.compareRunning}</p>
          </div>
        ) : (
          <>
            {/* Mode & Page Selector Bar */}
            <div className="px-4 py-2.5 border-b border-zinc-200 dark:border-[#27272a] flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-3">
                {/* Text vs Visual tabs */}
                <div className="inline-flex items-center rounded-md bg-zinc-100 dark:bg-[#09090b] dark:border dark:border-[#27272a] p-0.5 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setTab('text')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] cursor-pointer transition-colors ${
                      tab === 'text'
                        ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                        : 'text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{t.compareTabText}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('visual')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] cursor-pointer transition-colors ${
                      tab === 'visual'
                        ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                        : 'text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>{t.compareTabVisual}</span>
                  </button>
                </div>

                {/* Summary badge */}
                <span className="text-xs text-zinc-500 dark:text-[#a1a1aa]">
                  {t.compareChangesSummary(changedPagesCount, totalPages)}
                </span>
              </div>

              {/* Right controls for Visual mode */}
              {tab === 'visual' && (
                <div className="flex items-center gap-2">
                  {activeVisual && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-medium ${
                        activeVisual.changedPercent > 0
                          ? 'bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-950/60 dark:text-fuchsia-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      }`}
                    >
                      {t.comparePixelsChanged(activeVisual.changedPercent)}
                    </span>
                  )}
                  <div className="inline-flex items-center rounded-md bg-zinc-100 dark:bg-[#09090b] dark:border dark:border-[#27272a] p-0.5 text-[11px] font-medium">
                    <button
                      type="button"
                      onClick={() => setVisualMode('overlay')}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-[4px] cursor-pointer ${
                        visualMode === 'overlay'
                          ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                          : 'text-zinc-500 dark:text-[#a1a1aa]'
                      }`}
                    >
                      <Layers className="w-3 h-3" />
                      <span>{t.compareModeOverlay}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisualMode('side-by-side')}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-[4px] cursor-pointer ${
                        visualMode === 'side-by-side'
                          ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                          : 'text-zinc-500 dark:text-[#a1a1aa]'
                      }`}
                    >
                      <Columns2 className="w-3 h-3" />
                      <span>{t.compareModeSideBySide}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Page Strip */}
            <div className="px-4 py-2 border-b border-zinc-200 dark:border-[#27272a] bg-zinc-50/40 dark:bg-[#09090b]/50 flex items-center gap-1.5 overflow-x-auto shrink-0">
              {Array.from({ length: totalPages }, (_, idx) => {
                const diff = textDiffs[idx];
                const vis = visualCache[idx];
                const isActive = activePage === idx;
                const hasChanges = Boolean(diff?.hasChanges || (vis && vis.changedPercent > 0));
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setActivePage(idx)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono tabular-nums transition-colors cursor-pointer shrink-0 ${
                      isActive
                        ? 'bg-zinc-900 text-white dark:bg-[#27272a] dark:text-[#fafafa] ring-1 ring-zinc-900 dark:ring-[#60a5fa]'
                        : 'bg-white dark:bg-[#121215] text-zinc-600 dark:text-[#a1a1aa] border border-zinc-200 dark:border-[#27272a] hover:border-zinc-400'
                    }`}
                  >
                    <span>
                      {t.page} {idx + 1}
                    </span>
                    {hasChanges && (
                      <span className="w-1.5 h-1.5 rounded-full bg-fuchsia-500" />
                    )}
                    {diff && diff.hunks.length > 0 && (
                      <span className="text-[10px] opacity-75">({diff.hunks.length})</span>
                    )}
                  </button>
                );
              })}

              {onJumpToEditorPage && currentPdfDoc && activePage < currentPdfDoc.numPages && (
                <button
                  type="button"
                  onClick={() => {
                    onJumpToEditorPage(activePage);
                    onClose();
                  }}
                  className="ml-auto px-2.5 py-1 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] text-[11px] font-medium text-zinc-700 dark:text-[#e4e4e7] hover:bg-zinc-100 dark:hover:bg-[#18181c] cursor-pointer shrink-0"
                >
                  {t.compareJumpPage} {activePage + 1} →
                </button>
              )}
            </div>

            {/* Body Viewport */}
            <div className="flex-1 overflow-auto p-4 bg-[#fafafa] dark:bg-[#09090b]">
              {tab === 'text' ? (
                activeTextDiff && activeTextDiff.hunks.length > 0 ? (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    {/* Left: Structured change hunks summary */}
                    <div className="lg:col-span-5 space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-medium">
                          +{activeTextDiff.addedCount} {t.compareAdded}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 font-medium">
                          −{activeTextDiff.removedCount} {t.compareRemoved}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-medium">
                          ~{activeTextDiff.changedCount} {t.compareChanged}
                        </span>
                        {activeTextDiff.numberChangesCount > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-fuchsia-100 dark:bg-fuchsia-950/60 text-fuchsia-800 dark:text-fuchsia-300 font-medium">
                            <Hash className="w-3 h-3" />
                            {activeTextDiff.numberChangesCount} {t.compareNumbersBadge}
                          </span>
                        )}
                      </div>

                      <div className="space-y-2">
                        {activeTextDiff.hunks.map((hunk, i) => (
                          <div
                            key={i}
                            className="p-2.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] text-xs space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[10px] font-semibold uppercase tracking-wide ${
                                  hunk.kind === 'added'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : hunk.kind === 'removed'
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {hunk.kind === 'added'
                                  ? t.compareAdded
                                  : hunk.kind === 'removed'
                                    ? t.compareRemoved
                                    : t.compareChanged}
                              </span>
                              {hunk.isNumberChange && (
                                <span className="px-1.5 py-0.2 rounded bg-fuchsia-100 dark:bg-fuchsia-950/70 text-fuchsia-700 dark:text-fuchsia-300 text-[10px] font-medium">
                                  {t.compareNumbersBadge}
                                </span>
                              )}
                            </div>

                            {hunk.before && (
                              <div className="px-2 py-1 rounded bg-red-50 dark:bg-red-950/35 text-red-800 dark:text-red-300 line-through break-words">
                                {hunk.before}
                              </div>
                            )}
                            {hunk.after && (
                              <div className="px-2 py-1 rounded bg-emerald-50 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-300 break-words">
                                {hunk.after}
                              </div>
                            )}

                            {(hunk.contextBefore || hunk.contextAfter) && (
                              <p className="text-[11px] text-zinc-400 dark:text-[#71717a] truncate">
                                …{hunk.contextBefore} […] {hunk.contextAfter}…
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Right: Inline full page token diff */}
                    <div className="lg:col-span-7 p-4 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] text-xs leading-relaxed break-words">
                      {activeTextDiff.ops.map((op, i) => {
                        if (op.type === 'equal') {
                          return <span key={i}>{op.value} </span>;
                        }
                        if (op.type === 'delete') {
                          return (
                            <span
                              key={i}
                              className="px-1 py-0.5 mx-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 line-through"
                            >
                              {op.value}
                            </span>
                          );
                        }
                        return (
                          <span
                            key={i}
                            className="px-1 py-0.5 mx-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-medium"
                          >
                            {op.value}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-center py-12">
                    <CheckCircle2 className="w-8 h-8 text-emerald-500 mb-2" />
                    <p className="text-sm font-medium text-zinc-800 dark:text-[#fafafa]">
                      {changedPagesCount === 0 ? t.compareIdentical : t.comparePageIdentical}
                    </p>
                  </div>
                )
              ) : isRenderingVisual || !activeVisual ? (
                <div className="h-full flex flex-col items-center justify-center gap-3 py-12">
                  <span className="w-6 h-6 border-2 border-zinc-400 dark:border-[#60a5fa] border-t-transparent rounded-full animate-spin" />
                  <p className="text-xs text-zinc-500 dark:text-[#a1a1aa]">{t.compareRunning}</p>
                </div>
              ) : visualMode === 'overlay' ? (
                <div className="flex flex-col items-center gap-3">
                  <div className="flex flex-wrap items-center justify-center gap-4 text-[11px] text-zinc-600 dark:text-[#a1a1aa]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#e11d48]" />
                      {t.compareLegendRemoved}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#d946ef]" />
                      {t.compareLegendAdded}
                    </span>
                  </div>
                  <div className="bg-white rounded-md shadow-sm ring-1 ring-black/10 dark:ring-[#27272a] overflow-hidden max-w-full">
                    <img
                      src={activeVisual.urlDiff}
                      alt="Visual diff overlay"
                      className="max-w-full h-auto block"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-500 dark:text-[#a1a1aa] flex items-center justify-between">
                      <span className="truncate">A: {sideA.name}</span>
                      {activeVisual.missingInA && (
                        <span className="text-red-500">{t.compareMissingPage}</span>
                      )}
                    </div>
                    <div className="bg-white rounded-md shadow-sm ring-1 ring-black/10 dark:ring-[#27272a] overflow-hidden">
                      <img src={activeVisual.urlA} alt="Page A" className="w-full h-auto block" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-500 dark:text-[#a1a1aa] flex items-center justify-between">
                      <span className="truncate">B: {sideB.name}</span>
                      {activeVisual.missingInB && (
                        <span className="text-red-500">{t.compareMissingPage}</span>
                      )}
                    </div>
                    <div className="bg-white rounded-md shadow-sm ring-1 ring-black/10 dark:ring-[#27272a] overflow-hidden">
                      <img src={activeVisual.urlB} alt="Page B" className="w-full h-auto block" />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
