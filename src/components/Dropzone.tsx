import React, { useRef, useState } from 'react';
import {
  FileText,
  Moon,
  PenTool,
  ScanText,
  ShieldCheck,
  Sparkles,
  Sun,
  Type,
  Upload,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';

interface DropzoneProps {
  onFileSelected: (file: File) => void;
  onTrySample: () => void;
  isLoading: boolean;
}

export const Dropzone: React.FC<DropzoneProps> = ({
  onFileSelected,
  onTrySample,
  isLoading,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const setLocale = useEditorStore((s) => s.setLocale);
  const theme = useEditorStore((s) => s.theme);
  const toggleTheme = useEditorStore((s) => s.toggleTheme);
  const t = getT(locale);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    onFileSelected(files[0]);
  };

  return (
    <div className="min-h-screen flex flex-col bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 transition-colors">
      {/* Minimal Header */}
      <header className="w-full max-w-5xl mx-auto px-6 h-16 flex items-center justify-between">
        <div className="flex items-center gap-2.5 select-none">
          <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center shadow-sm shadow-blue-600/25">
            <FileText className="w-4 h-4 text-white" strokeWidth={2.2} />
          </div>
          <span className="font-bold text-lg tracking-tight">{t.appName}</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-0.5 text-xs font-medium">
            <button
              type="button"
              onClick={() => setLocale('ru')}
              className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                locale === 'ru'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              RU
            </button>
            <button
              type="button"
              onClick={() => setLocale('en')}
              className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                locale === 'en'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              EN
            </button>
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t.themeLight : t.themeDark}
            className="w-9 h-9 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Hero + Drop Area */}
      <main className="flex-1 flex flex-col items-center justify-center px-6 py-10 max-w-4xl mx-auto w-full">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 text-xs font-medium mb-6">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>{t.privacyBadge}</span>
        </div>

        <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-center leading-tight max-w-2xl">
          {t.tagline}
        </h1>
        <p className="mt-4 text-center text-zinc-500 dark:text-zinc-400 text-sm sm:text-base max-w-xl leading-relaxed">
          {t.subtitle}
        </p>

        {/* Dropzone Box */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
          onClick={() => !isLoading && fileInputRef.current?.click()}
          className={`mt-8 w-full max-w-xl rounded-2xl border-2 border-dashed p-10 sm:p-12 text-center transition-all cursor-pointer select-none ${
            dragging
              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30 scale-[1.01]'
              : 'border-zinc-300 dark:border-zinc-700/80 bg-white dark:bg-zinc-900/70 hover:border-blue-400 dark:hover:border-blue-500/70 hover:bg-zinc-50/60 dark:hover:bg-zinc-900'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf,image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-950/70 border border-blue-100 dark:border-blue-900 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
            {isLoading ? (
              <div className="w-6 h-6 border-2 border-blue-600 dark:border-blue-400 border-t-transparent rounded-full animate-spin" />
            ) : (
              <Upload className="w-6 h-6" />
            )}
          </div>

          <p className="text-base sm:text-lg font-semibold">{t.dropTitle}</p>
          <p className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
            {t.dropSubtitle}
          </p>

          <div
            className="mt-6 flex flex-wrap items-center justify-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              disabled={isLoading}
              onClick={() => fileInputRef.current?.click()}
              className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white text-sm font-medium shadow-sm shadow-blue-600/20 transition-all cursor-pointer disabled:opacity-50"
            >
              {t.chooseFile}
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onTrySample}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-200 text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4 text-blue-500" />
              <span>{t.trySample}</span>
            </button>
          </div>
        </div>

        {/* 3 Clean Feature Highlights */}
        <div className="mt-12 grid grid-cols-1 sm:grid-cols-3 gap-4 w-full">
          <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white/80 dark:bg-zinc-900/50 p-5">
            <div className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-3">
              <Type className="w-4 h-4" />
            </div>
            <h3 className="font-semibold text-sm">{t.featEditTitle}</h3>
            <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {t.featEditDesc}
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white/80 dark:bg-zinc-900/50 p-5">
            <div className="w-9 h-9 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-3">
              <ScanText className="w-4 h-4" />
            </div>
            <h3 className="font-semibold text-sm">{t.featOcrTitle}</h3>
            <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {t.featOcrDesc}
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white/80 dark:bg-zinc-900/50 p-5">
            <div className="w-9 h-9 rounded-lg bg-violet-50 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 flex items-center justify-center mb-3">
              <PenTool className="w-4 h-4" />
            </div>
            <h3 className="font-semibold text-sm">{t.featToolsTitle}</h3>
            <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {t.featToolsDesc}
            </p>
          </div>
        </div>
      </main>

      <footer className="py-5 text-center text-xs text-zinc-400 dark:text-zinc-600">
        {t.appName} · pdf.gogaportwine.online
      </footer>
    </div>
  );
};
