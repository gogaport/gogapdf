import React, { useRef } from 'react';
import {
  Download,
  Eraser,
  Eye,
  EyeOff,
  ImagePlus,
  Moon,
  MousePointer2,
  PanelLeft,
  PenTool,
  Redo2,
  ScanText,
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
  onExport: () => void;
  onFitWidth: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  onCloseFile,
  onInsertImage,
  onRunOcrActivePage,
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
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[5px] text-xs font-medium transition-colors cursor-pointer ${
          active
            ? 'bg-white dark:bg-neutral-700 text-neutral-950 dark:text-neutral-50 shadow-2xs ring-1 ring-black/8 dark:ring-white/10'
            : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
        }`}
      >
        {icon}
        <span className="hidden xl:inline">{shortLabel}</span>
      </button>
    );
  };

  return (
    <header className="h-12 shrink-0 border-b border-neutral-200 dark:border-neutral-800 bg-[#fafaf9] dark:bg-[#171716] px-3 flex items-center justify-between gap-2 z-30 select-none">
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
            className="w-5 h-5 rounded-[4px] ring-1 ring-black/10 dark:ring-white/15"
          />
          <span className="font-semibold text-sm tracking-tight hidden sm:inline">
            {t.appName}
          </span>
        </button>

        <div className="h-4 w-px bg-neutral-200 dark:bg-neutral-800 hidden sm:block" />

        <button
          type="button"
          onClick={toggleSidebar}
          title={t.toggleSidebar}
          aria-label={t.toggleSidebar}
          className={`p-1.5 rounded-md transition-colors cursor-pointer shrink-0 ${
            sidebarOpen
              ? 'bg-neutral-200/75 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100'
              : 'text-neutral-500 hover:bg-neutral-200/50 dark:hover:bg-neutral-800/70'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="hidden md:flex items-center gap-2 min-w-0">
          <span
            className="text-xs font-medium text-neutral-700 dark:text-neutral-300 truncate max-w-[180px]"
            title={fileName ?? ''}
          >
            {fileName}
          </span>
          {editsCount > 0 && (
            <span className="text-[11px] font-mono tabular-nums text-neutral-400 dark:text-neutral-500 shrink-0">
              · {t.editsCount(editsCount)}
            </span>
          )}
        </div>
      </div>

      {/* Center: Primary Editing Tools */}
      <div className="flex items-center gap-0.5 bg-neutral-200/60 dark:bg-neutral-900 border border-neutral-200/90 dark:border-neutral-800 rounded-lg p-0.5">
        {toolBtn('select', <MousePointer2 className="w-3.5 h-3.5" />, t.toolSelect, t.toolSelectShort, 'V')}
        {toolBtn('text', <Type className="w-3.5 h-3.5" />, t.toolText, t.toolTextShort, 'T')}
        {toolBtn('whiteout', <Eraser className="w-3.5 h-3.5" />, t.toolWhiteout, t.toolWhiteoutShort, 'W')}
        {toolBtn('image', <ImagePlus className="w-3.5 h-3.5" />, t.toolImage, t.toolImageShort, 'I', () => {
          imgInputRef.current?.click();
        })}
        {toolBtn('signature', <PenTool className="w-3.5 h-3.5" />, t.toolSignature, t.toolSignatureShort, 'S', () => {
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

        <div className="h-4 w-px bg-neutral-300/80 dark:bg-neutral-700 mx-1" />

        <button
          type="button"
          disabled={ocrState.running}
          onClick={onRunOcrActivePage}
          title={t.toolOcr}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[5px] text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
        >
          {ocrState.running ? (
            <span className="w-3.5 h-3.5 border-2 border-neutral-500 border-t-transparent rounded-full animate-spin" />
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
          onClick={toggleTextHints}
          title={t.highlightText}
          aria-label={t.highlightText}
          className={`p-1.5 rounded-[5px] transition-colors cursor-pointer ${
            showTextHints
              ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 shadow-2xs ring-1 ring-black/8 dark:ring-white/10'
              : 'text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200'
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
            className="p-1.5 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={futureCount === 0}
            onClick={redo}
            title={`${t.redo} (Ctrl+Shift+Z)`}
            aria-label={t.redo}
            className="p-1.5 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="hidden lg:flex items-center gap-0.5 rounded-md border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-1 py-0.5">
          <button
            type="button"
            onClick={() => setZoom(zoom - 0.15)}
            title={t.zoomOut}
            aria-label={t.zoomOut}
            className="p-1 rounded text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onFitWidth}
            title={t.zoomFit}
            className="px-1.5 text-[11px] font-mono tabular-nums text-neutral-700 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom(zoom + 0.15)}
            title={t.zoomIn}
            aria-label={t.zoomIn}
            className="p-1 rounded text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setLocale(locale === 'ru' ? 'en' : 'ru')}
          className="px-2 py-1 rounded-md border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-[11px] font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer uppercase"
        >
          {locale}
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? t.themeLight : t.themeDark}
          aria-label={theme === 'dark' ? t.themeLight : t.themeDark}
          className="p-1.5 rounded-md border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
        >
          {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          disabled={isExporting}
          onClick={onExport}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-neutral-900 hover:bg-neutral-800 dark:bg-neutral-100 dark:hover:bg-white text-white dark:text-neutral-900 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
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
