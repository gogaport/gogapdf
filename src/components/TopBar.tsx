import React, { useRef } from 'react';
import {
  Camera,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileDiff,
  FilePlus2,
  ImagePlus,
  Minimize2,
  Moon,
  MousePointer2,
  PanelLeft,
  Redo2,
  ScanText,
  Scissors,
  Stamp,
  Sun,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import type { ToolType } from '../types/editor';

interface TopBarProps {
  onCloseFile: () => void;
  onInsertImage: (file: File) => void;
  onRunOcrActivePage: () => void;
  onOpenPhotoToPdf: () => void;
  onMergeFiles: (files: File[]) => void;
  onOpenSplit: () => void;
  onOpenCompressExport: () => void;
  onOpenCompare: () => void;
  onExport: () => void;
  onFitWidth: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  onCloseFile,
  onInsertImage,
  onRunOcrActivePage,
  onOpenPhotoToPdf,
  onMergeFiles,
  onOpenSplit,
  onOpenCompressExport,
  onOpenCompare,
  onExport,
  onFitWidth,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const setLocale = useEditorStore((s) => s.setLocale);
  const theme = useEditorStore((s) => s.theme);
  const toggleTheme = useEditorStore((s) => s.toggleTheme);
  const fileName = useEditorStore((s) => s.fileName);
  const tool = useEditorStore((s) => s.tool);
  const setTool = useEditorStore((s) => s.setTool);
  const zoom = useEditorStore((s) => s.zoom);
  const setZoom = useEditorStore((s) => s.setZoom);
  const showTextHints = useEditorStore((s) => s.showTextHints);
  const toggleTextHints = useEditorStore((s) => s.toggleTextHints);
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen);
  const toggleSidebar = useEditorStore((s) => s.toggleSidebar);
  const setSignatureModalOpen = useEditorStore((s) => s.setSignatureModalOpen);
  const pastCount = useEditorStore((s) => s.past.length);
  const futureCount = useEditorStore((s) => s.future.length);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const isExporting = useEditorStore((s) => s.isExporting);
  const ocrState = useEditorStore((s) => s.ocrState);
  const editsCount = useEditorStore((s) => s.getEditsCount());

  const t = getT(locale);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const mergeInputRef = useRef<HTMLInputElement>(null);

  const toolBtn = (
    id: ToolType,
    icon: React.ReactNode,
    label: string,
    shortLabel: string,
    shortcut: string,
    onClick?: () => void
  ) => {
    const active = tool === id;
    return (
      <button
        key={id}
        type="button"
        title={`${label} (${shortcut})`}
        onClick={onClick ?? (() => setTool(id))}
        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-[5px] text-xs font-medium transition-colors cursor-pointer ${
          active
            ? 'bg-white dark:bg-[#27272a] text-zinc-950 dark:text-[#fafafa] shadow-2xs ring-1 ring-black/8 dark:ring-[#3f3f46]'
            : 'text-zinc-600 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#18181c]'
        }`}
      >
        {icon}
        <span className="hidden xl:inline">{shortLabel}</span>
      </button>
    );
  };

  return (
    <header className="h-12 shrink-0 border-b border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] px-3 flex items-center justify-between gap-2 z-30 select-none">
      {/* Left: Brand, Sidebar toggle, Filename */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onCloseFile}
          title={t.openAnother}
          className="flex items-center gap-2 pr-1 rounded-md hover:opacity-80 transition-opacity cursor-pointer shrink-0"
        >
          <img
            src="./favicon.svg"
            alt=""
            className="w-5 h-5 rounded-[4px] ring-1 ring-black/10 dark:ring-[#27272a]"
          />
          <span className="font-semibold text-sm tracking-tight hidden sm:inline">
            {t.appName}
          </span>
        </button>

        <div className="h-4 w-px bg-zinc-200 dark:bg-[#27272a] hidden sm:block" />

        <button
          type="button"
          onClick={toggleSidebar}
          title={t.toggleSidebar}
          aria-label={t.toggleSidebar}
          className={`p-1.5 rounded-md transition-colors cursor-pointer shrink-0 ${
            sidebarOpen
              ? 'bg-zinc-200/75 dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa]'
              : 'text-zinc-500 dark:text-[#a1a1aa] hover:bg-zinc-200/50 dark:hover:bg-[#18181c] dark:hover:text-white'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="hidden md:flex items-center gap-2 min-w-0">
          <span
            className="text-xs font-medium text-zinc-700 dark:text-[#a1a1aa] truncate max-w-[150px]"
            title={fileName ?? ''}
          >
            {fileName}
          </span>
          {editsCount > 0 && (
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 dark:text-[#71717a] shrink-0">
              · {t.editsCount(editsCount)}
            </span>
          )}
        </div>
      </div>

      {/* Center: Primary Editing & Document Tools */}
      <div className="flex items-center gap-0.5 bg-zinc-100 dark:bg-[#09090b] border border-zinc-200 dark:border-[#27272a] rounded-lg p-0.5 overflow-x-auto">
        {toolBtn('select', <MousePointer2 className="w-3.5 h-3.5" />, t.toolSelect, t.toolSelectShort, 'V')}
        {toolBtn('text', <Type className="w-3.5 h-3.5" />, t.toolText, t.toolTextShort, 'T')}
        {toolBtn('whiteout', <Eraser className="w-3.5 h-3.5" />, t.toolWhiteout, t.toolWhiteoutShort, 'W')}
        {toolBtn('image', <ImagePlus className="w-3.5 h-3.5" />, t.toolImage, t.toolImageShort, 'I', () => {
          imgInputRef.current?.click();
        })}
        {toolBtn('signature', <Stamp className="w-3.5 h-3.5" />, t.toolStamps, t.toolStampsShort, 'S', () => {
          setSignatureModalOpen(true);
        })}

        <input
          ref={imgInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onInsertImage(f);
            e.target.value = '';
          }}
        />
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

        <div className="h-4 w-px bg-zinc-300/80 dark:bg-[#27272a] mx-1" />

        <button
          type="button"
          disabled={ocrState.running}
          onClick={onRunOcrActivePage}
          title={t.toolOcr}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[5px] text-xs font-medium text-zinc-700 dark:text-[#a1a1aa] hover:bg-zinc-200/70 dark:hover:bg-[#18181c] dark:hover:text-white transition-colors cursor-pointer disabled:opacity-50"
        >
          {ocrState.running ? (
            <span className="w-3.5 h-3.5 border-2 border-zinc-500 dark:border-[#a1a1aa] border-t-transparent rounded-full animate-spin" />
          ) : (
            <ScanText className="w-3.5 h-3.5" />
          )}
          <span className="hidden lg:inline tabular-nums">
            {ocrState.running
              ? `${Math.round(ocrState.progress * 100)}%`
              : 'OCR'}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenPhotoToPdf}
          title={t.photoToPdfTitle}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[5px] text-xs font-medium text-zinc-700 dark:text-[#a1a1aa] hover:bg-zinc-200/70 dark:hover:bg-[#18181c] dark:hover:text-white transition-colors cursor-pointer"
        >
          <Camera className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">{t.photoToPdfBtn}</span>
        </button>

        <div className="h-4 w-px bg-zinc-300/80 dark:bg-[#27272a] mx-1 hidden sm:block" />

        {/* Page Merge & Split */}
        <button
          type="button"
          onClick={() => mergeInputRef.current?.click()}
          title={t.mergePdfTitle}
          aria-label={t.mergePdfTitle}
          className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-[5px] text-xs font-medium text-zinc-700 dark:text-[#a1a1aa] hover:bg-zinc-200/70 dark:hover:bg-[#18181c] dark:hover:text-white transition-colors cursor-pointer"
        >
          <FilePlus2 className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">{t.mergePdfBtn}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSplit}
          title={t.splitPdfTitle}
          aria-label={t.splitPdfTitle}
          className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-[5px] text-xs font-medium text-zinc-700 dark:text-[#a1a1aa] hover:bg-zinc-200/70 dark:hover:bg-[#18181c] dark:hover:text-white transition-colors cursor-pointer"
        >
          <Scissors className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">{t.splitPdfBtn}</span>
        </button>

        {/* Visual PDF Diff & Compress/Export */}
        <button
          type="button"
          onClick={onOpenCompare}
          title={t.compareTitle}
          aria-label={t.compareTitle}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[5px] text-xs font-medium text-zinc-700 dark:text-[#a1a1aa] hover:bg-zinc-200/70 dark:hover:bg-[#18181c] dark:hover:text-white transition-colors cursor-pointer"
        >
          <FileDiff className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">{t.compareBtn}</span>
        </button>

        <button
          type="button"
          onClick={onOpenCompressExport}
          title={t.compressExportTitle}
          aria-label={t.compressExportTitle}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-[5px] text-xs font-medium text-zinc-700 dark:text-[#a1a1aa] hover:bg-zinc-200/70 dark:hover:bg-[#18181c] dark:hover:text-white transition-colors cursor-pointer"
        >
          <Minimize2 className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">{t.compressExportBtn}</span>
        </button>

        <button
          type="button"
          onClick={toggleTextHints}
          title={t.highlightText}
          aria-label={t.highlightText}
          className={`p-1.5 rounded-[5px] transition-colors cursor-pointer ${
            showTextHints
              ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs ring-1 ring-black/8 dark:ring-[#3f3f46]'
              : 'text-zinc-400 dark:text-[#71717a] hover:text-zinc-700 dark:hover:text-white'
          }`}
        >
          {showTextHints ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Right: Undo/Redo, Zoom, Locale, Theme, Export */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="hidden sm:flex items-center gap-0.5">
          <button
            type="button"
            disabled={pastCount === 0}
            onClick={undo}
            title={`${t.undo} (Ctrl+Z)`}
            aria-label={t.undo}
            className="p-1.5 rounded-md text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] dark:hover:text-white disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={futureCount === 0}
            onClick={redo}
            title={`${t.redo} (Ctrl+Shift+Z)`}
            aria-label={t.redo}
            className="p-1.5 rounded-md text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] dark:hover:text-white disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="hidden lg:flex items-center gap-0.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-white/[0.03] px-1 py-0.5">
          <button
            type="button"
            onClick={() => setZoom(zoom - 0.15)}
            title={t.zoomOut}
            aria-label={t.zoomOut}
            className="p-1 rounded text-zinc-500 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onFitWidth}
            title={t.zoomFit}
            className="px-1.5 text-[11px] font-mono tabular-nums text-zinc-700 dark:text-[#fafafa] hover:text-zinc-950 dark:hover:text-white cursor-pointer"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom(zoom + 0.15)}
            title={t.zoomIn}
            aria-label={t.zoomIn}
            className="p-1 rounded text-zinc-500 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setLocale(locale === 'ru' ? 'en' : 'ru')}
          className="px-2 py-1 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-white/[0.03] text-[11px] font-medium text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-100 dark:hover:bg-[#18181c] dark:hover:border-[#3f3f46] dark:hover:text-white transition-colors cursor-pointer uppercase"
        >
          {locale}
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? t.themeLight : t.themeDark}
          aria-label={theme === 'dark' ? t.themeLight : t.themeDark}
          className="p-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-white/[0.03] text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-100 dark:hover:bg-[#18181c] dark:hover:border-[#3f3f46] dark:hover:text-white transition-colors cursor-pointer"
        >
          {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          disabled={isExporting}
          onClick={onExport}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
        >
          {isExporting ? (
            <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          <span className="hidden sm:inline">
            {isExporting ? t.exporting : t.downloadPdf}
          </span>
        </button>
      </div>
    </header>
  );
};
