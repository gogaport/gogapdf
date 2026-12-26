import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import {
  loadBytesAsPdf,
  loadFileAsPdf,
  type PDFDocumentProxy,
} from './engine/pdfLoader';
import {
  assertSafePdfHeader,
  clampImageDimensions,
  isSafeRasterImageFile,
} from './engine/fileSafety';
import { generateSamplePdf } from './engine/samplePdf';
import { runOcrOnPage } from './engine/ocrEngine';
import { exportEditedPdf } from './engine/pdfExporter';
import {
  deletePdfPage,
  extractPdfPages,
  mergePdfBytes,
  reorderPdfPages,
  rotatePdfPage,
} from './engine/pageOperations';
import { useEditorStore } from './store/editorStore';
import { getT } from './i18n/translations';
import type { PageMeta } from './types/editor';
import { Dropzone } from './components/Dropzone';
import { TopBar } from './components/TopBar';
import { PageCanvas } from './components/PageCanvas';
import { PageThumbnails } from './components/PageThumbnails';
import { StampsModal } from './components/StampsModal';
import { PhotoToPdfModal } from './components/PhotoToPdfModal';
import { SplitPagesModal } from './components/SplitPagesModal';
import { CompressExportModal } from './components/CompressExportModal';
import { CompareModal } from './components/CompareModal';
import { ToastContainer } from './components/ToastContainer';
import type { PhotoBuildResult } from './engine/photoToPdf';

async function readPagesMeta(doc: PDFDocumentProxy): Promise<PageMeta[]> {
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
  return metas;
}

