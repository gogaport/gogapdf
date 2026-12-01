import React, { useRef, useState } from 'react';
import { FileUp, Moon, Sun } from 'lucide-react';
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
    <div className="min-h-screen flex flex-col bg-[#f4f4f1] dark:bg-[#121211] text-neutral-900 dark:text-neutral-100">
      {/* Compact utility titlebar */}
      <header className="h-12 shrink-0 border-b border-neutral-200 dark:border-neutral-800 bg-[#fafaf9] dark:bg-[#171716] px-4 sm:px-6 flex items-center justify-between">
        <div className="flex items-center gap-2 select-none">
          <img
            src="./favicon.svg"
            alt=""
            className="w-5 h-5 rounded-[4px] ring-1 ring-black/10 dark:ring-white/15"
          />
          <span className="font-semibold text-sm tracking-tight">{t.appName}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center rounded-md bg-neutral-200/70 dark:bg-neutral-800/80 p-0.5 text-[11px] font-medium">
            <button
              type="button"
              onClick={() => setLocale('ru')}
              className={`px-2 py-0.5 rounded-[4px] transition-colors cursor-pointer ${
                locale === 'ru'
                  ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 shadow-2xs'
                  : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
              }`}
            >
              RU
            </button>
            <button
              type="button"
              onClick={() => setLocale('en')}
              className={`px-2 py-0.5 rounded-[4px] transition-colors cursor-pointer ${
                locale === 'en'
                  ? 'bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 shadow-2xs'
                  : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
              }`}
            >
              EN
            </button>
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t.themeLight : t.themeDark}
            aria-label={theme === 'dark' ? t.themeLight : t.themeDark}
            className="w-7 h-7 rounded-md border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </header>

      {/* Focused start workspace */}
      <main className="flex-1 flex flex-col justify-center px-5 py-10 max-w-[540px] mx-auto w-full">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
            {t.tagline}
          </h1>
          <p className="mt-1.5 text-sm text-neutral-500 dark:text-neutral-400 leading-relaxed">
            {t.subtitle}
          </p>
        </div>

        {/* File Drop Area */}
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
          className={`mt-6 w-full rounded-lg border border-dashed px-6 py-10 text-center transition-colors cursor-pointer select-none ${
            dragging
              ? 'border-neutral-900 dark:border-neutral-200 bg-neutral-200/50 dark:bg-neutral-800/70'
              : 'border-neutral-300 dark:border-neutral-700 bg-white dark:bg-[#191918] hover:border-neutral-400 dark:hover:border-neutral-600'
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

          <div className="mx-auto w-8 h-8 flex items-center justify-center text-neutral-400 dark:text-neutral-500 mb-3">
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-neutral-500 dark:border-neutral-400 border-t-transparent rounded-full animate-spin" />
            ) : (
              <FileUp className="w-5 h-5" strokeWidth={1.75} />
            )}
          </div>

          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
            {t.dropTitle}
          </p>
          <p className="mt-1 text-xs font-mono text-neutral-400 dark:text-neutral-500">
            {t.dropSubtitle}
          </p>

          <div
            className="mt-5 flex flex-wrap items-center justify-center gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              disabled={isLoading}
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 rounded-md bg-neutral-900 hover:bg-neutral-800 dark:bg-neutral-100 dark:hover:bg-white text-white dark:text-neutral-900 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              {t.chooseFile}
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onTrySample}
              className="px-3.5 py-2 rounded-md border border-neutral-200 dark:border-neutral-700 bg-transparent hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-700 dark:text-neutral-300 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              {t.trySample}
            </button>
          </div>
        </div>

        {/* Quiet capability list */}
        <dl className="mt-7 divide-y divide-neutral-200/90 dark:divide-neutral-800 border-t border-b border-neutral-200/90 dark:border-neutral-800 text-xs">
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-neutral-800 dark:text-neutral-200">
              {t.featEditTitle}
            </dt>
            <dd className="text-neutral-500 dark:text-neutral-400 leading-relaxed">
              {t.featEditDesc}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-neutral-800 dark:text-neutral-200">
              {t.featOcrTitle}
            </dt>
            <dd className="text-neutral-500 dark:text-neutral-400 leading-relaxed">
              {t.featOcrDesc}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-neutral-800 dark:text-neutral-200">
              {t.featToolsTitle}
            </dt>
            <dd className="text-neutral-500 dark:text-neutral-400 leading-relaxed">
              {t.featToolsDesc}
            </dd>
          </div>
        </dl>
      </main>

      <footer className="px-5 py-4 max-w-[540px] mx-auto w-full flex items-center justify-between text-[11px] text-neutral-400 dark:text-neutral-500">
        <span>{t.footerNote}</span>
        <span className="font-mono">pdf.gogaportwine.online</span>
      </footer>
    </div>
  );
};
