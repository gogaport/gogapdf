import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import {
  loadBytesAsPdf,
  loadFileAsPdf,
  type PDFDocumentProxy,
} from './engine/pdfLoader';
import { clampImageDimensions, isSafeRasterImageFile } from './engine/fileSafety';
import { generateSamplePdf } from './engine/samplePdf';
import { runOcrOnPage } from './engine/ocrEngine';
import { exportEditedPdf } from './engine/pdfExporter';
import { useEditorStore } from './store/editorStore';
import { getT } from './i18n/translations';
import type { PageMeta } from './types/editor';
import { Dropzone } from './components/Dropzone';
import { TopBar } from './components/TopBar';
import { PageCanvas } from './components/PageCanvas';
import { PageThumbnails } from './components/PageThumbnails';
import { SignatureModal } from './components/SignatureModal';
import { PhotoToPdfModal } from './components/PhotoToPdfModal';
import { ToastContainer } from './components/ToastContainer';
import type { PhotoBuildResult } from './engine/photoToPdf';

export default function App() {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [docId, setDocId] = useState(0);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [globalDragOver, setGlobalDragOver] = useState(false);
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [photoInitialFiles, setPhotoInitialFiles] = useState<File[] | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);

  const locale = useEditorStore((s) => s.locale);
  const pages = useEditorStore((s) => s.pages);
  const fileName = useEditorStore((s) => s.fileName);
  const rawPdfBytes = useEditorStore((s) => s.rawPdfBytes);
  const activePageIndex = useEditorStore((s) => s.activePageIndex);
  const initDocument = useEditorStore((s) => s.initDocument);
  const closeDocument = useEditorStore((s) => s.closeDocument);
  const addOverlay = useEditorStore((s) => s.addOverlay);
  const setTool = useEditorStore((s) => s.setTool);
  const setZoom = useEditorStore((s) => s.setZoom);
  const setOcrState = useEditorStore((s) => s.setOcrState);
  const appendOcrBlocks = useEditorStore((s) => s.appendOcrBlocks);
  const setIsExporting = useEditorStore((s) => s.setIsExporting);
  const addToast = useEditorStore((s) => s.addToast);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const deleteSelected = useEditorStore((s) => s.deleteSelected);
  const setSelection = useEditorStore((s) => s.setSelection);
  const setEditingId = useEditorStore((s) => s.setEditingId);
  const setSignatureModalOpen = useEditorStore((s) => s.setSignatureModalOpen);

  const t = getT(locale);

  const hydrateLoadedPdf = useCallback(
    async (doc: PDFDocumentProxy, bytes: Uint8Array, name: string) => {
      const metas: PageMeta[] = [];
      for (let i = 0; i < doc.numPages; i++) {
        const page = await doc.getPage(i + 1);
        const vp = page.getViewport({ scale: 1 });
        metas.push({
          pageIndex: i,
          width: vp.width,
          height: vp.height,
          rotation: vp.rotation,
          isLikelyScan: false,
          ocrDone: false,
          textCount: 0,
        });
      }
      setPdfDoc((prev) => {
        prev?.destroy().catch(() => {});
        return doc;
      });
      setDocId((n) => n + 1);
      initDocument(name, bytes, metas);

      // Compute clean initial zoom fitting narrow screens nicely
      if (metas[0] && typeof window !== 'undefined') {
        const availW = window.innerWidth - (metas.length > 1 ? 220 : 64);
        const fitZoom = Math.min(1.25, Math.max(0.65, availW / metas[0].width));
        setZoom(Math.round(fitZoom * 20) / 20);
      }
    },
    [initDocument, setZoom]
  );

  const handleOpenPhotoToPdf = useCallback(
    (files?: File[]) => {
      if (pdfDoc) {
        const edits = useEditorStore.getState().getEditsCount();
        if (
          edits > 0 &&
          !window.confirm(getT(useEditorStore.getState().locale).confirmClose)
        ) {
          return;
        }
      }
      setPhotoInitialFiles(files && files.length > 0 ? files : null);
      setPhotoModalOpen(true);
    },
    [pdfDoc]
  );

  const handlePhotoPdfGenerated = useCallback(
    async (result: PhotoBuildResult) => {
      const loaded = await loadBytesAsPdf(result.pdfBytes, result.fileName);
      await hydrateLoadedPdf(loaded.pdfDoc, loaded.rawBytes, loaded.fileName);
      if (result.preloadedBlocks) {
        for (const [pageKey, blocks] of Object.entries(result.preloadedBlocks)) {
          if (blocks.length > 0) {
            appendOcrBlocks(Number(pageKey), blocks);
          }
        }
      }
      addToast(
        getT(useEditorStore.getState().locale).photoSuccessToast(
          result.recognizedLinesCount
        ),
        'success'
      );
    },
    [hydrateLoadedPdf, appendOcrBlocks, addToast]
  );

  const handleFileSelected = useCallback(
    async (file: File) => {
      if (isSafeRasterImageFile(file)) {
        handleOpenPhotoToPdf([file]);
        return;
      }
      if (pdfDoc) {
        const edits = useEditorStore.getState().getEditsCount();
        if (
          edits > 0 &&
          !window.confirm(getT(useEditorStore.getState().locale).confirmClose)
        ) {
          return;
        }
      }
      setIsLoadingFile(true);
      try {
        const loaded = await loadFileAsPdf(file);
        await hydrateLoadedPdf(loaded.pdfDoc, loaded.rawBytes, loaded.fileName);
      } catch (err) {
        console.error(err);
        addToast(getT(useEditorStore.getState().locale).loadError, 'error');
      } finally {
        setIsLoadingFile(false);
      }
    },
    [pdfDoc, handleOpenPhotoToPdf, hydrateLoadedPdf, addToast]
  );

  const handleTrySample = useCallback(async () => {
    setIsLoadingFile(true);
    try {
      const curLocale = useEditorStore.getState().locale;
      const bytes = await generateSamplePdf(curLocale);
      const name =
        curLocale === 'ru' ? 'sample-invoice-ru.pdf' : 'sample-invoice-en.pdf';
      const loaded = await loadBytesAsPdf(bytes, name);
      await hydrateLoadedPdf(loaded.pdfDoc, loaded.rawBytes, loaded.fileName);
    } catch (err) {
      console.error(err);
      addToast(getT(useEditorStore.getState().locale).loadError, 'error');
    } finally {
      setIsLoadingFile(false);
    }
  }, [hydrateLoadedPdf, addToast]);

  const handleCloseFile = useCallback(() => {
    const edits = useEditorStore.getState().getEditsCount();
    if (
      edits > 0 &&
      !window.confirm(getT(useEditorStore.getState().locale).confirmClose)
    ) {
      return;
    }
    pdfDoc?.destroy().catch(() => {});
    setPdfDoc(null);
    closeDocument();
  }, [pdfDoc, closeDocument]);

  const handleFitWidth = useCallback(() => {
    const curPages = useEditorStore.getState().pages;
    const idx = useEditorStore.getState().activePageIndex;
    const pageMeta = curPages[idx] ?? curPages[0];
    const container = workspaceRef.current;
    if (!pageMeta || !container) {
      setZoom(1.15);
      return;
    }
    const availW = Math.max(240, container.clientWidth - 72);
    setZoom(Math.min(2.2, Math.max(0.5, availW / pageMeta.width)));
  }, [setZoom]);

  const handleInsertImage = useCallback(
    (file: File) => {
      if (!isSafeRasterImageFile(file)) {
        addToast(getT(useEditorStore.getState().locale).loadError, 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result as string;
        const img = new Image();
        img.onload = () => {
          const curPages = useEditorStore.getState().pages;
          const idx = Math.min(
            useEditorStore.getState().activePageIndex,
            Math.max(0, curPages.length - 1)
          );
          const pageMeta = curPages[idx];
          if (!pageMeta) return;

          const { width: safeW, height: safeH } = clampImageDimensions(
            img.naturalWidth,
            img.naturalHeight,
            4096
          );
          const aspect = safeW / Math.max(1, safeH);
          const maxW = Math.min(220, pageMeta.width * 0.42);
          const w = Math.max(60, Math.min(maxW, safeW));
          const h = w / aspect;

          const wasScaled = safeW !== img.naturalWidth || safeH !== img.naturalHeight;
          const isJpeg = file.type === 'image/jpeg' || file.type === 'image/jpg';
          let finalUrl = dataUrl;
          let mimeType: 'image/png' | 'image/jpeg' = isJpeg
            ? 'image/jpeg'
            : 'image/png';

          if (wasScaled || (file.type !== 'image/png' && !isJpeg)) {
            const c = document.createElement('canvas');
            c.width = safeW;
            c.height = safeH;
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0, safeW, safeH);
              finalUrl = c.toDataURL('image/png');
              mimeType = 'image/png';
            }
          }

          addOverlay({
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'image',
            pageIndex: idx,
            x: Math.max(20, (pageMeta.width - w) / 2),
            y: Math.max(20, (pageMeta.height - h) / 2),
            width: w,
            height: h,
            dataUrl: finalUrl,
            mimeType,
            aspectRatio: aspect,
          });
          setTool('select');
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    },
    [addOverlay, addToast, setTool]
  );

  const handleInsertSignature = useCallback(
    (dataUrl: string, aspectRatio: number) => {
      const curPages = useEditorStore.getState().pages;
      const idx = Math.min(
        useEditorStore.getState().activePageIndex,
        Math.max(0, curPages.length - 1)
      );
      const pageMeta = curPages[idx];
      if (!pageMeta) return;

      const w = Math.min(180, pageMeta.width * 0.34);
      const h = Math.max(28, w / Math.max(0.4, aspectRatio));

      addOverlay({
        id: `sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'image',
        pageIndex: idx,
        x: Math.max(30, pageMeta.width * 0.25),
        y: Math.max(30, pageMeta.height - h - 90),
        width: w,
        height: h,
        dataUrl,
        mimeType: 'image/png',
        aspectRatio,
        isSignature: true,
      });
      setTool('select');
    },
    [addOverlay, setTool]
  );

  const handleRunOcr = useCallback(
    async (pageIndex: number) => {
      if (!pdfDoc || useEditorStore.getState().ocrState.running) return;
      const curT = getT(useEditorStore.getState().locale);

      setOcrState({
        running: true,
        pageIndex,
        phase: 'init',
        progress: 0.05,
      });

      try {
        const page = await pdfDoc.getPage(pageIndex + 1);
        const blocks = await runOcrOnPage(page, pageIndex, (ev) => {
          setOcrState({
            phase: ev.phase,
            progress: ev.progress,
          });
        });

        if (blocks.length > 0) {
          appendOcrBlocks(pageIndex, blocks);
          addToast(curT.ocrDoneToast(blocks.length), 'success');
        } else {
          addToast(curT.ocrEmptyToast, 'info');
        }
      } catch (err) {
        console.error('OCR failed:', err);
        addToast(curT.ocrErrorToast, 'error');
      } finally {
        setOcrState({ running: false, pageIndex: null, progress: 0 });
      }
    },
    [pdfDoc, setOcrState, appendOcrBlocks, addToast]
  );

  const handleExport = useCallback(async () => {
    const state = useEditorStore.getState();
    if (!state.rawPdfBytes || state.isExporting) return;
    const curT = getT(state.locale);

    setIsExporting(true);
    try {
      const bytes = await exportEditedPdf({
        rawPdfBytes: state.rawPdfBytes,
        textBlocks: state.textBlocks,
        overlays: state.overlays,
        fallbackPdfJsDoc: pdfDoc,
      });

      const blob = new Blob([bytes.buffer as ArrayBuffer], {
        type: 'application/pdf',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const base = (state.fileName || 'document.pdf').replace(/\.pdf$/i, '');
      a.href = url;
      a.download = `${base}-edited.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);

      addToast(curT.exportSuccess, 'success');
    } catch (err) {
      console.error('Export error:', err);
      addToast(curT.exportError, 'error');
    } finally {
      setIsExporting(false);
    }
  }, [pdfDoc, setIsExporting, addToast]);

  // Ctrl/Cmd + Scroll Wheel smooth zoom inside workspace
  useEffect(() => {
    const el = workspaceRef.current;
    if (!el || !pdfDoc) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const curZoom = useEditorStore.getState().zoom;
        const delta = e.deltaY < 0 ? 0.1 : -0.1;
        setZoom(curZoom + delta);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [pdfDoc, setZoom]);

  // Global keyboard shortcuts
  useEffect(() => {
    if (!pdfDoc) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const mod = e.metaKey || e.ctrlKey;

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleExport();
        return;
      }

      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setZoom(useEditorStore.getState().zoom + 0.15);
        return;
      }

      if (mod && e.key === '-') {
        e.preventDefault();
        setZoom(useEditorStore.getState().zoom - 0.15);
        return;
      }

      if (mod && e.key === '0') {
        e.preventDefault();
        handleFitWidth();
        return;
      }

      if (mod && e.key.toLowerCase() === 'z' && !isTyping) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }

      if (mod && e.key.toLowerCase() === 'y' && !isTyping) {
        e.preventDefault();
        redo();
        return;
      }

      if (isTyping) return;

      if (e.key === 'Escape') {
        setSelection(null);
        setEditingId(null);
        setTool('select');
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (useEditorStore.getState().selection) {
          e.preventDefault();
          deleteSelected();
        }
      } else if (e.key.toLowerCase() === 'v') {
        setTool('select');
      } else if (e.key.toLowerCase() === 't') {
        setTool('text');
      } else if (e.key.toLowerCase() === 'w') {
        setTool('whiteout');
      } else if (e.key.toLowerCase() === 's') {
        setSignatureModalOpen(true);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    pdfDoc,
    handleExport,
    handleFitWidth,
    setZoom,
    undo,
    redo,
    deleteSelected,
    setSelection,
    setEditingId,
    setTool,
    setSignatureModalOpen,
  ]);

  if (!pdfDoc || !rawPdfBytes || !fileName) {
    return (
      <>
        <Dropzone
          onFileSelected={handleFileSelected}
          onOpenPhotoToPdf={handleOpenPhotoToPdf}
          onTrySample={handleTrySample}
          isLoading={isLoadingFile}
        />
        <PhotoToPdfModal
          open={photoModalOpen}
          initialFiles={photoInitialFiles}
          onClose={() => {
            setPhotoModalOpen(false);
            setPhotoInitialFiles(null);
          }}
          onGenerated={handlePhotoPdfGenerated}
        />
        <ToastContainer />
      </>
    );
  }

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setGlobalDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setGlobalDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setGlobalDragOver(false);
        const files = e.dataTransfer.files;
        if (!files || files.length === 0) return;
        const list = Array.from(files);
        const first = list[0];
        if (isSafeRasterImageFile(first)) {
          handleOpenPhotoToPdf(list.filter(isSafeRasterImageFile));
        } else {
          handleFileSelected(first);
        }
      }}
      className="relative h-screen flex flex-col bg-[#fafafa] dark:bg-[#09090b] text-zinc-900 dark:text-[#fafafa] overflow-hidden"
    >
      <TopBar
        onCloseFile={handleCloseFile}
        onInsertImage={handleInsertImage}
        onRunOcrActivePage={() => handleRunOcr(activePageIndex)}
        onOpenPhotoToPdf={() => handleOpenPhotoToPdf()}
        onExport={handleExport}
        onFitWidth={handleFitWidth}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <PageThumbnails pdfDoc={pdfDoc} />

        {/* Main scrollable document workspace */}
        <main
          ref={workspaceRef}
          onClick={() => {
            setSelection(null);
            setEditingId(null);
          }}
          className="flex-1 overflow-auto bg-[#ececef] dark:bg-[#09090b] px-6 pt-14 pb-16"
        >
          <div className="flex flex-col items-center gap-10 min-w-fit mx-auto pb-16">
            {pages.map((pageMeta) => (
              <PageCanvas
                key={`${docId}-${pageMeta.pageIndex}`}
                pdfDoc={pdfDoc}
                pageMeta={pageMeta}
                onRunOcr={handleRunOcr}
              />
            ))}
          </div>
        </main>
      </div>

      {/* Subtle bottom status bar on mobile/narrow viewports */}
      <div className="sm:hidden h-8 px-3 border-t border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] flex items-center justify-between text-[11px] text-zinc-500 dark:text-[#71717a]">
        <span className="truncate max-w-[180px]">{fileName}</span>
        <span className="font-mono tabular-nums">
          {t.page} {activePageIndex + 1} {t.of} {pages.length}
        </span>
      </div>

      {/* Global file drag-and-drop overlay */}
      {globalDragOver && (
        <div
          onDragLeave={() => setGlobalDragOver(false)}
          className="fixed inset-0 z-50 bg-zinc-950/20 dark:bg-black/55 flex items-center justify-center p-6 pointer-events-none"
        >
          <div className="px-7 py-5 rounded-lg bg-white dark:bg-[#121215] border border-dashed border-zinc-400 dark:border-[#3f3f46] shadow-lg flex flex-col items-center gap-2">
            <Upload className="w-5 h-5 text-zinc-600 dark:text-[#a1a1aa]" />
            <p className="text-sm font-medium">{t.dropOverlayTitle}</p>
          </div>
        </div>
      )}

      <SignatureModal onConfirm={handleInsertSignature} />
      <PhotoToPdfModal
        open={photoModalOpen}
        initialFiles={photoInitialFiles}
        onClose={() => {
          setPhotoModalOpen(false);
          setPhotoInitialFiles(null);
        }}
        onGenerated={handlePhotoPdfGenerated}
      />
      <ToastContainer />
    </div>
  );
}