export default function App() {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [docId, setDocId] = useState(0);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isMutatingPages, setIsMutatingPages] = useState(false);
  const [globalDragOver, setGlobalDragOver] = useState(false);
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [photoInitialFiles, setPhotoInitialFiles] = useState<File[] | null>(null);
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [compressModalOpen, setCompressModalOpen] = useState(false);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const workspaceRef = useRef<HTMLElement>(null);

  const locale = useEditorStore((s) => s.locale);
  const pages = useEditorStore((s) => s.pages);
  const fileName = useEditorStore((s) => s.fileName);
  const rawPdfBytes = useEditorStore((s) => s.rawPdfBytes);
  const activePageIndex = useEditorStore((s) => s.activePageIndex);
  const initDocument = useEditorStore((s) => s.initDocument);
  const closeDocument = useEditorStore((s) => s.closeDocument);
  const applyPageOrder = useEditorStore((s) => s.applyPageOrder);
  const applyPageRotation = useEditorStore((s) => s.applyPageRotation);
  const setActivePageIndex = useEditorStore((s) => s.setActivePageIndex);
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
      const metas = await readPagesMeta(doc);
      setPdfDoc((prev) => {
        prev?.destroy().catch(() => {});
        return doc;
      });
      setDocId((n) => n + 1);
      initDocument(name, bytes, metas);

      // Compute clean initial zoom fitting narrow screens nicely
      if (metas[0] && typeof window !== 'undefined') {
        const availW = window.innerWidth - (metas.length > 1 ? 240 : 64);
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

  const handleInsertStamp = useCallback(
    (dataUrl: string, aspectRatio: number) => {
      const curPages = useEditorStore.getState().pages;
      const idx = Math.min(
        useEditorStore.getState().activePageIndex,
        Math.max(0, curPages.length - 1)
      );
      const pageMeta = curPages[idx];
      if (!pageMeta) return;

      const isSquareLike = aspectRatio >= 0.75 && aspectRatio <= 1.35;
      const w = isSquareLike
        ? Math.min(130, pageMeta.width * 0.26)
        : Math.min(185, pageMeta.width * 0.34);
      const h = Math.max(32, w / Math.max(0.35, aspectRatio));

      addOverlay({
        id: `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'image',
        pageIndex: idx,
        x: Math.max(24, pageMeta.width - w - 60),
        y: Math.max(24, pageMeta.height - h - 80),
        width: w,
        height: h,
        dataUrl,
        mimeType: 'image/png',
        aspectRatio,
        isSignature: true,
      });
      setTool('select');
      addToast(getT(useEditorStore.getState().locale).reqInsertedToast, 'success');
    },
    [addOverlay, addToast, setTool]
  );

  const handleInsertRequisiteText = useCallback(
    (text: string) => {
      const state = useEditorStore.getState();
      const idx = Math.min(state.activePageIndex, Math.max(0, state.pages.length - 1));
      const pageMeta = state.pages[idx];
      if (!pageMeta) return;

      const blocks = state.textBlocks[idx] ?? [];
      const bodyCandidate = blocks.find((b) => !b.isDeleted && b.origText.length >= 6);
      const fontSize = bodyCandidate
        ? Math.max(9, Math.min(18, Math.round(bodyCandidate.origFontSize)))
        : 12;

      const lines = text.split('\n');
      const maxChars = Math.max(...lines.map((l) => l.length), 10);
      const w = Math.max(120, Math.min(pageMeta.width - 48, maxChars * fontSize * 0.62 + 20));
      const h = Math.max(26, lines.length * fontSize * 1.35 + 10);

      addOverlay({
        id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'text',
        pageIndex: idx,
        x: Math.max(24, (pageMeta.width - w) / 2),
        y: Math.max(24, pageMeta.height - h - 110),
        width: w,
        height: h,
        text,
        fontSize,
        fontFamily: bodyCandidate?.origFontFamily ?? 'arial',
        docFontId: bodyCandidate?.origDocFontId,
        fontWeight: bodyCandidate?.origFontWeight ?? 400,
        webFontSlug: bodyCandidate?.origWebFontSlug ?? null,
        bold: false,
        italic: false,
        underline: false,
        color: bodyCandidate?.origColor ?? '#111827',
        bgColor: null,
      });
      // Keep selected (ready to drag/reposition immediately) rather than auto-typing
      setEditingId(null);
      setTool('select');
      addToast(getT(state.locale).reqInsertedToast, 'success');
    },
    [addOverlay, addToast, setEditingId, setTool]
  );

  const handleReorderPages = useCallback(
    async (fromIndex: number, toIndex: number) => {
      const state = useEditorStore.getState();
      if (
        !state.rawPdfBytes ||
        !state.fileName ||
        isMutatingPages ||
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= state.pages.length ||
        toIndex >= state.pages.length
      ) {
        return;
      }

      const curT = getT(state.locale);
      setIsMutatingPages(true);
      try {
        const order = state.pages.map((_, i) => i);
        const [moved] = order.splice(fromIndex, 1);
        order.splice(toIndex, 0, moved);

        const nextBytes = await reorderPdfPages(state.rawPdfBytes, order);
        const loaded = await loadBytesAsPdf(nextBytes, state.fileName);
        const metas = await readPagesMeta(loaded.pdfDoc);

        setPdfDoc((prev) => {
          prev?.destroy().catch(() => {});
          return loaded.pdfDoc;
        });
        setDocId((n) => n + 1);
        applyPageOrder(nextBytes, metas, order, toIndex);
        addToast(curT.pageReorderedToast, 'success');
      } catch (err) {
        console.error('Reorder failed:', err);
        addToast(curT.pageOpErrorToast, 'error');
      } finally {
        setIsMutatingPages(false);
      }
    },
    [isMutatingPages, applyPageOrder, addToast]
  );

  const handleRotatePage = useCallback(
    async (pageIndex: number, delta: 90 | -90) => {
      const state = useEditorStore.getState();
      if (!state.rawPdfBytes || !state.fileName || isMutatingPages) return;
      const curT = getT(state.locale);

      setIsMutatingPages(true);
      try {
        const pageBlocks = state.textBlocks[pageIndex] ?? [];
        const hasModifiedText = pageBlocks.some((b) => b.isModified || b.isDeleted);
        let baseBytes = state.rawPdfBytes;
        let bakedOverlays = false;

        // If the page already has modified text edits, bake just this page's edits before rotating
        // so user edits rotate cleanly with the page without losing position or content.
        if (hasModifiedText) {
          baseBytes = await exportEditedPdf({
            rawPdfBytes: state.rawPdfBytes,
            textBlocks: { [pageIndex]: pageBlocks },
            overlays: { [pageIndex]: state.overlays[pageIndex] ?? [] },
            fallbackPdfJsDoc: pdfDoc,
          });
          bakedOverlays = true;
        }

        const nextBytes = await rotatePdfPage(baseBytes, pageIndex, delta);
        const loaded = await loadBytesAsPdf(nextBytes, state.fileName);
        const metas = await readPagesMeta(loaded.pdfDoc);

        setPdfDoc((prev) => {
          prev?.destroy().catch(() => {});
          return loaded.pdfDoc;
        });
        setDocId((n) => n + 1);
        applyPageRotation(nextBytes, pageIndex, metas[pageIndex], delta, bakedOverlays);
        addToast(curT.pageRotatedToast, 'success');
      } catch (err) {
        console.error('Rotate failed:', err);
        addToast(curT.pageOpErrorToast, 'error');
      } finally {
        setIsMutatingPages(false);
      }
    },
    [isMutatingPages, pdfDoc, applyPageRotation, addToast]
  );

  const handleDeletePage = useCallback(
    async (pageIndex: number) => {
      const state = useEditorStore.getState();
      if (!state.rawPdfBytes || !state.fileName || isMutatingPages) return;
      const curT = getT(state.locale);

      if (state.pages.length <= 1) {
        addToast(curT.pageDeleteLastError, 'error');
        return;
      }
      if (!window.confirm(curT.pageDeleteConfirm(pageIndex + 1))) return;

      setIsMutatingPages(true);
      try {
        const oldOrder = state.pages
          .map((_, i) => i)
          .filter((idx) => idx !== pageIndex);
        const nextBytes = await deletePdfPage(state.rawPdfBytes, pageIndex);
        const loaded = await loadBytesAsPdf(nextBytes, state.fileName);
        const metas = await readPagesMeta(loaded.pdfDoc);

        setPdfDoc((prev) => {
          prev?.destroy().catch(() => {});
          return loaded.pdfDoc;
        });
        setDocId((n) => n + 1);
        applyPageOrder(
          nextBytes,
          metas,
          oldOrder,
          Math.min(pageIndex, metas.length - 1)
        );
        addToast(curT.pageDeletedToast(pageIndex + 1), 'success');
      } catch (err) {
        console.error('Delete page failed:', err);
        addToast(curT.pageOpErrorToast, 'error');
      } finally {
        setIsMutatingPages(false);
      }
    },
    [isMutatingPages, applyPageOrder, addToast]
  );

  const handleMergeFiles = useCallback(
    async (files: File[]) => {
      const state = useEditorStore.getState();
      if (!state.rawPdfBytes || !state.fileName || isMutatingPages || files.length === 0) return;
      const curT = getT(state.locale);

      setIsMutatingPages(true);
      try {
        const extraBytesList: Uint8Array[] = [];
        for (const f of files) {
          const buf = new Uint8Array(await f.arrayBuffer());
          assertSafePdfHeader(buf);
          extraBytesList.push(buf);
        }

        const merged = await mergePdfBytes(state.rawPdfBytes, extraBytesList);
        const loaded = await loadBytesAsPdf(merged.bytes, state.fileName);
        const metas = await readPagesMeta(loaded.pdfDoc);

        const oldCount = state.pages.length;
        const oldOrder = [
          ...Array.from({ length: oldCount }, (_, i) => i),
          ...Array.from({ length: merged.addedPagesCount }, () => -1),
        ];

        setPdfDoc((prev) => {
          prev?.destroy().catch(() => {});
          return loaded.pdfDoc;
        });
        setDocId((n) => n + 1);
        applyPageOrder(merged.bytes, metas, oldOrder, oldCount);
        if (!useEditorStore.getState().sidebarOpen) {
          useEditorStore.getState().toggleSidebar();
        }
        addToast(curT.mergeSuccessToast(merged.addedPagesCount), 'success');
      } catch (err) {
        console.error('Merge failed:', err);
        addToast(curT.mergeErrorToast, 'error');
      } finally {
        setIsMutatingPages(false);
      }
    },
    [isMutatingPages, applyPageOrder, addToast]
  );

  const handleExtractPages = useCallback(
    async (pageIndices: number[]) => {
      const state = useEditorStore.getState();
      if (!state.rawPdfBytes || !state.fileName || pageIndices.length === 0) return;
      const curT = getT(state.locale);

      try {
        let sourceBytes = state.rawPdfBytes;
        if (state.getEditsCount() > 0) {
          sourceBytes = await exportEditedPdf({
            rawPdfBytes: state.rawPdfBytes,
            textBlocks: state.textBlocks,
            overlays: state.overlays,
            fallbackPdfJsDoc: pdfDoc,
          });
        }
        const extracted = await extractPdfPages(sourceBytes, pageIndices);
        const blob = new Blob([extracted.buffer as ArrayBuffer], {
          type: 'application/pdf',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const base = state.fileName.replace(/\.pdf$/i, '') || 'document';
        a.href = url;
        a.download = `${base}-extracted.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        addToast(curT.splitSuccessToast(pageIndices.length), 'success');
      } catch (err) {
        console.error('Extract pages failed:', err);
        addToast(curT.pageOpErrorToast, 'error');
      }
    },
    [pdfDoc, addToast]
  );

  const handleJumpToPage = useCallback(
    (pageIndex: number) => {
      setActivePageIndex(pageIndex);
      setTimeout(() => {
        const el = document.getElementById(`pdf-page-${pageIndex}`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    },
    [setActivePageIndex]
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
          onOpenCompare={() => setCompareModalOpen(true)}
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
        <CompareModal
          open={compareModalOpen}
          currentPdfDoc={null}
          onClose={() => setCompareModalOpen(false)}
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
        onMergeFiles={handleMergeFiles}
        onOpenSplit={() => setSplitModalOpen(true)}
        onOpenCompressExport={() => setCompressModalOpen(true)}
        onOpenCompare={() => setCompareModalOpen(true)}
        onExport={handleExport}
        onFitWidth={handleFitWidth}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <PageThumbnails
          pdfDoc={pdfDoc}
          busy={isMutatingPages}
          onReorder={handleReorderPages}
          onRotate={handleRotatePage}
          onDelete={handleDeletePage}
          onMergeFiles={handleMergeFiles}
          onOpenSplit={() => setSplitModalOpen(true)}
        />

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

      <StampsModal
        onConfirmSignature={handleInsertSignature}
        onConfirmStamp={handleInsertStamp}
        onConfirmRequisiteText={handleInsertRequisiteText}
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
      <SplitPagesModal
        open={splitModalOpen}
        onClose={() => setSplitModalOpen(false)}
        onExtract={handleExtractPages}
      />
      <CompressExportModal
        open={compressModalOpen}
        pdfDoc={pdfDoc}
        onClose={() => setCompressModalOpen(false)}
      />
      <CompareModal
        open={compareModalOpen}
        currentPdfDoc={pdfDoc}
        onClose={() => setCompareModalOpen(false)}
        onJumpToEditorPage={handleJumpToPage}
      />
      <ToastContainer />
    </div>
  );
}
