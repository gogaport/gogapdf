import React, { useEffect, useRef } from 'react';
import { GripHorizontal } from 'lucide-react';
import type { TextBlock } from '../types/editor';
import { useEditorStore } from '../store/editorStore';
import {
  getExactBaselineOffsetRatio,
  getFontAscentRatio,
  getResolvedCssFontFamily,
  measureTextWidthWithCss,
} from '../engine/fontManager';
import { getDocumentFont } from '../engine/documentFontRegistry';
import { ensureWebFontLoaded, isWebFontVariantReady } from '../engine/webFontLoader';
import {
  getMaxRunLengthOnPage,
  getRotatedBoxAabb,
  getRotationVectors,
} from '../engine/textGeometry';
import { getT } from '../i18n/translations';

interface EditableTextLayerProps {
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  scale: number;
  blocks: TextBlock[];
}

interface TextBlockItemProps {
  block: TextBlock;
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  scale: number;
  isSelectTool: boolean;
  isSelected: boolean;
  isEditing: boolean;
  showTextHints: boolean;
  fontRevision: number;
}

const TextBlockItem: React.FC<TextBlockItemProps> = React.memo(
  ({
    block,
    pageIndex,
    pageWidth,
    pageHeight,
    scale,
    isSelectTool,
    isSelected,
    isEditing,
    showTextHints,
    fontRevision,
  }) => {
    const locale = useEditorStore((s) => s.locale);
    const setSelection = useEditorStore((s) => s.setSelection);
    const setEditingId = useEditorStore((s) => s.setEditingId);
    const commitHistory = useEditorStore((s) => s.commitHistory);
    const updateTextBlock = useEditorStore((s) => s.updateTextBlock);
    const t = getT(locale);

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const historyCommittedRef = useRef(false);
    const dragRef = useRef<{
      startClientX: number;
      startClientY: number;
      origBlockX: number;
      origBlockY: number;
    } | null>(null);

    const effectiveWeight = block.fontWeight || (block.bold ? 700 : 400);
    const docFont = getDocumentFont(block.docFontId);
    const effectiveWebSlug = block.webFontSlug ?? docFont?.webFontSlug;

    useEffect(() => {
      if (isEditing && textareaRef.current) {
        historyCommittedRef.current = false;
        const el = textareaRef.current;
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      } else {
        historyCommittedRef.current = false;
      }
    }, [isEditing]);

    useEffect(() => {
      if (isEditing && effectiveWebSlug) {
        void ensureWebFontLoaded(
          effectiveWebSlug,
          effectiveWeight,
          block.italic,
          block.text,
          block.fontFamily
        );
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isEditing, effectiveWebSlug, effectiveWeight, block.italic, block.fontFamily]);

    const showCover = block.isModified || block.isDeleted || isEditing;
    const blockRot = block.rotation || 0;
    const isParagraph = Boolean(block.isParagraph);
    const lineHeightRatio = block.lineHeightRatio || 1.24;
    const horizScale = block.horizScale && Math.abs(block.horizScale - 1) > 0.02 ? block.horizScale : 1;
    const { ux, uy, dx, dy } = getRotationVectors(blockRot);

    // Combine rotation and optional horizontal scaling (Tz) cleanly around local (0, 0)
    const transformParts: string[] = [];
    if (blockRot !== 0) transformParts.push(`rotate(${blockRot}deg)`);
    if (horizScale !== 1) transformParts.push(`scaleX(${horizScale})`);
    const textTransform = transformParts.length > 0 ? transformParts.join(' ') : undefined;
    const rotTransform = blockRot !== 0 ? `rotate(${blockRot}deg)` : undefined;

    // Use exact pre-clamped cover rect(s) when available (zero clipping of adjacent lines!).
    // Fall back to tight minimal padding only for rotated or legacy blocks without origCoverRects.
    const useInpaintCover = block.coverMode === 'inpaint' && Boolean(block.inpaintDataUrl);
    const padX = 1.0;
    const padTop = 0.4;
    const padBottom = 0.4;
    const coverAabb = useInpaintCover
      ? getRotatedBoxAabb(block.origX, block.origY, block.origWidth, block.origHeight, blockRot)
      : null;

    const solidCoverRects =
      !useInpaintCover && block.origCoverRects && block.origCoverRects.length > 0 && blockRot === 0
        ? block.origCoverRects
        : null;

    const covLeft = useInpaintCover && coverAabb
      ? Math.max(0, coverAabb.x - padX) * scale
      : (block.origX - padX * ux - padTop * dx) * scale;
    const covTop = useInpaintCover && coverAabb
      ? Math.max(0, coverAabb.y - padTop) * scale
      : (block.origY - padX * uy - padTop * dy) * scale;
    const covWidth = useInpaintCover && coverAabb
      ? (coverAabb.width + padX * 2) * scale
      : (block.origWidth + padX * 2) * scale;
    const covHeight = useInpaintCover && coverAabb
      ? (coverAabb.height + padTop + padBottom) * scale
      : (block.origHeight + padTop + padBottom) * scale;

    // Resolve full CSS stack: Embedded PDF font -> Exact Fontsource companion -> Bundled TTF
    const resolvedCssFont = getResolvedCssFontFamily(
      block.fontFamily,
      block.docFontId,
      block.webFontSlug,
      effectiveWeight,
      block.italic
    );

    // Sub-pixel exact baseline alignment matching browser's real fontBoundingBox metrics
    // (fontRevision is read so cache refreshes right after async web font loads)
    void fontRevision;
    const moveX = block.x - block.origX;
    const moveY = block.y - block.origY;
    const sizeDelta = (block.fontSize - block.origFontSize) * 0.82;
    const curBaseX = (block.origBaselineX ?? block.origX) + moveX + sizeDelta * dx;
    const curBaseY = block.origBaselineY + moveY + sizeDelta * dy;
    const ascentRatio = getFontAscentRatio(block.fontFamily, block.docFontId);
    const descentRatio = docFont?.hasEmbeddedData ? docFont.descentRatio : 0.22;
    const baselineOffsetRatio = getExactBaselineOffsetRatio(
      resolvedCssFont,
      effectiveWeight,
      block.italic,
      lineHeightRatio,
      ascentRatio,
      descentRatio,
      block.origText || block.text
    );
    const offsetPt = block.fontSize * baselineOffsetRatio;
    const textLeftPx = (curBaseX - offsetPt * dx) * scale;
    const textTopPx = (curBaseY - offsetPt * dy) * scale;

    // Measure actual width & height using the real resolved font metrics
    const maxAvailWidthPx =
      getMaxRunLengthOnPage(
        block.x,
        block.y,
        blockRot,
        pageWidth,
        pageHeight,
        block.origWidth
      ) * scale;

    const lineHeightPx = block.fontSize * scale * lineHeightRatio;
    const descenderPad = Math.ceil(block.fontSize * scale * 0.14);

    let estimatedWidthPx: number;
    let textHeightPx: number;

    if (isParagraph) {
      // Paragraph wraps inside its column width (+ 0.45em tolerance so lines don't wrap early).
      // When explicit '\n' breaks are present, allow slightly wider edited lines up to page edge.
      let paraBoxWidthPt = Math.max(block.width, block.origWidth) + block.fontSize * 0.45;
      if (block.text.includes('\n')) {
        const availPt = maxAvailWidthPx / scale;
        for (const rawLine of block.text.split('\n')) {
          const lineW =
            (measureTextWidthWithCss(
              rawLine,
              resolvedCssFont,
              block.fontSize,
              effectiveWeight,
              block.italic
            ) +
              Math.max(0, rawLine.length - 1) * block.letterSpacing) *
            horizScale;
          if (lineW + 4 > paraBoxWidthPt && lineW + 4 <= availPt) {
            paraBoxWidthPt = lineW + 4;
          }
        }
      }
      estimatedWidthPx = Math.min(maxAvailWidthPx, (paraBoxWidthPt / horizScale) * scale);

      // Estimate wrapped line count accurately so textarea and static div never clip bottom lines
      const wrapWidthPt = Math.max(20, (estimatedWidthPx / scale) * horizScale);
      let wrappedLinesCount = 0;
      for (const rawLine of block.text.split('\n')) {
        if (!rawLine) {
          wrappedLinesCount += 1;
          continue;
        }
        const tokens = rawLine.split(/(\s+)/);
        let cur = '';
        let subLines = 1;
        for (const tok of tokens) {
          const cand = cur + tok;
          const candW =
            (measureTextWidthWithCss(
              cand,
              resolvedCssFont,
              block.fontSize,
              effectiveWeight,
              block.italic
            ) +
              Math.max(0, cand.length - 1) * block.letterSpacing) *
            horizScale;
          if (!cur || candW <= wrapWidthPt) {
            cur = cand;
          } else {
            subLines += 1;
            cur = tok.trimStart();
          }
        }
        wrappedLinesCount += subLines;
      }
      textHeightPx = Math.max(
        block.origHeight * scale,
        wrappedLinesCount * lineHeightPx + descenderPad
      );
    } else {
      const lines = block.text.split('\n');
      let maxMeasuredPt = 0;
      for (const line of lines) {
        const measured =
          measureTextWidthWithCss(
            line,
            resolvedCssFont,
            block.fontSize,
            effectiveWeight,
            block.italic
          ) + Math.max(0, line.length - 1) * block.letterSpacing;
        if (measured > maxMeasuredPt) maxMeasuredPt = measured;
      }
      const caretPad = isEditing
        ? Math.max(16, Math.ceil(block.fontSize * scale * 1.1))
        : 6;
      estimatedWidthPx = Math.min(
        maxAvailWidthPx / horizScale,
        Math.max(
          (block.origWidth / horizScale) * scale + (isEditing ? 10 : 3),
          maxMeasuredPt * scale + caretPad
        )
      );
      textHeightPx = Math.max(
        block.origHeight * scale,
        lines.length * lineHeightPx + descenderPad
      );
    }

    // Prevent browser synthetic faux-bolding on embedded PDF outlines or exact-weight web fonts,
    // EXCEPT when the PDF itself simulated bold (Tr=2 stroke / double-strike) on a regular embedded font!
    const isSynthBoldOnEmbedded = Boolean(
      block.isSyntheticBold && block.bold && docFont?.hasEmbeddedData && docFont.weight < 600
    );
    const hasNativeWeight =
      (Boolean(docFont?.hasEmbeddedData) && !isSynthBoldOnEmbedded) ||
      (!docFont?.canvasCssFont &&
        isWebFontVariantReady(effectiveWebSlug, effectiveWeight, block.italic, block.fontFamily));

    const ulThicknessPx = Math.max(
      1,
      (block.underlineThickness ?? block.fontSize * 0.072) * scale
    );
    const ulOffsetPx = Math.max(
      0.5,
      ((block.underlineOffset ?? block.fontSize * 0.13) - block.fontSize * 0.08) * scale
    );

    const fontStyle: React.CSSProperties = {
      fontFamily: resolvedCssFont,
      fontSize: `${block.fontSize * scale}px`,
      fontWeight: effectiveWeight,
      fontStyle: block.italic ? 'italic' : 'normal',
      fontSynthesis: hasNativeWeight ? 'style' : undefined,
      WebkitTextStroke: isSynthBoldOnEmbedded
        ? `${Math.max(0.25, block.fontSize * 0.028 * scale)}px ${block.color}`
        : undefined,
      letterSpacing:
        Math.abs(block.letterSpacing) >= 0.05
          ? `${block.letterSpacing * scale}px`
          : undefined,
      lineHeight: lineHeightRatio,
      textAlign: isParagraph ? (block.textAlign ?? 'left') : undefined,
      color: block.color,
      textDecoration: block.underline ? 'underline' : undefined,
      textDecorationColor: block.underline ? block.color : undefined,
      textDecorationSkipInk: block.underline ? 'none' : undefined,
      textDecorationThickness: block.underline ? `${ulThicknessPx}px` : undefined,
      textUnderlineOffset: block.underline ? `${ulOffsetPx}px` : undefined,
    };

    const handleClick = (e: React.MouseEvent) => {
      if (!isSelectTool) return;
      e.stopPropagation();

      if (!isSelected) {
        setSelection({ type: 'textBlock', id: block.id, pageIndex });
      }
      if (!block.isDeleted && !isEditing) {
        setEditingId(block.id);
      }
    };

    const handleDragStart = (e: React.PointerEvent) => {
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      commitHistory();
      dragRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        origBlockX: block.x,
        origBlockY: block.y,
      };
    };

    const handleDragMove = (e: React.PointerEvent) => {
      if (!dragRef.current) return;
      e.stopPropagation();
      const moveDx = (e.clientX - dragRef.current.startClientX) / scale;
      const moveDy = (e.clientY - dragRef.current.startClientY) / scale;
      updateTextBlock(pageIndex, block.id, {
        x: Math.max(0, dragRef.current.origBlockX + moveDx),
        y: Math.max(0, dragRef.current.origBlockY + moveDy),
      });
    };

    const handleDragEnd = () => {
      dragRef.current = null;
    };

    const solidCoverBg =
      block.coverMode === 'custom'
        ? block.coverColor
        : block.origBgColor || '#ffffff';

    return (
      <>
        {/* 1. Background cover patch(es) over original text position (strictly neighbor-clamped!) */}
        {showCover && block.coverMode !== 'transparent' && (
          solidCoverRects ? (
            <>
              {solidCoverRects.map((rect, rIdx) => (
                <div
                  key={rIdx}
                  onClick={block.isDeleted ? handleClick : undefined}
                  style={{
                    position: 'absolute',
                    left: `${rect.x * scale}px`,
                    top: `${rect.y * scale}px`,
                    width: `${rect.width * scale}px`,
                    height: `${rect.height * scale}px`,
                    backgroundColor: solidCoverBg,
                    zIndex: 5,
                    pointerEvents: block.isDeleted && isSelectTool ? 'auto' : 'none',
                  }}
                  className={
                    block.isDeleted && isSelectTool
                      ? `cursor-pointer ${
                          isSelected
                            ? 'ring-1.5 ring-red-400/80 ring-dashed'
                            : 'hover:ring-1 hover:ring-red-400/50 hover:ring-dashed'
                        }`
                      : ''
                  }
                />
              ))}
            </>
          ) : (
            <div
              onClick={block.isDeleted ? handleClick : undefined}
              style={{
                position: 'absolute',
                left: `${covLeft}px`,
                top: `${covTop}px`,
                width: `${covWidth}px`,
                height: `${covHeight}px`,
                transform: useInpaintCover ? undefined : rotTransform,
                transformOrigin: useInpaintCover ? undefined : '0 0',
                backgroundColor: useInpaintCover ? 'transparent' : solidCoverBg,
                zIndex: 5,
                pointerEvents: block.isDeleted && isSelectTool ? 'auto' : 'none',
              }}
              className={
                block.isDeleted && isSelectTool
                  ? `cursor-pointer ${
                      isSelected
                        ? 'ring-1.5 ring-red-400/80 ring-dashed'
                        : 'hover:ring-1 hover:ring-red-400/50 hover:ring-dashed'
                    }`
                  : ''
              }
            >
              {useInpaintCover && block.inpaintDataUrl && (
                <img
                  src={block.inpaintDataUrl}
                  alt=""
                  draggable={false}
                  className="w-full h-full block object-fill select-none pointer-events-none"
                />
              )}
            </div>
          )
        )}

        {/* 2. Interactive / Edited text region */}
        {!block.isDeleted && (
          <div
            onClick={handleClick}
            style={{
              position: 'absolute',
              left: `${showCover ? textLeftPx : block.origX * scale}px`,
              top: `${showCover ? textTopPx : block.origY * scale}px`,
              width: `${showCover ? estimatedWidthPx : block.origWidth * scale}px`,
              height: `${showCover ? textHeightPx : block.origHeight * scale}px`,
              transform: showCover ? textTransform : rotTransform,
              transformOrigin: (showCover ? textTransform : rotTransform) ? '0 0' : undefined,
              pointerEvents: isSelectTool ? 'auto' : 'none',
              zIndex: isEditing ? 30 : isSelected ? 25 : showCover ? 15 : 10,
            }}
            className={`group rounded-[2px] transition-shadow ${
              isSelectTool ? 'cursor-text' : ''
            } ${
              isEditing
                ? 'ring-1.5 ring-[#3b82f6]'
                : isSelected
                  ? 'ring-1.5 ring-[#3b82f6]/90'
                  : isSelectTool && showTextHints
                    ? block.source === 'ocr'
                      ? 'ring-1 ring-amber-600/25 hover:ring-amber-600/75 hover:bg-amber-500/8'
                      : 'ring-1 ring-[#3b82f6]/20 hover:ring-[#3b82f6]/75 hover:bg-[#3b82f6]/6'
                    : isSelectTool
                      ? 'hover:ring-1 hover:ring-[#3b82f6]/65 hover:bg-[#3b82f6]/6'
                      : ''
            }`}
          >
            {/* Subtle drag grip when block is selected & modified so user can nudge position */}
            {isSelected && showCover && (
              <div
                onPointerDown={handleDragStart}
                onPointerMove={handleDragMove}
                onPointerUp={handleDragEnd}
                onPointerCancel={handleDragEnd}
                onClick={(e) => e.stopPropagation()}
                title={t.dragToMove}
                className="absolute -top-3.5 left-1/2 -translate-x-1/2 h-3.5 px-1.5 rounded-t bg-zinc-900 text-white ring-1 ring-white/30 flex items-center justify-center cursor-grab active:cursor-grabbing"
              >
                <GripHorizontal className="w-3 h-3" />
              </div>
            )}

            {isEditing ? (
              <textarea
                ref={textareaRef}
                value={block.text}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                data-gramm="false"
                data-gramm_editor="false"
                data-enable-grammarly="false"
                data-lt-active="false"
                onChange={(e) => {
                  const nextText = e.target.value;
                  if (!historyCommittedRef.current) {
                    commitHistory();
                    historyCommittedRef.current = true;
                  }
                  if (effectiveWebSlug) {
                    void ensureWebFontLoaded(
                      effectiveWebSlug,
                      effectiveWeight,
                      block.italic,
                      nextText,
                      block.fontFamily
                    );
                  }
                  updateTextBlock(pageIndex, block.id, { text: nextText });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setEditingId(null);
                  }
                }}
                style={{
                  ...fontStyle,
                  width: '100%',
                  height: '100%',
                  margin: 0,
                  padding: 0,
                  border: 'none',
                  outline: 'none',
                  resize: 'none',
                  overflow: 'hidden',
                  background: 'transparent',
                  whiteSpace: isParagraph ? 'pre-wrap' : 'pre',
                  wordBreak: isParagraph ? 'break-word' : undefined,
                }}
              />
            ) : showCover ? (
              <div
                style={{
                  ...fontStyle,
                  whiteSpace: isParagraph ? 'pre-wrap' : 'pre',
                  wordBreak: isParagraph ? 'break-word' : undefined,
                  userSelect: 'none',
                }}
              >
                {block.text}
              </div>
            ) : null}
          </div>
        )}
      </>
    );
  }
);

export const EditableTextLayer: React.FC<EditableTextLayerProps> = ({
  pageIndex,
  pageWidth,
  pageHeight,
  scale,
  blocks,
}) => {
  const tool = useEditorStore((s) => s.tool);
  const selection = useEditorStore((s) => s.selection);
  const editingId = useEditorStore((s) => s.editingId);
  const showTextHints = useEditorStore((s) => s.showTextHints);
  const fontRevision = useEditorStore((s) => s.fontRevision);

  const isSelectTool = tool === 'select';

  return (
    <div className="absolute inset-0 pointer-events-none">
      {blocks.map((block) => (
        <TextBlockItem
          key={block.id}
          block={block}
          pageIndex={pageIndex}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          scale={scale}
          isSelectTool={isSelectTool}
          isSelected={
            selection?.type === 'textBlock' &&
            selection.pageIndex === pageIndex &&
            selection.id === block.id
          }
          isEditing={editingId === block.id}
          showTextHints={showTextHints}
          fontRevision={fontRevision}
        />
      ))}
    </div>
  );
};

