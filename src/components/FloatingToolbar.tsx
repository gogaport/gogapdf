import React from 'react';
import {
  Bold,
  Italic,
  Minus,
  Pipette,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { CoverMode, FontFamily, OverlayItem, TextBlock } from '../types/editor';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import { getPageCanvas } from '../engine/canvasRegistry';
import { sampleBackgroundHex } from '../engine/backgroundPatch';

interface FloatingToolbarProps {
  pageIndex: number;
  pageWidth: number;
  scale: number;
  selectedTextBlock?: TextBlock;
  selectedOverlay?: OverlayItem;
}

export const FloatingToolbar: React.FC<FloatingToolbarProps> = ({
  pageIndex,
  pageWidth,
  scale,
  selectedTextBlock,
  selectedOverlay,
}) => {
  const locale = useEditorStore((s) => s.locale);
  const updateTextBlock = useEditorStore((s) => s.updateTextBlock);
  const resetTextBlock = useEditorStore((s) => s.resetTextBlock);
  const deleteTextBlock = useEditorStore((s) => s.deleteTextBlock);
  const updateOverlay = useEditorStore((s) => s.updateOverlay);
  const deleteOverlay = useEditorStore((s) => s.deleteOverlay);

  const t = getT(locale);

  if (!selectedTextBlock && !selectedOverlay) return null;

  const anchorX = selectedTextBlock ? selectedTextBlock.x : selectedOverlay!.x;
  const anchorY = selectedTextBlock ? selectedTextBlock.y : selectedOverlay!.y;
  const anchorW = selectedTextBlock ? selectedTextBlock.width : selectedOverlay!.width;

  const scaledTop = anchorY * scale;
  // Float cleanly above the element and its drag grip pill so it never covers either
  const topPx = scaledTop - 58;

  const pagePxWidth = pageWidth * scale;
  const estToolbarW = selectedOverlay?.kind === 'image' ? 96 : 430;
  const centerPx = (anchorX + anchorW / 2) * scale;
  const leftPx = Math.max(
    4,
    Math.min(Math.max(4, pagePxWidth - estToolbarW - 4), centerPx - estToolbarW / 2)
  );

  const keepFocus = (e: React.MouseEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag !== 'INPUT' && tag !== 'SELECT') {
      e.preventDefault();
    }
    e.stopPropagation();
  };

  const containerStyle: React.CSSProperties = {
    top: `${topPx}px`,
    left: `${leftPx}px`,
  };

  const renderFontOptions = () => (
    <>
      <option value="arial">{t.fontArial}</option>
      <option value="times">{t.fontTimes}</option>
      <option value="modern">{t.fontModern}</option>
      <option value="georgia">{t.fontGeorgia}</option>
      <option value="mono">{t.fontMono}</option>
    </>
  );

  // --- TEXT BLOCK TOOLBAR ---
  if (selectedTextBlock) {
    const b = selectedTextBlock;
    return (
      <div
        style={containerStyle}
        onMouseDown={keepFocus}
        onClick={(e) => e.stopPropagation()}
        className="absolute z-40 flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-lg shadow-black/12 text-zinc-700 dark:text-zinc-200 whitespace-nowrap"
      >
        {/* Font family */}
        <select
          value={b.fontFamily}
          onChange={(e) =>
            updateTextBlock(
              pageIndex,
              b.id,
              { fontFamily: e.target.value as FontFamily },
              true
            )
          }
          className="h-7 px-1.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-xs font-medium outline-none cursor-pointer"
        >
          {renderFontOptions()}
        </select>

        {/* Font size */}
        <div
          title={t.fontSize}
          className="flex items-center rounded-md bg-zinc-100 dark:bg-zinc-800 h-7 px-0.5"
        >
          <button
            type="button"
            onClick={() =>
              updateTextBlock(
                pageIndex,
                b.id,
                { fontSize: Math.max(5, Math.round((b.fontSize - 0.5) * 2) / 2) },
                true
              )
            }
            className="p-1 hover:text-blue-600 cursor-pointer"
          >
            <Minus className="w-3 h-3" />
          </button>
          <span className="px-1 text-xs font-medium tabular-nums min-w-[28px] text-center">
            {b.fontSize}
          </span>
          <button
            type="button"
            onClick={() =>
              updateTextBlock(
                pageIndex,
                b.id,
                { fontSize: Math.min(96, Math.round((b.fontSize + 0.5) * 2) / 2) },
                true
              )
            }
            className="p-1 hover:text-blue-600 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>

        {/* Bold / Italic (all 5 families now have full Bold + Italic TTFs) */}
        <button
          type="button"
          title={t.bold}
          onClick={() => updateTextBlock(pageIndex, b.id, { bold: !b.bold }, true)}
          className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
            b.bold
              ? 'bg-blue-600 text-white'
              : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title={t.italic}
          onClick={() =>
            updateTextBlock(pageIndex, b.id, { italic: !b.italic }, true)
          }
          className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
            b.italic
              ? 'bg-blue-600 text-white'
              : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>

        {/* Text Color */}
        <label
          title={t.textColor}
          className="relative w-7 h-7 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
        >
          <span
            className="w-4 h-4 rounded-full border border-zinc-300 dark:border-zinc-600 shadow-inner"
            style={{ backgroundColor: b.color }}
          />
          <input
            type="color"
            value={b.color}
            onChange={(e) =>
              updateTextBlock(pageIndex, b.id, { color: e.target.value }, true)
            }
            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          />
        </label>

        <div className="h-4 w-px bg-zinc-200 dark:bg-zinc-700 mx-0.5" />

        {/* Background cover mode */}
        <select
          title={t.bgMode}
          value={b.coverMode}
          onChange={(e) =>
            updateTextBlock(
              pageIndex,
              b.id,
              { coverMode: e.target.value as CoverMode },
              true
            )
          }
          className="h-7 px-1.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-[11px] font-medium outline-none cursor-pointer"
        >
          <option value="auto-solid">{t.bgAuto}</option>
          <option value="inpaint">{t.bgInpaint}</option>
          <option value="custom">{t.bgCustom}</option>
          <option value="transparent">{t.bgTransparent}</option>
        </select>

        {b.coverMode === 'custom' && (
          <label className="relative w-7 h-7 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center cursor-pointer">
            <span
              className="w-4 h-4 rounded border border-zinc-300 dark:border-zinc-600"
              style={{ backgroundColor: b.coverColor }}
            />
            <input
              type="color"
              value={b.coverColor}
              onChange={(e) =>
                updateTextBlock(
                  pageIndex,
                  b.id,
                  { coverColor: e.target.value },
                  true
                )
              }
              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
            />
          </label>
        )}

        {(b.isModified || b.isDeleted) && (
          <button
            type="button"
            title={t.resetBlock}
            onClick={() => resetTextBlock(pageIndex, b.id)}
            className="w-7 h-7 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center text-zinc-500 hover:text-blue-600 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          title={t.deleteBlock}
          onClick={() => deleteTextBlock(pageIndex, b.id)}
          className="w-7 h-7 rounded-md hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center text-zinc-500 hover:text-red-600 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  // --- OVERLAY TOOLBAR ---
  if (!selectedOverlay) return null;

  if (selectedOverlay.kind === 'text') {
    const o = selectedOverlay;
    return (
      <div
        style={containerStyle}
        onMouseDown={keepFocus}
        onClick={(e) => e.stopPropagation()}
        className="absolute z-40 flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-lg shadow-black/12 text-zinc-700 dark:text-zinc-200 whitespace-nowrap"
      >
        <select
          value={o.fontFamily}
          onChange={(e) =>
            updateOverlay(
              pageIndex,
              o.id,
              { fontFamily: e.target.value as FontFamily },
              true
            )
          }
          className="h-7 px-1.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-xs font-medium outline-none cursor-pointer"
        >
          {renderFontOptions()}
        </select>

        <div className="flex items-center rounded-md bg-zinc-100 dark:bg-zinc-800 h-7 px-0.5">
          <button
            type="button"
            onClick={() =>
              updateOverlay(
                pageIndex,
                o.id,
                { fontSize: Math.max(6, o.fontSize - 1) },
                true
              )
            }
            className="p-1 hover:text-blue-600 cursor-pointer"
          >
            <Minus className="w-3 h-3" />
          </button>
          <span className="px-1 text-xs font-medium tabular-nums min-w-[24px] text-center">
            {o.fontSize}
          </span>
          <button
            type="button"
            onClick={() =>
              updateOverlay(
                pageIndex,
                o.id,
                { fontSize: Math.min(96, o.fontSize + 1) },
                true
              )
            }
            className="p-1 hover:text-blue-600 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>

        <button
          type="button"
          title={t.bold}
          onClick={() => updateOverlay(pageIndex, o.id, { bold: !o.bold }, true)}
          className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer ${
            o.bold ? 'bg-blue-600 text-white' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title={t.italic}
          onClick={() => updateOverlay(pageIndex, o.id, { italic: !o.italic }, true)}
          className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer ${
            o.italic ? 'bg-blue-600 text-white' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'
          }`}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>

        <label
          title={t.textColor}
          className="relative w-7 h-7 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
        >
          <span
            className="w-4 h-4 rounded-full border border-zinc-300 dark:border-zinc-600"
            style={{ backgroundColor: o.color }}
          />
          <input
            type="color"
            value={o.color}
            onChange={(e) =>
              updateOverlay(pageIndex, o.id, { color: e.target.value }, true)
            }
            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          />
        </label>

        <button
          type="button"
          onClick={() =>
            updateOverlay(
              pageIndex,
              o.id,
              { bgColor: o.bgColor ? null : '#ffffff' },
              true
            )
          }
          className={`px-2 h-7 rounded-md text-[11px] font-medium cursor-pointer ${
            o.bgColor
              ? 'bg-zinc-200 dark:bg-zinc-700'
              : 'hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500'
          }`}
        >
          {o.bgColor ? t.fillBackground : t.noBg}
        </button>

        {o.bgColor && (
          <label className="relative w-7 h-7 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-center cursor-pointer">
            <span
              className="w-4 h-4 rounded border border-zinc-300 dark:border-zinc-600"
              style={{ backgroundColor: o.bgColor }}
            />
            <input
              type="color"
              value={o.bgColor}
              onChange={(e) =>
                updateOverlay(pageIndex, o.id, { bgColor: e.target.value }, true)
              }
              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
            />
          </label>
        )}

        <button
          type="button"
          title={t.deleteBlock}
          onClick={() => deleteOverlay(pageIndex, o.id)}
          className="w-7 h-7 rounded-md hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center text-zinc-500 hover:text-red-600 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  if (selectedOverlay.kind === 'whiteout') {
    const o = selectedOverlay;
    return (
      <div
        style={containerStyle}
        onMouseDown={keepFocus}
        onClick={(e) => e.stopPropagation()}
        className="absolute z-40 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-lg shadow-black/12 text-zinc-700 dark:text-zinc-200 whitespace-nowrap"
      >
        <label
          title={t.whiteoutColor}
          className="relative flex items-center gap-1.5 px-1.5 h-7 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer text-xs font-medium"
        >
          <span
            className="w-4 h-4 rounded border border-zinc-300 dark:border-zinc-600"
            style={{ backgroundColor: o.color }}
          />
          <span>{t.whiteoutColor}</span>
          <input
            type="color"
            value={o.color}
            onChange={(e) =>
              updateOverlay(pageIndex, o.id, { color: e.target.value }, true)
            }
            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          />
        </label>

        <button
          type="button"
          title={t.whiteoutAuto}
          onClick={() => {
            const entry = getPageCanvas(pageIndex);
            if (!entry) return;
            const autoHex = sampleBackgroundHex(
              entry.canvas,
              entry.scale,
              o.x,
              o.y,
              o.width,
              o.height
            );
            updateOverlay(pageIndex, o.id, { color: autoHex }, true);
          }}
          className="inline-flex items-center gap-1 px-2 h-7 rounded-md bg-zinc-100 dark:bg-zinc-800 hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:text-blue-600 text-xs font-medium cursor-pointer"
        >
          <Pipette className="w-3.5 h-3.5" />
          <span>{t.whiteoutAuto}</span>
        </button>

        <button
          type="button"
          title={t.deleteBlock}
          onClick={() => deleteOverlay(pageIndex, o.id)}
          className="w-7 h-7 rounded-md hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center text-zinc-500 hover:text-red-600 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      style={containerStyle}
      onMouseDown={keepFocus}
      onClick={(e) => e.stopPropagation()}
      className="absolute z-40 flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-lg shadow-black/12 text-zinc-700 dark:text-zinc-200"
    >
      <button
        type="button"
        title={t.deleteBlock}
        onClick={() => deleteOverlay(pageIndex, selectedOverlay.id)}
        className="inline-flex items-center gap-1.5 px-2 h-7 rounded-md hover:bg-red-50 dark:hover:bg-red-950/50 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-red-600 cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5" />
        <span>{t.deleteBlock}</span>
      </button>
    </div>
  );
};
