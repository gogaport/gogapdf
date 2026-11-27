import React, { useEffect, useRef } from 'react';
import { GripHorizontal } from 'lucide-react';
import type { TextBlock } from '../types/editor';
import { useEditorStore } from '../store/editorStore';
import {
  getCssFontFamily,
  getFontAscentRatio,
  measureTextWidthInFont,
} from '../engine/fontManager';
import { getT } from '../i18n/translations';

interface EditableTextLayerProps {
  pageIndex: number;
  pageWidth: number;
  scale: number;
  blocks: TextBlock[];
}

interface TextBlockItemProps {
  block: TextBlock;
  pageIndex: number;
  pageWidth: number;
  scale: number;
  isSelectTool: boolean;
  isSelected: boolean;
  isEditing: boolean;
  showTextHints: boolean;
}

const TextBlockItem: React.FC<TextBlockItemProps> = React.memo(
  ({
    block,
    pageIndex,
    pageWidth,
    scale,
    isSelectTool,
    isSelected,
    isEditing,
    showTextHints,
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

    const showCover = block.isModified || block.isDeleted || isEditing;

    // Cover rect matches pdfExporter.ts padding (1.6pt horizontal, 1.4pt vertical)
    const padX = 1.6;
    const padY = 1.4;
    const covLeft = Math.max(0, block.origX - padX) * scale;
    const covTop = Math.max(0, block.origY - padY) * scale;
    const covWidth = (block.origWidth + padX * 2) * scale;
    const covHeight = (block.origHeight + padY * 2) * scale;

    // Exact baseline alignment matching the chosen font's true ascent + half-leading (0.12)
    const deltaY = block.y - block.origY;
    const sizeDelta = (block.fontSize - block.origFontSize) * 0.82;
    const baselineY = block.origBaselineY + deltaY + sizeDelta;
    const ascentRatio = getFontAscentRatio(block.fontFamily);
    const textTopPx = (baselineY - block.fontSize * (ascentRatio + 0.11)) * scale;
    const textLeftPx = block.x * scale;

    // Measure actual width using the real font metrics so edited boxes fit tightly
    // and never overlap neighboring text blocks on the same line
    const maxAvailWidthPx = Math.max(
      block.origWidth * scale,
      (pageWidth - block.x - 10) * scale
    );
    const lines = block.text.split('\n');
    let maxMeasuredPt = 0;
    for (const line of lines) {
      const measured =
        measureTextWidthInFont(
          line,
          block.fontFamily,
          block.fontSize,
          block.bold,
          block.italic
        ) + Math.max(0, line.length - 1) * block.letterSpacing;
      if (measured > maxMeasuredPt) maxMeasuredPt = measured;
    }
    const caretPad = isEditing ? 10 : 4;
    const estimatedWidthPx = Math.min(
      maxAvailWidthPx,
      Math.max(
        block.origWidth * scale + (isEditing ? 6 : 2),
        maxMeasuredPt * scale + caretPad
      )
    );
    const lineHeightPx = block.fontSize * scale * 1.24;
    const textHeightPx = Math.max(
      block.origHeight * scale,
      lines.length * lineHeightPx + 2
    );

    const fontStyle: React.CSSProperties = {
      fontFamily: getCssFontFamily(block.fontFamily),
      fontSize: `${block.fontSize * scale}px`,
      fontWeight: block.bold ? 700 : 400,
      fontStyle: block.italic ? 'italic' : 'normal',
      letterSpacing:
        Math.abs(block.letterSpacing) >= 0.05
          ? `${block.letterSpacing * scale}px`
          : undefined,
      lineHeight: 1.24,
      color: block.color,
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
      const dx = (e.clientX - dragRef.current.startClientX) / scale;
      const dy = (e.clientY - dragRef.current.startClientY) / scale;
      updateTextBlock(pageIndex, block.id, {
        x: Math.max(0, dragRef.current.origBlockX + dx),
        y: Math.max(0, dragRef.current.origBlockY + dy),
      });
    };

    const handleDragEnd = () => {
      dragRef.current = null;
    };

    return (
      <>
        {/* 1. Background cover patch over original text position */}
        {showCover && block.coverMode !== 'transparent' && (
          <div
            onClick={block.isDeleted ? handleClick : undefined}
            style={{
              position: 'absolute',
              left: `${covLeft}px`,
              top: `${covTop}px`,
              width: `${covWidth}px`,
              height: `${covHeight}px`,
              backgroundColor:
                block.coverMode === 'inpaint' && block.inpaintDataUrl
                  ? 'transparent'
                  : block.coverMode === 'custom'
                    ? block.coverColor
                    : block.origBgColor || '#ffffff',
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
            {block.coverMode === 'inpaint' && block.inpaintDataUrl && (
              <img
                src={block.inpaintDataUrl}
                alt=""
                draggable={false}
                className="w-full h-full block object-fill select-none pointer-events-none"
              />
            )}
          </div>
        )}

        {/* 2. Interactive / Edited text region */}
        {!block.isDeleted && (
          <div
            onClick={handleClick}
            style={{
              position: 'absolute',
              left: `${showCover ? textLeftPx : block.origX * scale}px`,
              top: `${showCover ? textTopPx : block.origY * scale}px`,
              width: `${showCover ? estimatedWidthPx : block.origWidth * scale + 2}px`,
              height: `${showCover ? textHeightPx : block.origHeight * scale + 2}px`,
              pointerEvents: isSelectTool ? 'auto' : 'none',
              zIndex: isEditing ? 30 : isSelected ? 25 : showCover ? 15 : 10,
            }}
            className={`group rounded-[2px] transition-shadow ${
              isSelectTool ? 'cursor-text' : ''
            } ${
              isEditing
                ? 'ring-1.5 ring-blue-500 shadow-xs'
                : isSelected
                  ? 'ring-1.5 ring-blue-500/90'
                  : isSelectTool && showTextHints
                    ? block.source === 'ocr'
                      ? 'ring-1 ring-amber-500/25 hover:ring-amber-500/80 hover:bg-amber-400/10'
                      : 'ring-1 ring-blue-500/15 hover:ring-blue-500/70 hover:bg-blue-500/8'
                    : isSelectTool
                      ? 'hover:ring-1 hover:ring-blue-500/60 hover:bg-blue-500/8'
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
                className="absolute -top-3.5 left-1/2 -translate-x-1/2 h-3.5 px-1.5 rounded-t bg-blue-600 text-white flex items-center justify-center cursor-grab active:cursor-grabbing shadow-xs"
              >
                <GripHorizontal className="w-3 h-3" />
              </div>
            )}

            {isEditing ? (
              <textarea
                ref={textareaRef}
                value={block.text}
                spellCheck={false}
                onChange={(e) => {
                  if (!historyCommittedRef.current) {
                    commitHistory();
                    historyCommittedRef.current = true;
                  }
                  updateTextBlock(pageIndex, block.id, { text: e.target.value });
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
                  whiteSpace: 'pre',
                }}
              />
            ) : showCover ? (
              <div
                style={{
                  ...fontStyle,
                  whiteSpace: 'pre',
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
  scale,
  blocks,
}) => {
  const tool = useEditorStore((s) => s.tool);
  const selection = useEditorStore((s) => s.selection);
  const editingId = useEditorStore((s) => s.editingId);
  const showTextHints = useEditorStore((s) => s.showTextHints);

  const isSelectTool = tool === 'select';

  return (
    <div className="absolute inset-0 pointer-events-none">
      {blocks.map((block) => (
        <TextBlockItem
          key={block.id}
          block={block}
          pageIndex={pageIndex}
          pageWidth={pageWidth}
          scale={scale}
          isSelectTool={isSelectTool}
          isSelected={
            selection?.type === 'textBlock' &&
            selection.pageIndex === pageIndex &&
            selection.id === block.id
          }
          isEditing={editingId === block.id}
          showTextHints={showTextHints}
        />
      ))}
    </div>
  );
};
