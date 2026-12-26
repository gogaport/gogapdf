import { create } from 'zustand';
import type {
  DocumentFontInfo,
  EditorSnapshot,
  Locale,
  OverlayItem,
  PageMeta,
  Selection,
  TextBlock,
  Theme,
  ToastMessage,
  ToolType,
} from '../types/editor';
import { createInpaintPatch } from '../engine/backgroundPatch';
import { clearPageCanvases, getPageCanvas } from '../engine/canvasRegistry';
import {
  clearDocumentFonts,
  listDocumentFontsForUi,
} from '../engine/documentFontRegistry';
import { clearFontMetricsCache } from '../engine/fontManager';
import { onWebFontLoaded } from '../engine/webFontLoader';
import { getRotatedBoxAabb } from '../engine/textGeometry';
import { remapPageRecord, rotateBoxCoords } from '../engine/pageRange';

const MAX_HISTORY = 60;

function readInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem('gogapdf-locale');
    if (saved === 'ru' || saved === 'en') return saved;
    return navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  } catch {
    return 'ru';
  }
}

function readInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem('gogapdf-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function applyThemeClass(theme: Theme) {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
}

function cloneSnapshot(
  textBlocks: Record<number, TextBlock[]>,
  overlays: Record<number, OverlayItem[]>
): EditorSnapshot {
  const tbCopy: Record<number, TextBlock[]> = {};
  for (const k of Object.keys(textBlocks)) {
    const idx = Number(k);
    tbCopy[idx] = textBlocks[idx].map((b) => ({ ...b }));
  }
  const ovCopy: Record<number, OverlayItem[]> = {};
  for (const k of Object.keys(overlays)) {
    const idx = Number(k);
    ovCopy[idx] = overlays[idx].map((o) => ({ ...o }));
  }
  return { textBlocks: tbCopy, overlays: ovCopy };
}

export interface OcrState {
  running: boolean;
  pageIndex: number | null;
  phase: 'init' | 'lang' | 'recognize';
  progress: number;
}

interface EditorState {
  locale: Locale;
  theme: Theme;

  // Document
  fileName: string | null;
  rawPdfBytes: Uint8Array | null;
  pages: PageMeta[];
  activePageIndex: number;
  textBlocks: Record<number, TextBlock[]>;
  overlays: Record<number, OverlayItem[]>;
  documentFonts: DocumentFontInfo[];
  fontRevision: number;
  structuralEditsCount: number;

  // UI & Tools
  tool: ToolType;
  zoom: number;
  selection: Selection | null;
  editingId: string | null;
  showTextHints: boolean;
  sidebarOpen: boolean;
  signatureModalOpen: boolean;
  isExporting: boolean;
  ocrState: OcrState;
  toasts: ToastMessage[];

  // History
  past: EditorSnapshot[];
  future: EditorSnapshot[];

  // Actions
  setLocale: (locale: Locale) => void;
  toggleTheme: () => void;
  setTool: (tool: ToolType) => void;
  setZoom: (zoom: number) => void;
  setActivePageIndex: (pageIndex: number) => void;
  setSelection: (selection: Selection | null) => void;
  setEditingId: (id: string | null) => void;
  toggleTextHints: () => void;
  toggleSidebar: () => void;
  setSignatureModalOpen: (open: boolean) => void;
  setIsExporting: (v: boolean) => void;
  setOcrState: (state: Partial<OcrState>) => void;
  addToast: (text: string, variant?: ToastMessage['variant']) => void;
  dismissToast: (id: string) => void;
  syncDocumentFonts: () => void;
  bumpFontRevision: () => void;

  // Document lifecycle
  initDocument: (fileName: string, rawPdfBytes: Uint8Array, pages: PageMeta[]) => void;
  closeDocument: () => void;
  setPageTextBlocks: (pageIndex: number, blocks: TextBlock[], isLikelyScan: boolean) => void;
  appendOcrBlocks: (pageIndex: number, blocks: TextBlock[]) => void;
  applyPageOrder: (
    rawPdfBytes: Uint8Array,
    newPages: PageMeta[],
    oldIndexOrder: number[],
    nextActivePageIndex?: number
  ) => void;
  applyPageRotation: (
    rawPdfBytes: Uint8Array,
    pageIndex: number,
    updatedMeta: PageMeta,
    deltaDegrees: 90 | -90,
    overlaysAlreadyBaked?: boolean
  ) => void;

