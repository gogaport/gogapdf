import React from 'react';
import {
  Bold,
  Italic,
  Minus,
  Pipette,
  Plus,
  RotateCcw,
  Trash2,
  Underline,
} from 'lucide-react';
import type {
  CoverMode,
  FontFamily,
  OverlayItem,
  TextBlock,
} from '../types/editor';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import { getPageCanvas } from '../engine/canvasRegistry';
import { sampleBackgroundHex } from '../engine/backgroundPatch';
import {
  findDocumentFontVariant,
  getDocumentFont,
} from '../engine/documentFontRegistry';
import { formatWeightLabel } from '../engine/fontInspector';
import { ensureWebFontLoaded } from '../engine/webFontLoader';
import { getRotatedBoxAabb } from '../engine/textGeometry';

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
  const documentFonts = useEditorStore((s) => s.documentFonts);
  const updateTextBlock = useEditorStore((s) => s.updateTextBlock);
  const resetTextBlock = useEditorStore((s) => s.resetTextBlock);
  const deleteTextBlock = useEditorStore((s) => s.deleteTextBlock);
  const updateOverlay = useEditorStore((s) => s.updateOverlay);
  const deleteOverlay = useEditorStore((s) => s.deleteOverlay);

  const t = getT(locale);

  if (!selectedTextBlock && !selectedOverlay) return null;

  const anchorBox = selectedTextBlock
    ? getRotatedBoxAabb(
        selectedTextBlock.x,
        selectedTextBlock.y,
        selectedTextBlock.width,
        selectedTextBlock.height,
        selectedTextBlock.rotation || 0
      )
    : {
        x: selectedOverlay!.x,
        y: selectedOverlay!.y,
        width: selectedOverlay!.width,
        height: selectedOverlay!.height,
      };

  const scaledTop = anchorBox.y * scale;
  // Float cleanly above the element (using rotated AABB for vertical text)
  const topPx = scaledTop - 58;

  const pagePxWidth = pageWidth * scale;
  const estToolbarW = selectedOverlay?.kind === 'image' ? 96 : 480;
  const centerPx = (anchorBox.x + anchorBox.width / 2) * scale;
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

  const resolveSelectedFontValue = (
    docFontId: string | undefined,
    webFontSlug: string | null | undefined,
    fontFamily: FontFamily
  ): { value: string; extraDocOption?: { value: string; label: string } } => {
    if (docFontId) {
      if (documentFonts.some((f) => f.id === docFontId)) {
        return { value: `doc:${docFontId}` };
      }
      const entry = getDocumentFont(docFontId);
      if (entry) {
        // Match deduplicated representative in dropdown if multi-page subset
        const rep = documentFonts.find(
          (f) =>
            entry.baseFamilyName &&
            f.baseFamilyName.toLowerCase() === entry.baseFamilyName.toLowerCase() &&
            f.weight === entry.weight &&
            f.italic === entry.italic
        );
        if (rep) {
          return { value: `doc:${rep.id}` };
        }
        return {
          value: `doc:${entry.id}`,
          extraDocOption: { value: `doc:${entry.id}`, label: entry.displayName },
        };
      }
    }
    if (webFontSlug) {
      // User toggled Bold/Italic on a document font to a variant loaded from Fontsource
      const baseMatch = documentFonts.find((f) => f.webFontSlug === webFontSlug);
      const baseLabel = baseMatch?.baseFamilyName || webFontSlug;
      return {
        value: `web:${webFontSlug}`,
        extraDocOption: { value: `web:${webFontSlug}`, label: baseLabel },
      };
    }
    return { value: `std:${fontFamily}` };
  };

  const renderFontOptions = (
    extraDocOption?: { value: string; label: string },
    extraWeight?: number,
    extraItalic?: boolean
  ) => (
    <>
      {(documentFonts.length > 0 || extraDocOption) && (
        <optgroup label={t.fontGroupDocument}>
          {extraDocOption && (
            <option value={extraDocOption.value}>
              {extraDocOption.value.startsWith('web:') && extraWeight
                ? `${extraDocOption.label}${
                    formatWeightLabel(extraWeight, Boolean(extraItalic))
                      ? ` ${formatWeightLabel(extraWeight, Boolean(extraItalic))}`
                      : ''
                  }`
                : extraDocOption.label}
            </option>
          )}
          {documentFonts.map((f) => (
            <option key={f.id} value={`doc:${f.id}`}>
              {f.displayName}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label={t.fontGroupStandard}>
        <option value="std:arial">{t.fontArial}</option>
        <option value="std:times">{t.fontTimes}</option>
        <option value="std:modern">{t.fontModern}</option>
        <option value="std:georgia">{t.fontGeorgia}</option>
        <option value="std:mono">{t.fontMono}</option>
      </optgroup>
    </>
  );

  // --- TEXT BLOCK TOOLBAR ---
  if (selectedTextBlock) {
    const b = selectedTextBlock;
    const activeWeight = b.fontWeight || (b.bold ? 700 : 400);
    const { value: selectValue, extraDocOption } = resolveSelectedFontValue(
      b.docFontId,
      b.webFontSlug,
      b.fontFamily
    );

    const handleBlockFontChange = (val: string) => {
      if (val.startsWith('doc:')) {
        const docFont = getDocumentFont(val.slice(4));
        if (!docFont) return;
        if (docFont.webFontSlug) {
          void ensureWebFontLoaded(
            docFont.webFontSlug,
            docFont.weight,
            docFont.italic,
            b.text,
            docFont.fallbackFamily
          );
        }
        updateTextBlock(
          pageIndex,
          b.id,
          {
            docFontId: docFont.id,
            fontFamily: docFont.fallbackFamily,
            fontWeight: docFont.weight,
            webFontSlug: docFont.webFontSlug,
            bold: docFont.weight >= 600,
            italic: docFont.italic,
          },
          true
        );
      } else if (val.startsWith('std:')) {
        const fam = val.slice(4) as FontFamily;
        updateTextBlock(
          pageIndex,
          b.id,
          {
            docFontId: undefined,
            webFontSlug: null,
            fontFamily: fam,
            fontWeight: b.bold ? 700 : 400,
          },
          true
        );
      }
    };

    const handleBlockStyleToggle = (nextBold: boolean, nextItalic: boolean) => {
      // If returning to the block's exact original style, restore its original embedded PDF font
      if (
        b.origDocFontId &&
        nextBold === b.origBold &&
        nextItalic === b.origItalic &&
        (b.docFontId === b.origDocFontId || b.webFontSlug === b.origWebFontSlug)
      ) {
        updateTextBlock(
          pageIndex,
          b.id,
          {
            docFontId: b.origDocFontId,
            fontWeight: b.origFontWeight,
            webFontSlug: b.origWebFontSlug,
            bold: nextBold,
            italic: nextItalic,
          },
          true
        );
        return;
      }

      const currentDoc = getDocumentFont(b.docFontId) ?? getDocumentFont(b.origDocFontId);
      const baseFamily = currentDoc?.baseFamilyName || '';
      const activeSlug = b.webFontSlug ?? currentDoc?.webFontSlug ?? null;

      // Check if this PDF already embeds the requested Bold/Italic variant of the same family
      if (baseFamily && (b.docFontId || b.webFontSlug)) {
        const siblingVariant = findDocumentFontVariant(
          baseFamily,
          nextBold,
          nextItalic
        );
        if (siblingVariant) {
          if (siblingVariant.webFontSlug) {
            void ensureWebFontLoaded(
              siblingVariant.webFontSlug,
              siblingVariant.weight,
              siblingVariant.italic,
              b.text,
              siblingVariant.fallbackFamily
            );
          }
          updateTextBlock(
            pageIndex,
            b.id,
            {
              docFontId: siblingVariant.id,
              fontFamily: siblingVariant.fallbackFamily,
              fontWeight: siblingVariant.weight,
              webFontSlug: siblingVariant.webFontSlug,
              bold: nextBold,
              italic: nextItalic,
            },
            true
          );
          return;
        }
      }

      const nextWeight = nextBold ? 700 : 400;
      if (activeSlug) {
        void ensureWebFontLoaded(
          activeSlug,
          nextWeight,
          nextItalic,
          b.text,
          b.fontFamily
        );
      }
      updateTextBlock(
        pageIndex,
        b.id,
        {
          docFontId: undefined,
          fontWeight: nextWeight,
          webFontSlug: activeSlug,
          bold: nextBold,
          italic: nextItalic,
        },
        true
      );
    };

    return (
      <div
        style={containerStyle}
        onMouseDown={keepFocus}
        onClick={(e) => e.stopPropagation()}
        className="absolute z-40 flex items-center gap-1 px-1.5 py-1 rounded-lg bg-[#fafaf9] dark:bg-[#1c1c1b] border border-neutral-200 dark:border-neutral-700/80 shadow-[0_4px_16px_rgba(0,0,0,0.12)] text-neutral-700 dark:text-neutral-200 whitespace-nowrap"
      >
        {/* Font family (Document embedded fonts first, then standard bundled fonts) */}
        <select
          value={selectValue}
          onChange={(e) => handleBlockFontChange(e.target.value)}
          className="h-7 max-w-[160px] px-1.5 rounded bg-neutral-200/60 dark:bg-neutral-800 text-xs font-medium outline-none cursor-pointer truncate"
        >
          {renderFontOptions(extraDocOption, activeWeight, b.italic)}
        </select>

        {/* Font size */}
        <div
          title={t.fontSize}
          className="flex items-center rounded bg-neutral-200/60 dark:bg-neutral-800 h-7 px-0.5"
        >
          <button
            type="button"
            onClick={() =>
              updateTextBlock(
                pageIndex,
                b.id,
                { fontSize: Math.max(5, Math.round((b.fontSize - 0.5) * 10) / 10) },
                true
              )
            }
            className="p-1 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
          >
            <Minus className="w-3 h-3" />
          </button>
          <span className="px-1 text-xs font-mono tabular-nums min-w-[28px] text-center">
            {b.fontSize}
          </span>
          <button
            type="button"
            onClick={() =>
              updateTextBlock(
                pageIndex,
                b.id,
                { fontSize: Math.min(96, Math.round((b.fontSize + 0.5) * 10) / 10) },
                true
              )
            }
            className="p-1 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>

        {/* Bold / Italic */}
        <button
          type="button"
          title={t.bold}
          onClick={() => handleBlockStyleToggle(!b.bold, b.italic)}
          className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer transition-colors ${
            b.bold
              ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
              : 'hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title={t.italic}
          onClick={() => handleBlockStyleToggle(b.bold, !b.italic)}
          className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer transition-colors ${
            b.italic
              ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
              : 'hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title={t.underline}
          onClick={() =>
            updateTextBlock(pageIndex, b.id, { underline: !b.underline }, true)
          }
          className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer transition-colors ${
            b.underline
              ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
              : 'hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Underline className="w-3.5 h-3.5" />
        </button>

        {/* Text Color */}
        <label
          title={t.textColor}
          className="relative w-7 h-7 rounded hover:bg-neutral-200/60 dark:hover:bg-neutral-800 flex items-center justify-center cursor-pointer"
        >
          <span
            className="w-3.5 h-3.5 rounded-full border border-neutral-300 dark:border-neutral-600"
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

        <div className="h-4 w-px bg-neutral-200 dark:bg-neutral-700 mx-0.5" />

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
          className="h-7 px-1.5 rounded bg-neutral-200/60 dark:bg-neutral-800 text-[11px] font-medium outline-none cursor-pointer"
        >
          <option value="auto-solid">{t.bgAuto}</option>
          <option value="inpaint">{t.bgInpaint}</option>
          <option value="custom">{t.bgCustom}</option>
          <option value="transparent">{t.bgTransparent}</option>
        </select>

        {b.coverMode === 'custom' && (
          <label className="relative w-7 h-7 rounded hover:bg-neutral-200/60 dark:hover:bg-neutral-800 flex items-center justify-center cursor-pointer">
            <span
              className="w-3.5 h-3.5 rounded-[3px] border border-neutral-300 dark:border-neutral-600"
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
            className="w-7 h-7 rounded hover:bg-neutral-200/60 dark:hover:bg-neutral-800 flex items-center justify-center text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          title={t.deleteBlock}
          onClick={() => deleteTextBlock(pageIndex, b.id)}
          className="w-7 h-7 rounded hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center text-neutral-500 hover:text-red-600 cursor-pointer"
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
    const activeWeight = o.fontWeight || (o.bold ? 700 : 400);
    const { value: selectValue, extraDocOption } = resolveSelectedFontValue(
      o.docFontId,
      o.webFontSlug,
      o.fontFamily
    );

    const handleOverlayFontChange = (val: string) => {
      if (val.startsWith('doc:')) {
        const docFont = getDocumentFont(val.slice(4));
        if (!docFont) return;
        if (docFont.webFontSlug) {
          void ensureWebFontLoaded(
            docFont.webFontSlug,
            docFont.weight,
            docFont.italic,
            o.text,
            docFont.fallbackFamily
          );
        }
        updateOverlay(
          pageIndex,
          o.id,
          {
            docFontId: docFont.id,
            fontFamily: docFont.fallbackFamily,
            fontWeight: docFont.weight,
            webFontSlug: docFont.webFontSlug,
            bold: docFont.weight >= 600,
            italic: docFont.italic,
          },
          true
        );
      } else if (val.startsWith('std:')) {
        const fam = val.slice(4) as FontFamily;
        updateOverlay(
          pageIndex,
          o.id,
          {
            docFontId: undefined,
            webFontSlug: null,
            fontFamily: fam,
            fontWeight: o.bold ? 700 : 400,
          },
          true
        );
      }
    };

    const handleOverlayStyleToggle = (nextBold: boolean, nextItalic: boolean) => {
      const currentDoc = getDocumentFont(o.docFontId);
      const baseFamily = currentDoc?.baseFamilyName || '';
      const activeSlug = o.webFontSlug ?? currentDoc?.webFontSlug ?? null;

      if (baseFamily) {
        const siblingVariant = findDocumentFontVariant(
          baseFamily,
          nextBold,
          nextItalic
        );
        if (siblingVariant) {
          if (siblingVariant.webFontSlug) {
            void ensureWebFontLoaded(
              siblingVariant.webFontSlug,
              siblingVariant.weight,
              siblingVariant.italic,
              o.text,
              siblingVariant.fallbackFamily
            );
          }
          updateOverlay(
            pageIndex,
            o.id,
            {
              docFontId: siblingVariant.id,
              fontFamily: siblingVariant.fallbackFamily,
              fontWeight: siblingVariant.weight,
              webFontSlug: siblingVariant.webFontSlug,
              bold: nextBold,
              italic: nextItalic,
            },
            true
          );
          return;
        }
      }

      const nextWeight = nextBold ? 700 : 400;
      if (activeSlug) {
        void ensureWebFontLoaded(
          activeSlug,
          nextWeight,
          nextItalic,
          o.text,
          o.fontFamily
        );
      }
      updateOverlay(
        pageIndex,
        o.id,
        {
          docFontId: undefined,
          fontWeight: nextWeight,
          webFontSlug: activeSlug,
          bold: nextBold,
          italic: nextItalic,
        },
        true
      );
    };

    return (
      <div
        style={containerStyle}
        onMouseDown={keepFocus}
        onClick={(e) => e.stopPropagation()}
        className="absolute z-40 flex items-center gap-1 px-1.5 py-1 rounded-lg bg-[#fafaf9] dark:bg-[#1c1c1b] border border-neutral-200 dark:border-neutral-700/80 shadow-[0_4px_16px_rgba(0,0,0,0.12)] text-neutral-700 dark:text-neutral-200 whitespace-nowrap"
      >
        <select
          value={selectValue}
          onChange={(e) => handleOverlayFontChange(e.target.value)}
          className="h-7 max-w-[160px] px-1.5 rounded bg-neutral-200/60 dark:bg-neutral-800 text-xs font-medium outline-none cursor-pointer truncate"
        >
          {renderFontOptions(extraDocOption, activeWeight, o.italic)}
        </select>

        <div className="flex items-center rounded bg-neutral-200/60 dark:bg-neutral-800 h-7 px-0.5">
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
            className="p-1 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
          >
            <Minus className="w-3 h-3" />
          </button>
          <span className="px-1 text-xs font-mono tabular-nums min-w-[24px] text-center">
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
            className="p-1 hover:text-neutral-950 dark:hover:text-white cursor-pointer"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>

        <button
          type="button"
          title={t.bold}
          onClick={() => handleOverlayStyleToggle(!o.bold, o.italic)}
          className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer transition-colors ${
            o.bold
              ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
              : 'hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title={t.italic}
          onClick={() => handleOverlayStyleToggle(o.bold, !o.italic)}
          className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer transition-colors ${
            o.italic
              ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
              : 'hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          title={t.underline}
          onClick={() =>
            updateOverlay(pageIndex, o.id, { underline: !o.underline }, true)
          }
          className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer transition-colors ${
            o.underline
              ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
              : 'hover:bg-neutral-200/60 dark:hover:bg-neutral-800'
          }`}
        >
          <Underline className="w-3.5 h-3.5" />
        </button>

        <label
          title={t.textColor}
          className="relative w-7 h-7 rounded hover:bg-neutral-200/60 dark:hover:bg-neutral-800 flex items-center justify-center cursor-pointer"
        >
          <span
            className="w-3.5 h-3.5 rounded-full border border-neutral-300 dark:border-neutral-600"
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
          className={`px-2 h-7 rounded text-[11px] font-medium cursor-pointer ${
            o.bgColor
              ? 'bg-neutral-200 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100'
              : 'hover:bg-neutral-200/60 dark:hover:bg-neutral-800 text-neutral-500'
          }`}
        >
          {o.bgColor ? t.fillBackground : t.noBg}
        </button>

        {o.bgColor && (
          <label className="relative w-7 h-7 rounded hover:bg-neutral-200/60 dark:hover:bg-neutral-800 flex items-center justify-center cursor-pointer">
            <span
              className="w-3.5 h-3.5 rounded-[3px] border border-neutral-300 dark:border-neutral-600"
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
          className="w-7 h-7 rounded hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center text-neutral-500 hover:text-red-600 cursor-pointer"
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
        className="absolute z-40 flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#fafaf9] dark:bg-[#1c1c1b] border border-neutral-200 dark:border-neutral-700/80 shadow-[0_4px_16px_rgba(0,0,0,0.12)] text-neutral-700 dark:text-neutral-200 whitespace-nowrap"
      >
        <label
          title={t.whiteoutColor}
          className="relative flex items-center gap-1.5 px-1.5 h-7 rounded hover:bg-neutral-200/60 dark:hover:bg-neutral-800 cursor-pointer text-xs font-medium"
        >
          <span
            className="w-3.5 h-3.5 rounded-[3px] border border-neutral-300 dark:border-neutral-600"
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
          className="inline-flex items-center gap-1 px-2 h-7 rounded bg-neutral-200/60 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-xs font-medium cursor-pointer"
        >
          <Pipette className="w-3.5 h-3.5" />
          <span>{t.whiteoutAuto}</span>
        </button>

        <button
          type="button"
          title={t.deleteBlock}
          onClick={() => deleteOverlay(pageIndex, o.id)}
          className="w-7 h-7 rounded hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center text-neutral-500 hover:text-red-600 cursor-pointer"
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
      className="absolute z-40 flex items-center gap-1 px-1.5 py-1 rounded-lg bg-[#fafaf9] dark:bg-[#1c1c1b] border border-neutral-200 dark:border-neutral-700/80 shadow-[0_4px_16px_rgba(0,0,0,0.12)] text-neutral-700 dark:text-neutral-200"
    >
      <button
        type="button"
        title={t.deleteBlock}
        onClick={() => deleteOverlay(pageIndex, selectedOverlay.id)}
        className="inline-flex items-center gap-1.5 px-2 h-7 rounded hover:bg-red-50 dark:hover:bg-red-950/50 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:text-red-600 cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5" />
        <span>{t.deleteBlock}</span>
      </button>
    </div>
  );
};
