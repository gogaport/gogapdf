import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  FileText,
  Maximize2,
  Plus,
  RotateCcw,
  RotateCw,
  ScanLine,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  buildEditablePdfFromPhotos,
  detectDocumentQuad,
  fullFrameCorners,
  loadPhotoToCanvas,
  rotateCanvas90,
  type PhotoBuildProgress,
  type PhotoBuildResult,
  type PhotoPageDraft,
  type PhotoPdfMode,
  type QuadCorners,
} from '../engine/photoToPdf';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import { isSafeRasterImageFile } from '../engine/fileSafety';

interface PhotoToPdfModalProps {
  open: boolean;
  initialFiles?: File[] | null;
  onClose: () => void;
  onGenerated: (result: PhotoBuildResult) => Promise<void> | void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function makePreviewUrl(canvas: HTMLCanvasElement): string {
  const maxDim = 960;
  const s = Math.min(1, maxDim / Math.max(1, canvas.width, canvas.height));
  if (s >= 0.99) return canvas.toDataURL('image/jpeg', 0.85);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(canvas.width * s));
  c.height = Math.max(1, Math.round(canvas.height * s));
  const ctx = c.getContext('2d');
  if (!ctx) return canvas.toDataURL('image/jpeg', 0.85);
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}

export const PhotoToPdfModal: React.FC<PhotoToPdfModalProps> = ({
  open,
  initialFiles,
  onClose,
  onGenerated,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const addToast = useEditorStore((s) => s.addToast);
  const t = getT(locale);

  const [drafts, setDrafts] = useState<PhotoPageDraft[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [mode, setMode] = useState<PhotoPdfMode>('digital');
  const [isLoadingPhotos, setIsLoadingPhotos] = useState(false);
  const [isBuilding, setIsBuilding] = useState(false);
  const [progress, setProgress] = useState<PhotoBuildProgress | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const draggingCornerRef = useRef<number | null>(null);
  const consumedInitialRef = useRef<File[] | null>(null);

  const addImageFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter(isSafeRasterImageFile);
      if (list.length === 0) return;

      setIsLoadingPhotos(true);
      try {
        const added: PhotoPageDraft[] = [];
        for (const f of list) {
          const canvas = await loadPhotoToCanvas(f);
          const { corners, detected } = detectDocumentQuad(canvas);
          added.push({
            id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            fileName: f.name,
            canvas,
            previewUrl: makePreviewUrl(canvas),
            corners,
            autoDetected: detected,
          });
        }
        setDrafts((prev) => {
          const next = [...prev, ...added];
          setActiveIdx(prev.length);
          return next;
        });
      } catch (err) {
        console.error('Failed to load photo:', err);
        addToast(t.photoErrorToast, 'error');
      } finally {
        setIsLoadingPhotos(false);
      }
    },
    [addToast, t.photoErrorToast]
  );

  // Reset state when modal closes; auto-ingest initialFiles when opened with dropped photo(s)
  useEffect(() => {
    if (!open) {
      setDrafts([]);
      setActiveIdx(0);
      setProgress(null);
      setIsBuilding(false);
      consumedInitialRef.current = null;
      return;
    }
    if (initialFiles && initialFiles.length > 0 && consumedInitialRef.current !== initialFiles) {
      consumedInitialRef.current = initialFiles;
      void addImageFiles(initialFiles);
    }
  }, [open, initialFiles, addImageFiles]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBuilding) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isBuilding, onClose]);

  if (!open) return null;

  const activeDraft = drafts[activeIdx] ?? drafts[0] ?? null;

  const updateActiveDraft = (updater: (d: PhotoPageDraft) => PhotoPageDraft) => {
    setDrafts((prev) => prev.map((d, i) => (i === activeIdx ? updater(d) : d)));
  };

  const handleRotate = (clockwise: boolean) => {
    if (!activeDraft || isBuilding) return;
    const rotated = rotateCanvas90(activeDraft.canvas, clockwise);
    const { corners, detected } = detectDocumentQuad(rotated);
    updateActiveDraft((d) => ({
      ...d,
      canvas: rotated,
      previewUrl: makePreviewUrl(rotated),
      corners,
      autoDetected: detected,
    }));
  };

  const handleAutoDetect = () => {
    if (!activeDraft || isBuilding) return;
    const { corners, detected } = detectDocumentQuad(activeDraft.canvas);
    updateActiveDraft((d) => ({ ...d, corners, autoDetected: detected }));
  };

  const handleFullFrame = () => {
    if (!activeDraft || isBuilding) return;
    updateActiveDraft((d) => ({
      ...d,
      corners: fullFrameCorners(),
      autoDetected: false,
    }));
  };

  const handleRemovePage = (idx: number) => {
    if (isBuilding) return;
    setDrafts((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      setActiveIdx((cur) => Math.max(0, Math.min(cur, next.length - 1)));
      return next;
    });
  };

  const handleCornerPointerDown = (cornerIdx: number, e: React.PointerEvent) => {
    if (isBuilding) return;
    e.stopPropagation();
    e.preventDefault();
    draggingCornerRef.current = cornerIdx;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handleCornerPointerMove = (e: React.PointerEvent) => {
    const cIdx = draggingCornerRef.current;
    if (cIdx === null || !stageRef.current || !activeDraft) return;
    e.stopPropagation();
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const nx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 1);

    updateActiveDraft((d) => {
      const nextCorners: QuadCorners = [
        { ...d.corners[0] },
        { ...d.corners[1] },
        { ...d.corners[2] },
        { ...d.corners[3] },
      ];
      nextCorners[cIdx] = { x: nx, y: ny };
      return { ...d, corners: nextCorners };
    });
  };

  const handleCornerPointerUp = () => {
    draggingCornerRef.current = null;
  };

  const handleBuild = async () => {
    if (drafts.length === 0 || isBuilding) return;
    setIsBuilding(true);
    setProgress({
      pageIndex: 0,
      totalPages: drafts.length,
      stage: 'ocr-init',
      progress: 0.04,
    });
    try {
      const result = await buildEditablePdfFromPhotos(drafts, mode, (ev) => {
        setProgress(ev);
      });
      await onGenerated(result);
      onClose();
    } catch (err) {
      console.error('Photo to PDF build failed:', err);
      addToast(t.photoErrorToast, 'error');
    } finally {
      setIsBuilding(false);
    }
  };

  const stageLabel = (() => {
    if (!progress) return t.photoStageBuild;
    switch (progress.stage) {
      case 'warp':
        return t.photoStageWarp;
      case 'enhance':
        return t.photoStageEnhance;
      case 'ocr-init':
        return t.photoStageOcrInit;
      case 'ocr-lang':
        return t.photoStageOcrLang;
      case 'ocr-run':
        return t.photoStageOcrRun;
      default:
        return t.photoStageBuild;
    }
  })();

  const polyPoints = activeDraft
    ? activeDraft.corners.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')
    : '';

  const maskPath = activeDraft
    ? `M0,0 H100 V100 H0 Z M${activeDraft.corners[0].x * 100},${activeDraft.corners[0].y * 100} L${activeDraft.corners[1].x * 100},${activeDraft.corners[1].y * 100} L${activeDraft.corners[2].x * 100},${activeDraft.corners[2].y * 100} L${activeDraft.corners[3].x * 100},${activeDraft.corners[3].y * 100} Z`
    : '';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3 sm:p-4"
      onClick={() => !isBuilding && onClose()}
    >
      <div
        className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-lg bg-white dark:bg-[#121215] border border-zinc-200 dark:border-[#27272a] shadow-xl overflow-hidden text-zinc-900 dark:text-[#fafafa]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#27272a] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Camera className="w-4 h-4 text-zinc-600 dark:text-[#a1a1aa] shrink-0" />
            <h2 className="font-semibold text-sm truncate">{t.photoToPdfTitle}</h2>
          </div>
          <button
            type="button"
            disabled={isBuilding}
            onClick={onClose}
            aria-label={t.sigCancel}
            className="p-1 rounded-md text-zinc-400 dark:text-[#71717a] hover:text-zinc-700 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Hidden file & mobile camera inputs */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/bmp"
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void addImageFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/bmp"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void addImageFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
          {!activeDraft ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (e.dataTransfer.files) void addImageFiles(e.dataTransfer.files);
              }}
              onClick={() => !isLoadingPhotos && fileInputRef.current?.click()}
              className={`rounded-lg border border-dashed px-6 py-12 text-center transition-colors cursor-pointer select-none ${
                dragOver
                  ? 'border-blue-500 bg-blue-50/50 dark:bg-[#18181c]'
                  : 'border-zinc-300 dark:border-[#27272a] bg-zinc-50/50 dark:bg-[#09090b] hover:border-zinc-400 dark:hover:border-[#3f3f46]'
              }`}
            >
              <div className="mx-auto w-9 h-9 flex items-center justify-center text-zinc-400 dark:text-[#71717a] mb-2.5">
                {isLoadingPhotos ? (
                  <div className="w-5 h-5 border-2 border-zinc-500 border-t-transparent rounded-full animate-spin" />
                ) : (
                  <Upload className="w-5 h-5" />
                )}
              </div>
              <p className="text-sm font-medium">{t.photoUploadHint}</p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-[#a1a1aa] max-w-md mx-auto">
                {t.photoToPdfDesc}
              </p>

              <div
                className="mt-5 flex flex-wrap items-center justify-center gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  disabled={isLoadingPhotos}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white dark:text-[#fafafa] text-xs font-medium cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{t.photoPickBtn}</span>
                </button>
                <button
                  type="button"
                  disabled={isLoadingPhotos}
                  onClick={() => cameraInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-white/[0.03] hover:bg-zinc-100 dark:hover:bg-[#18181c] text-zinc-700 dark:text-[#a1a1aa] text-xs font-medium cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{t.photoTakeBtn}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Page tabs & geometry controls */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {drafts.map((d, i) => (
                    <div
                      key={d.id}
                      className={`inline-flex items-center rounded-md text-xs font-medium border transition-colors ${
                        i === activeIdx
                          ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-[#27272a] dark:border-[#3f3f46] dark:text-[#fafafa]'
                          : 'bg-white dark:bg-[#09090b] text-zinc-600 dark:text-[#a1a1aa] border-zinc-200 dark:border-[#27272a] hover:bg-zinc-100 dark:hover:bg-[#18181c]'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isBuilding}
                        onClick={() => setActiveIdx(i)}
                        className="px-2.5 py-1 cursor-pointer"
                      >
                        {t.page} {i + 1}
                      </button>
                      {drafts.length > 1 && (
                        <button
                          type="button"
                          disabled={isBuilding}
                          onClick={() => handleRemovePage(i)}
                          className="pr-1.5 py-1 opacity-70 hover:opacity-100 cursor-pointer"
                          aria-label={t.deleteBlock}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                  <button
                    type="button"
                    disabled={isBuilding || isLoadingPhotos}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-dashed border-zinc-300 dark:border-[#3f3f46] text-xs text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-100 dark:hover:bg-[#18181c] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{t.photoAddPage}</span>
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isBuilding}
                    onClick={() => handleRotate(false)}
                    title={t.photoRotateLeft}
                    className="p-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] hover:bg-zinc-100 dark:hover:bg-[#18181c] text-zinc-600 dark:text-[#a1a1aa] cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isBuilding}
                    onClick={() => handleRotate(true)}
                    title={t.photoRotateRight}
                    className="p-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] hover:bg-zinc-100 dark:hover:bg-[#18181c] text-zinc-600 dark:text-[#a1a1aa] cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isBuilding}
                    onClick={handleAutoDetect}
                    title={t.photoAutoCorners}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 dark:border-[#27272a] hover:bg-zinc-100 dark:hover:bg-[#18181c] text-[11px] font-medium text-zinc-600 dark:text-[#a1a1aa] cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span className="hidden sm:inline">{t.photoAutoCorners}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBuilding}
                    onClick={handleFullFrame}
                    title={t.photoFullFrame}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 dark:border-[#27272a] hover:bg-zinc-100 dark:hover:bg-[#18181c] text-[11px] font-medium text-zinc-600 dark:text-[#a1a1aa] cursor-pointer"
                  >
                    <Maximize2 className="w-3 h-3" />
                    <span className="hidden sm:inline">{t.photoFullFrame}</span>
                  </button>
                </div>
              </div>

              {/* Interactive 4-Corner Perspective Stage */}
              <div className="relative rounded-lg bg-zinc-950/90 dark:bg-[#09090b] border border-zinc-200 dark:border-[#27272a] p-3 flex flex-col items-center justify-center">
                <div
                  ref={stageRef}
                  className="relative inline-block max-h-[44vh] select-none touch-none"
                >
                  <img
                    src={activeDraft.previewUrl}
                    alt="A4 sheet"
                    draggable={false}
                    className="block max-h-[44vh] max-w-full w-auto h-auto rounded-[2px] pointer-events-none"
                  />

                  {/* Dimmed exterior mask + crisp quad outline */}
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    <path
                      d={maskPath}
                      fill="rgba(9, 9, 11, 0.45)"
                      fillRule="evenodd"
                    />
                    <polygon
                      points={polyPoints}
                      fill="none"
                      stroke="#3b82f6"
                      strokeWidth="0.7"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>

                  {/* 4 Draggable Corner Handles */}
                  {activeDraft.corners.map((pt, idx) => (
                    <div
                      key={idx}
                      onPointerDown={(e) => handleCornerPointerDown(idx, e)}
                      onPointerMove={handleCornerPointerMove}
                      onPointerUp={handleCornerPointerUp}
                      onPointerCancel={handleCornerPointerUp}
                      style={{
                        left: `${pt.x * 100}%`,
                        top: `${pt.y * 100}%`,
                      }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center cursor-grab active:cursor-grabbing z-10"
                    >
                      <span className="w-3.5 h-3.5 rounded-full bg-white border-2 border-[#3b82f6] shadow-md" />
                    </div>
                  ))}
                </div>

                <p className="mt-2 text-[11px] text-zinc-400 text-center">
                  {t.photoDragHint}
                </p>
              </div>

              {/* Output Mode Selector */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isBuilding}
                  onClick={() => setMode('digital')}
                  className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer ${
                    mode === 'digital'
                      ? 'border-zinc-900 dark:border-[#60a5fa] bg-zinc-50 dark:bg-[#18181c]'
                      : 'border-zinc-200 dark:border-[#27272a] hover:border-zinc-300 dark:hover:border-[#3f3f46]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <FileText className="w-3.5 h-3.5 text-[#3b82f6]" />
                    <span>{t.photoModeDigital}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-500 dark:text-[#a1a1aa] leading-snug">
                    {t.photoModeDigitalDesc}
                  </p>
                </button>

                <button
                  type="button"
                  disabled={isBuilding}
                  onClick={() => setMode('clean-scan')}
                  className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer ${
                    mode === 'clean-scan'
                      ? 'border-zinc-900 dark:border-[#60a5fa] bg-zinc-50 dark:bg-[#18181c]'
                      : 'border-zinc-200 dark:border-[#27272a] hover:border-zinc-300 dark:hover:border-[#3f3f46]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <ScanLine className="w-3.5 h-3.5 text-emerald-500" />
                    <span>{t.photoModeScan}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-500 dark:text-[#a1a1aa] leading-snug">
                    {t.photoModeScanDesc}
                  </p>
                </button>
              </div>

              {/* Progress bar when building */}
              {isBuilding && progress && (
                <div className="rounded-md bg-zinc-50 dark:bg-[#09090b] border border-zinc-200 dark:border-[#27272a] p-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium truncate">
                      {stageLabel}
                      {progress.totalPages > 1
                        ? ` (${progress.pageIndex + 1}/${progress.totalPages})`
                        : ''}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500 tabular-nums shrink-0">
                      {Math.round(progress.progress * 100)}%
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full rounded-full bg-zinc-200 dark:bg-[#27272a] overflow-hidden">
                    <div
                      className="h-full bg-zinc-900 dark:bg-[#60a5fa] transition-all duration-200 rounded-full"
                      style={{ width: `${Math.max(6, Math.round(progress.progress * 100))}%` }}
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-zinc-200 dark:border-[#27272a] flex items-center justify-end gap-2 shrink-0 bg-zinc-50/50 dark:bg-[#09090b]/40">
          <button
            type="button"
            disabled={isBuilding}
            onClick={onClose}
            className="px-3 py-1.5 rounded-md text-xs font-medium text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer disabled:opacity-40"
          >
            {t.sigCancel}
          </button>
          <button
            type="button"
            disabled={drafts.length === 0 || isBuilding || isLoadingPhotos}
            onClick={handleBuild}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium transition-colors cursor-pointer disabled:opacity-40"
          >
            {isBuilding && (
              <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
            )}
            <span>{t.photoBuildBtn}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
