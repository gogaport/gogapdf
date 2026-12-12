import React, { useEffect, useRef } from 'react';
import type { OverlayItem } from '../types/editor';
import { useEditorStore } from '../store/editorStore';
import { getResolvedCssFontFamily } from '../engine/fontManager';
import { getDocumentFont } from '../engine/documentFontRegistry';
import { ensureWebFontLoaded, isWebFontVariantReady } from '../engine/webFontLoader';
import { getT } from '../i18n/translations';

interface OverlayObjectsProps {
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  scale: number;
  items: OverlayItem[];
}

type HandleCorner = 'nw' | 'ne' | 'sw' | 'se';

interface OverlayItemViewProps {
  item: OverlayItem;
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  scale: number;
  isSelected: boolean;
  isEditing: boolean;
  interactive: boolean;
}

const OverlayItemView: React.FC<OverlayItemViewProps> = React.memo(
  ({
    item,
    pageIndex,
    pageWidth,
    pageHeight,
    scale,
    isSelected,
    isEditing,
    interactive,
  }) => {
    const locale = useEditorStore((s) => s.locale);
    const fontRevision = useEditorStore((s) => s.fontRevision);
    const setSelection = useEditorStore((s) => s.setSelection);
    const setEditingId = useEditorStore((s) => s.setEditingId);
    const commitHistory = useEditorStore((s) => s.commitHistory);
    const updateOverlay = useEditorStore((s) => s.updateOverlay);
    const deleteOverlay = useEditorStore((s) => s.deleteOverlay);
    const t = getT(locale);
    void fontRevision;

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const wasEditingRef = useRef(false);
    const actionRef = useRef<
      | {
          mode: 'drag';
          startX: number;
          startY: number;
          origX: number;
          origY: number;
          moved: boolean;
        }
      | {
          mode: 'resize';
          corner: HandleCorner;
          startX: number;
          startY: number;
          origX: number;
          origY: number;
          origW: number;
          origH: number;
        }
      | null
    >(null);

    useEffect(() => {
      if (isEditing && item.kind === 'text' && textareaRef.current) {
        wasEditingRef.current = true;
        textareaRef.current.focus();
      } else if (wasEditingRef.current && !isEditing && !isSelected && item.kind === 'text') {
        wasEditingRef.current = false;
        // Clean up empty untyped FreeText boxes instead of leaving invisible ghosts
        if (item.text.trim().length === 0) {
          deleteOverlay(pageIndex, item.id);
        }
      }
    }, [isEditing, isSelected, item, pageIndex, deleteOverlay]);

    const handlePointerDown = (e: React.PointerEvent) => {
      if (!interactive) return;
      // If clicking directly inside active textarea, let user position caret
      if (isEditing && (e.target as HTMLElement).tagName === 'TEXTAREA') {
        e.stopPropagation();
        return;
      }
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);

      setSelection({ type: 'overlay', id: item.id, pageIndex });
      if (item.kind !== 'text') {
        setEditingId(null);
      }

      actionRef.current = {
        mode: 'drag',
        startX: e.clientX,
        startY: e.clientY,
        origX: item.x,
        origY: item.y,
        moved: false,
      };
    };

    const handleResizeDown = (corner: HandleCorner, e: React.PointerEvent) => {
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      commitHistory();
      actionRef.current = {
        mode: 'resize',
        corner,
        startX: e.clientX,
        startY: e.clientY,
        origX: item.x,
        origY: item.y,
        origW: item.width,
        origH: item.height,
      };
    };

    const handlePointerMove = (e: React.PointerEvent) => {
      const act = actionRef.current;
      if (!act) return;
      e.stopPropagation();

      const dx = (e.clientX - act.startX) / scale;
      const dy = (e.clientY - act.startY) / scale;

      if (act.mode === 'drag') {
        if (!act.moved && (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5)) {
          act.moved = true;
          commitHistory();
        }
        if (!act.moved) return;

        const nx = Math.max(0, Math.min(pageWidth - item.width, act.origX + dx));
        const ny = Math.max(0, Math.min(pageHeight - item.height, act.origY + dy));
        updateOverlay(pageIndex, item.id, { x: nx, y: ny });
      } else {
        const minW = 24;
        const minH = 16;
        let nx = act.origX;
        let ny = act.origY;
        let nw = act.origW;
        let nh = act.origH;

        if (act.corner.includes('e')) {
          nw = Math.max(minW, act.origW + dx);
        }
        if (act.corner.includes('w')) {
          const maxShift = act.origW - minW;
          const shift = Math.min(maxShift, dx);
          nx = Math.max(0, act.origX + shift);
          nw = act.origW - (nx - act.origX);
        }
        if (act.corner.includes('s')) {
          nh = Math.max(minH, act.origH + dy);
        }
        if (act.corner.includes('n')) {
          const maxShift = act.origH - minH;
          const shift = Math.min(maxShift, dy);
          ny = Math.max(0, act.origY + shift);
          nh = act.origH - (ny - act.origY);
        }

        // Preserve aspect ratio for images & signatures unless Shift is held
        if (item.kind === 'image' && !e.shiftKey) {
          const ar = item.aspectRatio || act.origW / Math.max(1, act.origH);
          nh = Math.max(minH, nw / ar);
          if (act.corner.includes('n')) {
            ny = act.origY + (act.origH - nh);
          }
        }

        updateOverlay(pageIndex, item.id, {
          x: nx,
          y: ny,
          width: nw,
          height: nh,
        });
      }
    };

    const handlePointerUp = () => {
      actionRef.current = null;
    };

    const corners: Array<{ id: HandleCorner; cls: string }> = [
      { id: 'nw', cls: '-top-1.5 -left-1.5 cursor-nwse-resize' },
      { id: 'ne', cls: '-top-1.5 -right-1.5 cursor-nesw-resize' },
      { id: 'sw', cls: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
      { id: 'se', cls: '-bottom-1.5 -right-1.5 cursor-nwse-resize' },
    ];

    return (
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={(e) => {
          if (item.kind === 'text' && interactive) {
            e.stopPropagation();
            commitHistory();
            setEditingId(item.id);
          }
        }}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          left: `${item.x * scale}px`,
          top: `${item.y * scale}px`,
          width: `${item.width * scale}px`,
          height: `${item.height * scale}px`,
          pointerEvents: interactive ? 'auto' : 'none',
          zIndex: isSelected ? 28 : 20,
        }}
        className={`select-none ${
          interactive && !isEditing ? 'cursor-move' : ''
        } ${
          isSelected
            ? 'ring-1.5 ring-[#3b82f6]'
            : interactive
              ? 'hover:ring-1 hover:ring-[#3b82f6]/70'
              : ''
        }`}
      >
        {item.kind === 'whiteout' && (
          <div
            className="w-full h-full"
            style={{ backgroundColor: item.color }}
          />
        )}

        {item.kind === 'image' && (
          <img
            src={item.dataUrl}
            alt=""
            draggable={false}
            className="w-full h-full block object-contain pointer-events-none"
          />
        )}

        {item.kind === 'text' && (() => {
          const effectiveWeight = item.fontWeight || (item.bold ? 700 : 400);
          const docFont = getDocumentFont(item.docFontId);
          const effectiveWebSlug = item.webFontSlug ?? docFont?.webFontSlug;
          const resolvedCss = getResolvedCssFontFamily(
            item.fontFamily,
            item.docFontId,
            item.webFontSlug,
            effectiveWeight,
            item.italic
          );
          const hasNativeWeight =
            Boolean(docFont?.hasEmbeddedData) ||
            isWebFontVariantReady(
              effectiveWebSlug,
              effectiveWeight,
              item.italic,
              item.fontFamily
            );
          const textCss: React.CSSProperties = {
            fontFamily: resolvedCss,
            fontSize: `${item.fontSize * scale}px`,
            fontWeight: effectiveWeight,
            fontStyle: item.italic ? 'italic' : 'normal',
            fontSynthesis: hasNativeWeight ? 'style' : undefined,
            lineHeight: 1.24,
            color: item.color,
            textDecoration: item.underline ? 'underline' : undefined,
            textDecorationColor: item.underline ? item.color : undefined,
            textDecorationSkipInk: item.underline ? 'none' : undefined,
          };

          return (
            <div
              className="w-full h-full overflow-hidden"
              style={{
                backgroundColor: item.bgColor ?? 'transparent',
                padding: `${2 * scale}px`,
              }}
            >
              {isEditing ? (
                <textarea
                  ref={textareaRef}
                  value={item.text}
                  placeholder={t.newTextPlaceholder}
                  spellCheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  data-gramm="false"
                  data-gramm_editor="false"
                  data-enable-grammarly="false"
                  data-lt-active="false"
                  onChange={(e) => {
                    const val = e.target.value;
                    if (effectiveWebSlug) {
                      void ensureWebFontLoaded(
                        effectiveWebSlug,
                        effectiveWeight,
                        item.italic,
                        val,
                        item.fontFamily
                      );
                    }
                    const linesCount = val.split('\n').length;
                    const scrollH = e.target.scrollHeight / scale + 6;
                    const minH = Math.max(
                      item.height,
                      linesCount * item.fontSize * 1.24 + 8,
                      scrollH
                    );
                    updateOverlay(pageIndex, item.id, {
                      text: val,
                      height: minH,
                    });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setEditingId(null);
                    }
                  }}
                  style={{
                    ...textCss,
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    outline: 'none',
                    resize: 'none',
                    background: 'transparent',
                    margin: 0,
                    padding: 0,
                  }}
                />
              ) : (
                <div
                  style={{
                    ...textCss,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {item.text || (
                    <span className="opacity-40">{t.newTextPlaceholder}</span>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* Corner resize handles when selected */}
        {isSelected &&
          interactive &&
          corners.map((c) => (
            <div
              key={c.id}
              onPointerDown={(e) => handleResizeDown(c.id, e)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`absolute w-2.5 h-2.5 rounded-[2px] bg-white border-1.5 border-[#3b82f6] shadow-2xs z-30 ${c.cls}`}
            />
          ))}
      </div>
    );
  }
);

export const OverlayObjects: React.FC<OverlayObjectsProps> = ({
  pageIndex,
  pageWidth,
  pageHeight,
  scale,
  items,
}) => {
  const tool = useEditorStore((s) => s.tool);
  const selection = useEditorStore((s) => s.selection);
  const editingId = useEditorStore((s) => s.editingId);

  const interactive = tool === 'select';

  return (
    <div className="absolute inset-0 pointer-events-none">
      {items.map((item) => (
        <OverlayItemView
          key={item.id}
          item={item}
          pageIndex={pageIndex}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          scale={scale}
          isSelected={
            selection?.type === 'overlay' &&
            selection.pageIndex === pageIndex &&
            selection.id === item.id
          }
          isEditing={editingId === item.id}
          interactive={interactive}
        />
      ))}
    </div>
  );
};
