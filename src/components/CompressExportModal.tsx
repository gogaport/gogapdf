import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileDown,
  Image as ImageIcon,
  Minimize2,
  X,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import { loadBytesAsPdf, type PDFDocumentProxy } from '../engine/pdfLoader';
import { exportEditedPdf } from '../engine/pdfExporter';
import { parsePageRange } from '../engine/pageRange';
import {
  compressPdfToTarget,
  exportPagesAsImages,
  formatFileSize,
  type CompressionPreset,
  type CompressProgress,
  type CompressResult,
} from '../engine/pdfCompressExport';

interface CompressExportModalProps {
  open: boolean;
  pdfDoc: PDFDocumentProxy;
  onClose: () => void;
}

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const CompressExportModal: React.FC<CompressExportModalProps> = ({
  open,
  pdfDoc,
  onClose,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const fileName = useEditorStore((s) => s.fileName) ?? 'document.pdf';
  const rawPdfBytes = useEditorStore((s) => s.rawPdfBytes);
  const pages = useEditorStore((s) => s.pages);
  const activePageIndex = useEditorStore((s) => s.activePageIndex);
  const addToast = useEditorStore((s) => s.addToast);
  const t = getT(locale);

  const [tab, setTab] = useState<'compress' | 'images'>('compress');

  // Compress state
  const [preset, setPreset] = useState<CompressionPreset>('gosuslugi');
  const [customMb, setCustomMb] = useState('2.0');
  const [isCompressing, setIsCompressing] = useState(false);
  const [compressProgress, setCompressProgress] = useState<CompressProgress | null>(null);
  const [compressResult, setCompressResult] = useState<{
    originalBytes: number;
    result: CompressResult;
  } | null>(null);

  // Export images state
  const [imgFormat, setImgFormat] = useState<'png' | 'jpeg'>('png');
  const [imgDpi, setImgDpi] = useState<150 | 200 | 300>(200);
  const [imgScope, setImgScope] = useState<'all' | 'current' | 'custom'>('all');
  const [imgRange, setImgRange] = useState('1');
  const [isExportingImgs, setIsExportingImgs] = useState(false);
  const [imgProgress, setImgProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    if (open) {
      setCompressResult(null);
      setCompressProgress(null);
      setIsCompressing(false);
      setIsExportingImgs(false);
      setImgProgress(null);
      setImgRange(pages.length > 1 ? `1-${pages.length}` : '1');
    }
  }, [open, pages.length]);

  if (!open) return null;

  const originalSize = rawPdfBytes?.length ?? 0;

  const getActiveWorkingDoc = async (): Promise<{
    doc: PDFDocumentProxy;
    sourceBytes: Uint8Array;
    shouldDestroy: boolean;
  }> => {
    const state = useEditorStore.getState();
    const editsCount = state.getEditsCount();
    if (editsCount > 0 && state.rawPdfBytes) {
      const editedBytes = await exportEditedPdf({
        rawPdfBytes: state.rawPdfBytes,
        textBlocks: state.textBlocks,
        overlays: state.overlays,
        fallbackPdfJsDoc: pdfDoc,
      });
      const loaded = await loadBytesAsPdf(editedBytes, fileName);
      return { doc: loaded.pdfDoc, sourceBytes: editedBytes, shouldDestroy: true };
    }
    return {
      doc: pdfDoc,
      sourceBytes: state.rawPdfBytes ?? new Uint8Array(),
      shouldDestroy: false,
    };
  };

  const handleCompress = async () => {
    if (isCompressing) return;
    setIsCompressing(true);
    setCompressResult(null);
    setCompressProgress({ phase: 'render', progress: 0.05, attempt: 1 });

    let working: { doc: PDFDocumentProxy; sourceBytes: Uint8Array; shouldDestroy: boolean } | null =
      null;
    try {
      working = await getActiveWorkingDoc();
      let targetBytes: number | null = null;
      if (preset === 'gosuslugi') {
        targetBytes = Math.floor(1.98 * 1024 * 1024);
      } else if (preset === 'custom') {
        const mb = parseFloat(customMb.replace(',', '.'));
        const safeMb = Number.isFinite(mb) ? Math.max(0.1, Math.min(100, mb)) : 2;
        targetBytes = Math.floor(safeMb * 1024 * 1024);
      }

      const res = await compressPdfToTarget(working.doc, {
        preset,
        targetBytes,
        onProgress: (p) => setCompressProgress(p),
      });

      setCompressResult({
        originalBytes: Math.max(originalSize, working.sourceBytes.length),
        result: res,
      });
      addToast(t.compressSuccessToast, 'success');
    } catch (err) {
      console.error('Compress failed:', err);
      addToast(t.compressErrorToast, 'error');
    } finally {
      if (working?.shouldDestroy) {
        working.doc.destroy().catch(() => {});
      }
      setIsCompressing(false);
    }
  };

  const handleDownloadCompressed = () => {
    if (!compressResult) return;
    const base = fileName.replace(/\.pdf$/i, '') || 'document';
    const blob = new Blob([compressResult.result.bytes.buffer as ArrayBuffer], {
      type: 'application/pdf',
    });
    triggerDownload(blob, `${base}-compressed.pdf`);
  };

  // Compute selected page indices for Image Export
  const resolvedImagePages: { pages: number[]; error?: string } = (() => {
    if (imgScope === 'all') {
      return { pages: pages.map((p) => p.pageIndex) };
    }
    if (imgScope === 'current') {
      return { pages: [Math.min(activePageIndex, Math.max(0, pages.length - 1))] };
    }
    return parsePageRange(imgRange, pages.length);
  })();

  const handleExportImages = async () => {
    if (isExportingImgs || resolvedImagePages.pages.length === 0) return;
    setIsExportingImgs(true);
    setImgProgress({ done: 0, total: resolvedImagePages.pages.length });

    let working: { doc: PDFDocumentProxy; sourceBytes: Uint8Array; shouldDestroy: boolean } | null =
      null;
    try {
      working = await getActiveWorkingDoc();
      const res = await exportPagesAsImages(working.doc, {
        pageIndices: resolvedImagePages.pages,
        format: imgFormat,
        dpi: imgDpi,
        baseName: fileName,
        onProgress: (done, total) => setImgProgress({ done, total }),
      });
      triggerDownload(res.blob, res.fileName);
      addToast(t.exportImagesSuccessToast(res.pageCount), 'success');
    } catch (err) {
      console.error('Export images failed:', err);
      addToast(t.exportImagesErrorToast, 'error');
    } finally {
      if (working?.shouldDestroy) {
        working.doc.destroy().catch(() => {});
      }
      setIsExportingImgs(false);
    }
  };

  const savedPercent = compressResult
    ? Math.round(
        ((compressResult.originalBytes - compressResult.result.bytes.length) /
          Math.max(1, compressResult.originalBytes)) *
          100
      )
    : 0;

  const presets: Array<{
    id: CompressionPreset;
    title: string;
    desc: string;
  }> = [
    {
      id: 'gosuslugi',
      title: t.compressPresetGosuslugi,
      desc: t.compressPresetGosuslugiDesc,
    },
    {
      id: 'balanced',
      title: t.compressPresetBalanced,
      desc: t.compressPresetBalancedDesc,
    },
    {
      id: 'minimal',
      title: t.compressPresetMinimal,
      desc: t.compressPresetMinimalDesc,
    },
    {
      id: 'custom',
      title: t.compressPresetCustom,
      desc: t.compressTargetMbLabel,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-lg bg-white dark:bg-[#121215] border border-zinc-200 dark:border-[#27272a] shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#27272a] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Minimize2 className="w-4 h-4 text-zinc-500 dark:text-[#a1a1aa]" />
            <h2 className="font-semibold text-sm">{t.compressExportTitle}</h2>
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

        {/* Tabs */}
        <div className="px-4 pt-3.5">
          <div className="inline-flex items-center rounded-md bg-zinc-100 dark:bg-[#09090b] dark:border dark:border-[#27272a] p-0.5 text-xs font-medium">
            <button
              type="button"
              onClick={() => setTab('compress')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-[4px] cursor-pointer transition-colors ${
                tab === 'compress'
                  ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white'
              }`}
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>{t.tabCompress}</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('images')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-[4px] cursor-pointer transition-colors ${
                tab === 'images'
                  ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>{t.tabExportImages}</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4">
          {tab === 'compress' ? (
            <div className="space-y-3.5">
              {/* Current size info */}
              <div className="flex items-center justify-between text-xs px-3 py-2 rounded-md bg-zinc-50 dark:bg-[#09090b] border border-zinc-200/80 dark:border-[#27272a]">
                <span className="text-zinc-500 dark:text-[#a1a1aa] truncate max-w-[260px]">
                  {fileName}
                </span>
                <span className="font-mono tabular-nums font-medium text-zinc-800 dark:text-[#fafafa]">
                  {formatFileSize(originalSize, locale)} · {pages.length} {t.page.toLowerCase()}
                </span>
              </div>

              {/* Presets */}
              <div className="grid grid-cols-1 gap-2">
                {presets.map((p) => {
                  const active = preset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={isCompressing}
                      onClick={() => {
                        setPreset(p.id);
                        setCompressResult(null);
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'border-zinc-900 dark:border-[#60a5fa] bg-zinc-50 dark:bg-[#18181c]'
                          : 'border-zinc-200 dark:border-[#27272a] hover:border-zinc-300 dark:hover:border-[#3f3f46]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-900 dark:text-[#fafafa]">
                          {p.title}
                        </span>
                        <span
                          className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                            active
                              ? 'border-zinc-900 dark:border-[#60a5fa]'
                              : 'border-zinc-300 dark:border-[#3f3f46]'
                          }`}
                        >
                          {active && (
                            <span className="w-2 h-2 rounded-full bg-zinc-900 dark:bg-[#60a5fa]" />
                          )}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-[#a1a1aa]">
                        {p.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Custom MB input */}
              {preset === 'custom' && (
                <div className="flex items-center gap-3 px-3 py-2 rounded-md bg-zinc-50 dark:bg-[#09090b] border border-zinc-200 dark:border-[#27272a]">
                  <label className="text-xs text-zinc-600 dark:text-[#a1a1aa] shrink-0">
                    {t.compressTargetMbLabel}:
                  </label>
                  <input
                    type="number"
                    min={0.2}
                    max={50}
                    step={0.1}
                    value={customMb}
                    onChange={(e) => {
                      setCustomMb(e.target.value);
                      setCompressResult(null);
                    }}
                    className="w-24 px-2 py-1 rounded border border-zinc-300 dark:border-[#3f3f46] bg-white dark:bg-[#121215] text-xs font-mono text-zinc-900 dark:text-[#fafafa] focus:outline-none"
                  />
                  <span className="text-xs font-mono text-zinc-400">MB</span>
                </div>
              )}

              {/* Live progress */}
              {isCompressing && compressProgress && (
                <div className="p-3 rounded-md bg-zinc-50 dark:bg-[#09090b] border border-zinc-200 dark:border-[#27272a]">
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-zinc-700 dark:text-[#e4e4e7]">
                      {compressProgress.phase === 'render'
                        ? t.compressPhaseRender
                        : compressProgress.phase === 'calibrate'
                          ? t.compressPhaseCalibrate(compressProgress.attempt)
                          : t.compressPhasePack}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      {Math.round(compressProgress.progress * 100)}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-[#27272a] overflow-hidden">
                    <div
                      className="h-full bg-zinc-900 dark:bg-[#60a5fa] transition-all duration-200 rounded-full"
                      style={{
                        width: `${Math.max(8, Math.round(compressProgress.progress * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Compression Result Card */}
              {compressResult && !isCompressing && (
                <div className="p-3 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/25 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        {compressResult.result.hitTarget
                          ? t.compressTargetHit
                          : t.compressTargetMissed}
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-emerald-600 text-white">
                      {t.compressSaved(savedPercent)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs font-mono tabular-nums text-zinc-700 dark:text-[#d4d4d8]">
                    <span>
                      {t.compressOriginalSize}: {formatFileSize(compressResult.originalBytes, locale)}
                    </span>
                    <span>→</span>
                    <span className="font-semibold text-zinc-950 dark:text-white">
                      {t.compressNewSize}:{' '}
                      {formatFileSize(compressResult.result.bytes.length, locale)}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-[#a1a1aa] font-mono">
                    {compressResult.result.dpi} DPI · JPEG {Math.round(compressResult.result.quality * 100)}%
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md text-xs font-medium text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] dark:hover:text-white cursor-pointer"
                >
                  {t.sigCancel}
                </button>
                {compressResult && !isCompressing ? (
                  <>
                    <button
                      type="button"
                      onClick={handleCompress}
                      className="px-3 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] text-xs font-medium text-zinc-700 dark:text-[#e4e4e7] hover:bg-zinc-100 dark:hover:bg-[#18181c] cursor-pointer"
                    >
                      {t.compressRunBtn}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadCompressed}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium cursor-pointer transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{t.compressDownloadBtn}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={isCompressing}
                    onClick={handleCompress}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default transition-colors"
                  >
                    {isCompressing ? (
                      <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <Minimize2 className="w-3.5 h-3.5" />
                    )}
                    <span>{isCompressing ? t.compressRunningBtn : t.compressRunBtn}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Format */}
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-[#e4e4e7] mb-1.5">
                  {t.exportFormatLabel}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['png', 'jpeg'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setImgFormat(fmt)}
                      className={`py-2 rounded-md border text-xs font-medium uppercase cursor-pointer transition-colors ${
                        imgFormat === fmt
                          ? 'border-zinc-900 dark:border-[#60a5fa] bg-zinc-900 text-white dark:bg-[#27272a] dark:text-[#fafafa]'
                          : 'border-zinc-200 dark:border-[#27272a] text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-50 dark:hover:bg-[#18181c]'
                      }`}
                    >
                      {fmt === 'png' ? 'PNG (lossless)' : 'JPG (compact)'}
                    </button>
                  ))}
                </div>
              </div>

              {/* DPI */}
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-[#e4e4e7] mb-1.5">
                  {t.exportDpiLabel}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {([150, 200, 300] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setImgDpi(d)}
                      className={`py-2 rounded-md border text-xs font-mono font-medium cursor-pointer transition-colors ${
                        imgDpi === d
                          ? 'border-zinc-900 dark:border-[#60a5fa] bg-zinc-900 text-white dark:bg-[#27272a] dark:text-[#fafafa]'
                          : 'border-zinc-200 dark:border-[#27272a] text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-50 dark:hover:bg-[#18181c]'
                      }`}
                    >
                      {d} DPI
                    </button>
                  ))}
                </div>
              </div>

              {/* Page scope */}
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-[#e4e4e7] mb-1.5">
                  {t.exportPagesLabel}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['all', t.exportScopeAll],
                      ['current', t.exportScopeCurrent],
                      ['custom', t.exportScopeCustom],
                    ] as const
                  ).map(([scopeId, label]) => (
                    <button
                      key={scopeId}
                      type="button"
                      onClick={() => setImgScope(scopeId)}
                      className={`py-1.5 px-2 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                        imgScope === scopeId
                          ? 'border-zinc-900 dark:border-[#60a5fa] bg-zinc-100 dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa]'
                          : 'border-zinc-200 dark:border-[#27272a] text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-50 dark:hover:bg-[#18181c]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {imgScope === 'custom' && (
                  <div className="mt-2">
                    <input
                      type="text"
                      value={imgRange}
                      onChange={(e) => setImgRange(e.target.value)}
                      placeholder={t.splitRangePlaceholder}
                      className="w-full px-3 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs font-mono text-zinc-900 dark:text-[#fafafa] focus:outline-none"
                    />
                    {resolvedImagePages.error && (
                      <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                        {t.splitInvalidRange}
                      </p>
                    )}
                  </div>
                )}

                {resolvedImagePages.pages.length > 0 && (
                  <p className="mt-2 text-[11px] text-zinc-500 dark:text-[#a1a1aa]">
                    {resolvedImagePages.pages.length === 1
                      ? t.exportSingleHint
                      : t.exportZipHint(resolvedImagePages.pages.length)}
                  </p>
                )}
              </div>

              {/* Progress */}
              {isExportingImgs && imgProgress && (
                <div className="p-2.5 rounded-md bg-zinc-50 dark:bg-[#09090b] border border-zinc-200 dark:border-[#27272a]">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span>{t.exportRunningBtn(imgProgress.done, imgProgress.total)}</span>
                    <span className="font-mono text-[11px] tabular-nums">
                      {Math.round((imgProgress.done / Math.max(1, imgProgress.total)) * 100)}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-[#27272a] overflow-hidden">
                    <div
                      className="h-full bg-zinc-900 dark:bg-[#60a5fa] transition-all duration-200 rounded-full"
                      style={{
                        width: `${Math.max(
                          8,
                          Math.round((imgProgress.done / Math.max(1, imgProgress.total)) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md text-xs font-medium text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] dark:hover:text-white cursor-pointer"
                >
                  {t.sigCancel}
                </button>
                <button
                  type="button"
                  disabled={isExportingImgs || resolvedImagePages.pages.length === 0}
                  onClick={handleExportImages}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default transition-colors"
                >
                  {isExportingImgs ? (
                    <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isExportingImgs && imgProgress
                      ? t.exportRunningBtn(imgProgress.done, imgProgress.total)
                      : t.exportRunBtn}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
