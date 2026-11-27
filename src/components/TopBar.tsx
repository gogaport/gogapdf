import React, { useRef } from 'react';
import {
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileText,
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
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
          active
            ? 'bg-blue-600 text-white shadow-xs'
            : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
        }`}
      >
        {icon}
        <span className="hidden xl:inline">{label.split(' ')[0]}</span>
      </button>
    );
  };

  return (
    <header className="h-14 shrink-0 border-b border-zinc-200/90 dark:border-zinc-800/90 bg-white/95 dark:bg-zinc-950/95 backdrop-blur-md px-3 flex items-center justify-between gap-2 z-30 select-none">
      {/* Left: Brand, Sidebar toggle, Filename */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onCloseFile}
          title={t.openAnother}
          className="flex items-center gap-2 pr-1 rounded-lg hover:opacity-85 transition-opacity cursor-pointer shrink-0"
        >
          <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center text-white shadow-xs">
            <FileText className="w-3.5 h-3.5" strokeWidth={2.3} />
          </div>
          <span className="font-bold text-sm tracking-tight hidden sm:inline">
            {t.appName}
          </span>
        </button>

        <div className="h-4 w-px bg-zinc-200 dark:bg-zinc-800 hidden sm:block" />

        <button
          type="button"
          onClick={toggleSidebar}
          title={t.toggleSidebar}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
            sidebarOpen
              ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
              : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="hidden md:flex items-center gap-2 min-w-0">
          <span
            className="text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate max-w-[170px]"
            title={fileName ?? ''}
          >
            {fileName}
          </span>
          {editsCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/60 shrink-0">
              {t.editsCount(editsCount)}
            </span>
          )}
        </div>
      </div>

      {/* Center: Primary Editing Tools */}
      <div className="flex items-center gap-1 bg-zinc-100/80 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 rounded-xl p-1">
        {toolBtn('select', <MousePointer2 className="w-4 h-4" />, t.toolSelect, 'V')}
        {toolBtn('text', <Type className="w-4 h-4" />, t.toolText, 'T')}
        {toolBtn('whiteout', <Eraser className="w-4 h-4" />, t.toolWhiteout, 'W')}
        {toolBtn('image', <ImagePlus className="w-4 h-4" />, t.toolImage, 'I', () => {
          imgInputRef.current?.click();
        })}
        {toolBtn('signature', <PenTool className="w-4 h-4" />, t.toolSignature, 'S', () => {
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

        <div className="h-4 w-px bg-zinc-200 dark:bg-zinc-700 mx-0.5" />

        <button
          type="button"
          disabled={ocrState.running}
          onClick={onRunOcrActivePage}
          title={t.toolOcr}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-100/70 dark:hover:bg-amber-950/60 transition-colors cursor-pointer disabled:opacity-60"
        >
          {ocrState.running ? (
            <span className="w-3.5 h-3.5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
          ) : (
            <ScanText className="w-4 h-4" />
          )}
          <span className="hidden lg:inline">
            {ocrState.running
              ? `${Math.round(ocrState.progress * 100)}%`
              : 'OCR'}
          </span>
        </button>

        <button
          type="button"
          onClick={toggleTextHints}
          title={t.highlightText}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
            showTextHints
              ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50'
              : 'text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
          }`}
        >
          {showTextHints ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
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
            className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={futureCount === 0}
            onClick={redo}
            title={`${t.redo} (Ctrl+Shift+Z)`}
            className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </div>

        <div className="hidden lg:flex items-center gap-0.5 rounded-lg border border-zinc-200 dark:border-zinc-800 px-1 py-0.5">
          <button
            type="button"
            onClick={() => setZoom(zoom - 0.15)}
            title={t.zoomOut}
            className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onFitWidth}
            title={t.zoomFit}
            className="px-1.5 text-[11px] font-medium tabular-nums text-zinc-700 dark:text-zinc-300 hover:text-blue-600 cursor-pointer"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom(zoom + 0.15)}
            title={t.zoomIn}
            className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setLocale(locale === 'ru' ? 'en' : 'ru')}
          className="px-2 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer uppercase"
        >
          {locale}
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? t.themeLight : t.themeDark}
          className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          disabled={isExporting}
          onClick={onExport}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white text-xs font-medium shadow-xs shadow-blue-600/25 transition-all cursor-pointer disabled:opacity-60"
        >
          {isExporting ? (
            <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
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