  // Edits (with history)
  commitHistory: () => void;
  updateTextBlock: (
    pageIndex: number,
    id: string,
    patch: Partial<TextBlock>,
    recordHistory?: boolean
  ) => void;
  resetTextBlock: (pageIndex: number, id: string) => void;
  deleteTextBlock: (pageIndex: number, id: string) => void;

  addOverlay: (item: OverlayItem) => void;
  updateOverlay: (
    pageIndex: number,
    id: string,
    patch: Partial<OverlayItem>,
    recordHistory?: boolean
  ) => void;
  deleteOverlay: (pageIndex: number, id: string) => void;
  deleteSelected: () => void;

  undo: () => void;
  redo: () => void;
  getEditsCount: () => number;
}

const initialTheme = readInitialTheme();
applyThemeClass(initialTheme);

export const useEditorStore = create<EditorState>((set, get) => ({
  locale: readInitialLocale(),
  theme: initialTheme,

  fileName: null,
  rawPdfBytes: null,
  pages: [],
  activePageIndex: 0,
  textBlocks: {},
  overlays: {},
  documentFonts: [],
  fontRevision: 0,
  structuralEditsCount: 0,

  tool: 'select',
  zoom: 1.15,
  selection: null,
  editingId: null,
  showTextHints: true,
  sidebarOpen: false,
  signatureModalOpen: false,
  isExporting: false,
  ocrState: { running: false, pageIndex: null, phase: 'init', progress: 0 },
  toasts: [],

  past: [],
  future: [],

  setLocale: (locale) => {
    try {
      localStorage.setItem('gogapdf-locale', locale);
    } catch {
      // ignore storage errors
    }
    set({ locale });
  },

  toggleTheme: () => {
    const next: Theme = get().theme === 'dark' ? 'light' : 'dark';
    applyThemeClass(next);
    try {
      localStorage.setItem('gogapdf-theme', next);
    } catch {
      // ignore
    }
    set({ theme: next });
  },

  setTool: (tool) => set({ tool, editingId: null }),
  setZoom: (zoom) => set({ zoom: Math.max(0.45, Math.min(3.0, Math.round(zoom * 100) / 100)) }),
  setActivePageIndex: (activePageIndex) => set({ activePageIndex }),
  setSelection: (selection) => set({ selection }),
  setEditingId: (editingId) => set({ editingId }),
  toggleTextHints: () => set((s) => ({ showTextHints: !s.showTextHints })),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSignatureModalOpen: (signatureModalOpen) => set({ signatureModalOpen }),
  setIsExporting: (isExporting) => set({ isExporting }),
  setOcrState: (patch) => set((s) => ({ ocrState: { ...s.ocrState, ...patch } })),

  addToast: (text, variant = 'info') => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, variant }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 3600);
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  syncDocumentFonts: () =>
    set((s) => ({
      documentFonts: listDocumentFontsForUi(),
      fontRevision: s.fontRevision + 1,
    })),

  bumpFontRevision: () =>
    set((s) => ({ fontRevision: s.fontRevision + 1 })),

  initDocument: (fileName, rawPdfBytes, pages) => {
    clearPageCanvases();
    clearDocumentFonts();
    clearFontMetricsCache();
    set({
      fileName,
      rawPdfBytes,
      pages,
      activePageIndex: 0,
      textBlocks: {},
      overlays: {},
      documentFonts: [],
      structuralEditsCount: 0,
      tool: 'select',
      selection: null,
      editingId: null,
      sidebarOpen: pages.length > 1,
      past: [],
      future: [],
      ocrState: { running: false, pageIndex: null, phase: 'init', progress: 0 },
    });
  },

  closeDocument: () => {
    clearPageCanvases();
    clearDocumentFonts();
    clearFontMetricsCache();
    set({
      fileName: null,
      rawPdfBytes: null,
      pages: [],
      activePageIndex: 0,
      textBlocks: {},
      overlays: {},
      documentFonts: [],
      structuralEditsCount: 0,
      selection: null,
      editingId: null,
      past: [],
      future: [],
    });
  },

  applyPageOrder: (rawPdfBytes, newPages, oldIndexOrder, nextActivePageIndex) => {
    clearPageCanvases();
    const s = get();
    const remappedBlocks = remapPageRecord(
      s.textBlocks,
      oldIndexOrder,
      (block, newPageIndex) => ({ ...block, pageIndex: newPageIndex })
    );
    const remappedOverlays = remapPageRecord(
      s.overlays,
      oldIndexOrder,
      (item, newPageIndex) => ({ ...item, pageIndex: newPageIndex })
    );
    const mergedPages = newPages.map((meta, newIdx) => {
      const oldIdx = oldIndexOrder[newIdx];
      const prevMeta = oldIdx >= 0 ? s.pages[oldIdx] : undefined;
      return prevMeta
        ? {
            ...meta,
            pageIndex: newIdx,
            isLikelyScan: prevMeta.isLikelyScan,
            ocrDone: prevMeta.ocrDone,
            textCount: remappedBlocks[newIdx]?.length ?? prevMeta.textCount,
          }
        : { ...meta, pageIndex: newIdx };
    });

    const clampedActive =
      nextActivePageIndex !== undefined
        ? Math.max(0, Math.min(mergedPages.length - 1, nextActivePageIndex))
        : Math.max(0, Math.min(mergedPages.length - 1, s.activePageIndex));

    set({
      rawPdfBytes,
      pages: mergedPages,
      textBlocks: remappedBlocks,
      overlays: remappedOverlays,
      activePageIndex: clampedActive,
      selection: null,
      editingId: null,
      past: [],
      future: [],
      structuralEditsCount: s.structuralEditsCount + 1,
    });
  },

  applyPageRotation: (
    rawPdfBytes,
    pageIndex,
    updatedMeta,
    deltaDegrees,
    overlaysAlreadyBaked = false
  ) => {
    clearPageCanvases();
    const s = get();
    const prevMeta = s.pages[pageIndex];
    const nextTextBlocks = { ...s.textBlocks };
    // Clear cached textBlocks on the rotated page so PageCanvas extracts fresh rotated coordinates
    delete nextTextBlocks[pageIndex];

    const nextOverlays = { ...s.overlays };
    if (overlaysAlreadyBaked) {
      delete nextOverlays[pageIndex];
    } else if (prevMeta && nextOverlays[pageIndex]?.length) {
      nextOverlays[pageIndex] = nextOverlays[pageIndex].map((item) => {
        const rotated = rotateBoxCoords(
          { x: item.x, y: item.y, width: item.width, height: item.height },
          prevMeta.width,
          prevMeta.height,
          deltaDegrees
        );
        return {
          ...item,
          x: rotated.x,
          y: rotated.y,
          width: item.kind === 'image' ? item.width : rotated.width,
          height: item.kind === 'image' ? item.height : rotated.height,
        } as OverlayItem;
      });
    }

    set({
      rawPdfBytes,
      pages: s.pages.map((p) =>
        p.pageIndex === pageIndex
          ? { ...updatedMeta, pageIndex, isLikelyScan: false, ocrDone: false, textCount: 0 }
          : p
      ),
      textBlocks: nextTextBlocks,
      overlays: nextOverlays,
      selection: null,
      editingId: null,
      past: [],
      future: [],
      structuralEditsCount: s.structuralEditsCount + 1,
    });
  },

  setPageTextBlocks: (pageIndex, blocks, isLikelyScan) =>
    set((s) => {
      const existing = s.textBlocks[pageIndex];
      const keepExisting = Boolean(existing && existing.length > 0);
      return {
        textBlocks: {
          ...s.textBlocks,
          // Don't overwrite if user already ran OCR or preloaded Clean Scan blocks on this page
          [pageIndex]: keepExisting ? existing! : blocks,
        },
        documentFonts: listDocumentFontsForUi(),
        fontRevision: s.fontRevision + 1,
        pages: s.pages.map((p) =>
          p.pageIndex === pageIndex
            ? keepExisting
              ? { ...p, isLikelyScan: false, textCount: existing!.length }
              : { ...p, isLikelyScan, textCount: blocks.length }
            : p
        ),
      };
    }),

  appendOcrBlocks: (pageIndex, blocks) => {
    const s = get();
    const snap = cloneSnapshot(s.textBlocks, s.overlays);
    const existing = (s.textBlocks[pageIndex] ?? []).filter((b) => b.source !== 'ocr');
    set({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
      textBlocks: {
        ...s.textBlocks,
        [pageIndex]: [...existing, ...blocks],
      },
      pages: s.pages.map((p) =>
        p.pageIndex === pageIndex
          ? { ...p, ocrDone: true, isLikelyScan: false, textCount: existing.length + blocks.length }
          : p
      ),
    });
  },

  commitHistory: () => {
    const s = get();
    const snap = cloneSnapshot(s.textBlocks, s.overlays);
    set({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
    });
  },

  updateTextBlock: (pageIndex, id, patch, recordHistory = false) => {
    const s = get();
    const pageList = s.textBlocks[pageIndex];
    if (!pageList) return;

    const pastUpdate = recordHistory
      ? { past: [...s.past.slice(-(MAX_HISTORY - 1)), cloneSnapshot(s.textBlocks, s.overlays)], future: [] }
      : {};

    const nextList = pageList.map((b) => {
      if (b.id !== id) return b;
      const merged: TextBlock = { ...b, ...patch };

      // Lazily generate seamless inpaint patch if block enters inpaint mode and doesn't have one yet
      if (merged.coverMode === 'inpaint' && !merged.inpaintDataUrl) {
        const entry = getPageCanvas(pageIndex);
        if (entry) {
          const aabb = getRotatedBoxAabb(
            merged.origX,
            merged.origY,
            merged.origWidth,
            merged.origHeight,
            merged.rotation || 0
          );
          merged.inpaintDataUrl = createInpaintPatch(
            entry.canvas,
            entry.scale,
            aabb.x,
            aabb.y,
            aabb.width,
            aabb.height
          );
        }
      }

      // Compute isModified accurately so reverting text/style marks it untouched again
      const changed =
        merged.isDeleted ||
        merged.text !== merged.origText ||
        merged.fontFamily !== merged.origFontFamily ||
        merged.docFontId !== merged.origDocFontId ||
        merged.fontWeight !== merged.origFontWeight ||
        merged.fontSize !== merged.origFontSize ||
        merged.bold !== merged.origBold ||
        merged.italic !== merged.origItalic ||
        merged.underline !== merged.origUnderline ||
        merged.color !== merged.origColor ||
        Math.abs(merged.letterSpacing - merged.origLetterSpacing) > 0.01 ||
        Math.abs(merged.x - merged.origX) > 0.5 ||
        Math.abs(merged.y - merged.origY) > 0.5 ||
        (merged.coverMode === 'custom' && merged.coverColor !== merged.origBgColor);

      merged.isModified = Boolean(changed);
      return merged;
    });

    set({
      ...pastUpdate,
      textBlocks: { ...s.textBlocks, [pageIndex]: nextList },
    });
  },

  resetTextBlock: (pageIndex, id) => {
    const s = get();
    const pageList = s.textBlocks[pageIndex];
    if (!pageList) return;
    const snap = cloneSnapshot(s.textBlocks, s.overlays);
    set({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
      editingId: null,
      textBlocks: {
        ...s.textBlocks,
        [pageIndex]: pageList.map((b) =>
          b.id === id
            ? {
                ...b,
                text: b.origText,
                x: b.origX,
                y: b.origY,
                width: b.origWidth,
                height: b.origHeight,
                fontSize: b.origFontSize,
                fontFamily: b.origFontFamily,
                docFontId: b.origDocFontId,
                fontWeight: b.origFontWeight,
                webFontSlug: b.origWebFontSlug,
                bold: b.origBold,
                italic: b.origItalic,
                underline: b.origUnderline,
                color: b.origColor,
                letterSpacing: b.origLetterSpacing,
                coverMode: b.isTexturedBg ? 'inpaint' : 'auto-solid',
                coverColor: b.origBgColor,
                isModified: false,
                isDeleted: false,
              }
            : b
        ),
      },
    });
  },

  deleteTextBlock: (pageIndex, id) => {
    const s = get();
    const pageList = s.textBlocks[pageIndex];
    if (!pageList) return;
    const snap = cloneSnapshot(s.textBlocks, s.overlays);
    const entry = getPageCanvas(pageIndex);

    set({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
      selection: null,
      editingId: null,
      textBlocks: {
        ...s.textBlocks,
        [pageIndex]: pageList.map((b) => {
          if (b.id !== id) return b;
          let inpaintDataUrl = b.inpaintDataUrl;
          if (b.coverMode === 'inpaint' && !inpaintDataUrl && entry) {
            const aabb = getRotatedBoxAabb(
              b.origX,
              b.origY,
              b.origWidth,
              b.origHeight,
              b.rotation || 0
            );
            inpaintDataUrl = createInpaintPatch(
              entry.canvas,
              entry.scale,
              aabb.x,
              aabb.y,
              aabb.width,
              aabb.height
            );
          }
          return {
            ...b,
            text: '',
            inpaintDataUrl,
            isDeleted: true,
            isModified: true,
          };
        }),
      },
    });
  },

  addOverlay: (item) => {
    const s = get();
    const snap = cloneSnapshot(s.textBlocks, s.overlays);
    const existing = s.overlays[item.pageIndex] ?? [];
    set({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
      overlays: {
        ...s.overlays,
        [item.pageIndex]: [...existing, item],
      },
      selection: { type: 'overlay', id: item.id, pageIndex: item.pageIndex },
      editingId: item.kind === 'text' ? item.id : null,
    });
  },

  updateOverlay: (pageIndex, id, patch, recordHistory = false) => {
    const s = get();
    const list = s.overlays[pageIndex];
    if (!list) return;
    const pastUpdate = recordHistory
      ? { past: [...s.past.slice(-(MAX_HISTORY - 1)), cloneSnapshot(s.textBlocks, s.overlays)], future: [] }
      : {};
    set({
      ...pastUpdate,
      overlays: {
        ...s.overlays,
        [pageIndex]: list.map((item) =>
          item.id === id ? ({ ...item, ...patch } as OverlayItem) : item
        ),
      },
    });
  },

  deleteOverlay: (pageIndex, id) => {
    const s = get();
    const list = s.overlays[pageIndex];
    if (!list) return;
    const snap = cloneSnapshot(s.textBlocks, s.overlays);
    set({
      past: [...s.past.slice(-(MAX_HISTORY - 1)), snap],
      future: [],
      selection: s.selection?.id === id ? null : s.selection,
      editingId: s.editingId === id ? null : s.editingId,
      overlays: {
        ...s.overlays,
        [pageIndex]: list.filter((item) => item.id !== id),
      },
    });
  },

  deleteSelected: () => {
    const { selection, deleteOverlay, deleteTextBlock } = get();
    if (!selection) return;
    if (selection.type === 'overlay') {
      deleteOverlay(selection.pageIndex, selection.id);
    } else {
      deleteTextBlock(selection.pageIndex, selection.id);
    }
  },

  undo: () => {
    const s = get();
    if (s.past.length === 0) return;
    const prev = s.past[s.past.length - 1];
    const current = cloneSnapshot(s.textBlocks, s.overlays);
    set({
      textBlocks: prev.textBlocks,
      overlays: prev.overlays,
      past: s.past.slice(0, -1),
      future: [current, ...s.future.slice(0, MAX_HISTORY - 1)],
      selection: null,
      editingId: null,
    });
  },

  redo: () => {
    const s = get();
    if (s.future.length === 0) return;
    const next = s.future[0];
    const current = cloneSnapshot(s.textBlocks, s.overlays);
    set({
      textBlocks: next.textBlocks,
      overlays: next.overlays,
      past: [...s.past.slice(-(MAX_HISTORY - 1)), current],
      future: s.future.slice(1),
      selection: null,
      editingId: null,
    });
  },

  getEditsCount: () => {
    const s = get();
    let count = s.structuralEditsCount;
    for (const list of Object.values(s.textBlocks)) {
      for (const b of list) {
        if (b.isModified || b.isDeleted) count++;
      }
    }
    for (const list of Object.values(s.overlays)) {
      count += list.length;
    }
    return count;
  },
}));

// Re-render and clear baseline metric cache whenever an on-demand companion web font finishes loading
onWebFontLoaded(() => {
  clearFontMetricsCache();
  useEditorStore.getState().bumpFontRevision();
});

