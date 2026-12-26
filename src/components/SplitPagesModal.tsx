import React, { useEffect, useState } from 'react';
import { Download, Scissors, X } from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import { formatPageRange, parsePageRange } from '../engine/pageRange';

interface SplitPagesModalProps {
  open: boolean;
  onClose: () => void;
  onExtract: (pageIndices: number[]) => Promise<void>;
}

export const SplitPagesModal: React.FC<SplitPagesModalProps> = ({
  open,
  onClose,
  onExtract,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const pages = useEditorStore((s) => s.pages);
  const activePageIndex = useEditorStore((s) => s.activePageIndex);
  const t = getT(locale);

  const [rangeInput, setRangeInput] = useState('');
  const [selectedSet, setSelectedSet] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      const initial = new Set<number>([activePageIndex]);
      setSelectedSet(initial);
      setRangeInput(`${activePageIndex + 1}`);
      setBusy(false);
    }
  }, [open, activePageIndex]);

  if (!open) return null;

  const totalPages = pages.length;
  const parsed = parsePageRange(rangeInput, totalPages);
  const validPages = parsed.error ? [] : parsed.pages;

  const handleRangeChange = (val: string) => {
    setRangeInput(val);
    const res = parsePageRange(val, totalPages);
    if (!res.error) {
      setSelectedSet(new Set(res.pages));
    } else if (!val.trim()) {
      setSelectedSet(new Set());
    }
  };

  const togglePage = (idx: number) => {
    const next = new Set(selectedSet);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    setSelectedSet(next);
    setRangeInput(formatPageRange(Array.from(next)));
  };

  const selectAll = () => {
    const all = pages.map((p) => p.pageIndex);
    setSelectedSet(new Set(all));
    setRangeInput(totalPages > 1 ? `1-${totalPages}` : '1');
  };

  const selectCurrent = () => {
    setSelectedSet(new Set([activePageIndex]));
    setRangeInput(`${activePageIndex + 1}`);
  };

  const clearSelection = () => {
    setSelectedSet(new Set());
    setRangeInput('');
  };

  const handleDownload = async () => {
    if (validPages.length === 0 || busy) return;
    setBusy(true);
    try {
      await onExtract(validPages);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-lg bg-white dark:bg-[#121215] border border-zinc-200 dark:border-[#27272a] shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#27272a] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Scissors className="w-4 h-4 text-zinc-500 dark:text-[#a1a1aa]" />
            <h2 className="font-semibold text-sm">{t.splitPdfTitle}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.sigCancel}
            className="p-1 rounded-md text-zinc-400 dark:text-[#71717a] hover:text-zinc-700 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <p className="text-xs text-zinc-500 dark:text-[#a1a1aa] leading-relaxed">
            {t.splitModalDesc}
          </p>

          {/* Page range input */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-zinc-700 dark:text-[#e4e4e7]">
                {t.splitRangeLabel}
              </label>
              <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={selectAll}
                  className="text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white cursor-pointer"
                >
                  {t.splitSelectAll}
                </button>
                <span className="text-zinc-300 dark:text-[#3f3f46]">·</span>
                <button
                  type="button"
                  onClick={selectCurrent}
                  className="text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white cursor-pointer"
                >
                  {t.splitSelectCurrent}
                </button>
                <span className="text-zinc-300 dark:text-[#3f3f46]">·</span>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white cursor-pointer"
                >
                  {t.splitClearSelection}
                </button>
              </div>
            </div>
            <input
              type="text"
              value={rangeInput}
              onChange={(e) => handleRangeChange(e.target.value)}
              placeholder={t.splitRangePlaceholder}
              className="w-full px-3 py-2 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs font-mono text-zinc-900 dark:text-[#fafafa] focus:outline-none focus:ring-2 focus:ring-zinc-900/15 dark:focus:ring-[#60a5fa]/35"
            />
            {rangeInput.trim().length > 0 && parsed.error && (
              <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                {t.splitInvalidRange}
              </p>
            )}
          </div>

          {/* Clickable page grid */}
          <div className="max-h-44 overflow-y-auto p-2 rounded-md border border-zinc-200 dark:border-[#27272a] bg-zinc-50/70 dark:bg-[#09090b]">
            <div className="grid grid-cols-6 sm:grid-cols-8 gap-1.5">
              {pages.map((p) => {
                const isSelected = selectedSet.has(p.pageIndex);
                return (
                  <button
                    key={p.pageIndex}
                    type="button"
                    onClick={() => togglePage(p.pageIndex)}
                    className={`h-8 rounded text-xs font-mono tabular-nums transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-zinc-900 dark:bg-[#60a5fa] text-white dark:text-zinc-950 font-semibold'
                        : 'bg-white dark:bg-[#18181c] text-zinc-600 dark:text-[#a1a1aa] border border-zinc-200 dark:border-[#27272a] hover:border-zinc-400 dark:hover:border-[#3f3f46]'
                    }`}
                  >
                    {p.pageIndex + 1}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-md text-xs font-medium text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] dark:hover:text-white cursor-pointer"
            >
              {t.sigCancel}
            </button>
            <button
              type="button"
              disabled={validPages.length === 0 || busy}
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default transition-colors"
            >
              {busy ? (
                <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>{t.splitDownloadBtn(validPages.length)}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
