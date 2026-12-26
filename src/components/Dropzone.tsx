import React, { useRef, useState } from 'react';
import { Camera, FileDiff, FileUp, Moon, Sun } from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import { isSafeRasterImageFile } from '../engine/fileSafety';

interface DropzoneProps {
  onFileSelected: (file: File) => void;
  onOpenPhotoToPdf: (files?: File[]) => void;
  onOpenCompare: () => void;
  onTrySample: () => void;
  isLoading: boolean;
}

export const Dropzone: React.FC<DropzoneProps> = ({
  onFileSelected,
  onOpenPhotoToPdf,
  onOpenCompare,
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
    const list = Array.from(files);
    const first = list[0];
    if (isSafeRasterImageFile(first)) {
      onOpenPhotoToPdf(list.filter(isSafeRasterImageFile));
    } else {
      onFileSelected(first);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#fafafa] dark:bg-[#09090b] text-zinc-900 dark:text-[#fafafa]">
      {/* Compact utility titlebar */}
      <header className="h-12 shrink-0 border-b border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] px-4 sm:px-6 flex items-center justify-between">
        <div className="flex items-center gap-2 select-none">
          <img
            src="./favicon.svg"
            alt=""
            className="w-5 h-5 rounded-[4px] ring-1 ring-black/10 dark:ring-[#27272a]"
          />
          <span className="font-semibold text-sm tracking-tight">{t.appName}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center rounded-md bg-zinc-200/70 dark:bg-[#09090b] dark:border dark:border-[#27272a] p-0.5 text-[11px] font-medium">
            <button
              type="button"
              onClick={() => setLocale('ru')}
              className={`px-2 py-0.5 rounded-[4px] transition-colors cursor-pointer ${
                locale === 'ru'
                  ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white'
              }`}
            >
              RU
            </button>
            <button
              type="button"
              onClick={() => setLocale('en')}
              className={`px-2 py-0.5 rounded-[4px] transition-colors cursor-pointer ${
                locale === 'en'
                  ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white'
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
            className="w-7 h-7 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-white/[0.03] flex items-center justify-center text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-100 dark:hover:bg-[#18181c] dark:hover:border-[#3f3f46] dark:hover:text-white transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </header>

      {/* Focused start workspace */}
      <main className="flex-1 flex flex-col justify-center px-5 py-10 max-w-[540px] mx-auto w-full">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-zinc-900 dark:text-[#fafafa]">
            {t.tagline}
          </h1>
          <p className="mt-1.5 text-sm text-zinc-500 dark:text-[#a1a1aa] leading-relaxed">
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
              ? 'border-blue-500 dark:border-[#60a5fa] bg-blue-50/50 dark:bg-[#18181c]'
              : 'border-zinc-300 dark:border-[#27272a] bg-white dark:bg-[#121215] hover:border-zinc-400 dark:hover:border-[#3f3f46] dark:hover:bg-[#18181c]'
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

          <div className="mx-auto w-8 h-8 flex items-center justify-center text-zinc-400 dark:text-[#71717a] mb-3">
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-zinc-500 dark:border-[#a1a1aa] border-t-transparent rounded-full animate-spin" />
            ) : (
              <FileUp className="w-5 h-5" strokeWidth={1.75} />
            )}
          </div>

          <p className="text-sm font-medium text-zinc-900 dark:text-[#fafafa]">
            {t.dropTitle}
          </p>
          <p className="mt-1 text-xs font-mono text-zinc-400 dark:text-[#71717a]">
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
              className="px-3.5 py-2 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              {t.chooseFile}
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={() => onOpenPhotoToPdf()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-zinc-300 dark:border-[#3f3f46] bg-white dark:bg-[#18181c] hover:bg-zinc-100 dark:hover:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              <Camera className="w-3.5 h-3.5 text-[#3b82f6] dark:text-[#60a5fa]" />
              <span>{t.photoToPdfBtn}</span>
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onOpenCompare}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-zinc-300 dark:border-[#3f3f46] bg-white dark:bg-[#18181c] hover:bg-zinc-100 dark:hover:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              <FileDiff className="w-3.5 h-3.5 text-zinc-500 dark:text-[#a1a1aa]" />
              <span>{t.compareBtn}</span>
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onTrySample}
              className="px-3.5 py-2 rounded-md border border-zinc-200 dark:border-[#27272a] bg-transparent dark:bg-white/[0.03] hover:bg-zinc-100 dark:hover:bg-[#18181c] dark:hover:border-[#3f3f46] text-zinc-700 dark:text-[#a1a1aa] dark:hover:text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              {t.trySample}
            </button>
          </div>
        </div>

        {/* Quiet capability list */}
        <dl className="mt-7 divide-y divide-zinc-200/90 dark:divide-[#27272a] border-t border-b border-zinc-200/90 dark:border-[#27272a] text-xs">
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-zinc-800 dark:text-[#fafafa]">
              {t.featEditTitle}
            </dt>
            <dd className="text-zinc-500 dark:text-[#a1a1aa] leading-relaxed">
              {t.featEditDesc}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-zinc-800 dark:text-[#fafafa]">
              {t.featPhotoTitle}
            </dt>
            <dd className="text-zinc-500 dark:text-[#a1a1aa] leading-relaxed">
              {t.featPhotoDesc}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-zinc-800 dark:text-[#fafafa]">
              {t.featOcrTitle}
            </dt>
            <dd className="text-zinc-500 dark:text-[#a1a1aa] leading-relaxed">
              {t.featOcrDesc}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-zinc-800 dark:text-[#fafafa]">
              {t.featToolsTitle}
            </dt>
            <dd className="text-zinc-500 dark:text-[#a1a1aa] leading-relaxed">
              {t.featToolsDesc}
            </dd>
          </div>
          <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-4">
            <dt className="sm:w-32 shrink-0 font-medium text-zinc-800 dark:text-[#fafafa]">
              {t.featDiffTitle}
            </dt>
            <dd className="text-zinc-500 dark:text-[#a1a1aa] leading-relaxed">
              {t.featDiffDesc}
            </dd>
          </div>
        </dl>
      </main>

      <footer className="px-5 py-4 max-w-[540px] mx-auto w-full flex items-center justify-between text-[11px] text-zinc-400 dark:text-[#71717a]">
        <span>{t.footerNote}</span>
        <span className="font-mono">pdf.gogaportwine.online</span>
      </footer>
    </div>
  );
};
