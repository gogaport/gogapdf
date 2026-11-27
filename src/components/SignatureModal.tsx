import React, { useEffect, useRef, useState } from 'react';
import { Trash2, Upload, X } from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';

const STORAGE_KEY = 'gogapdf-saved-signatures';
const INK_COLORS = ['#0f172a', '#1d4ed8', '#1e3a8a'];

interface SignatureModalProps {
  onConfirm: (dataUrl: string, aspectRatio: number) => void;
}

function loadSavedSignatures(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveSignatureToStorage(dataUrl: string, existing: string[]): string[] {
  const next = [dataUrl, ...existing.filter((x) => x !== dataUrl)].slice(0, 5);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

/**
 * Trim empty transparent margins around a drawn signature canvas
 * so its bounding box fits tightly on the PDF page.
 */
function trimCanvasToDataUrl(
  canvas: HTMLCanvasElement
): { dataUrl: string; aspectRatio: number } | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const { width, height } = canvas;
  const img = ctx.getImageData(0, 0, width, height).data;

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let found = false;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = img[(y * width + x) * 4 + 3];
      if (alpha > 10) {
        found = true;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (!found) return null;

  const pad = 12;
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(width - sx, maxX - minX + 1 + pad * 2);
  const sh = Math.min(height - sy, maxY - minY + 1 + pad * 2);

  const trimmed = document.createElement('canvas');
  trimmed.width = sw;
  trimmed.height = sh;
  const tctx = trimmed.getContext('2d');
  if (!tctx) return null;
  tctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);

  return {
    dataUrl: trimmed.toDataURL('image/png'),
    aspectRatio: sw / Math.max(1, sh),
  };
}

export const SignatureModal: React.FC<SignatureModalProps> = ({ onConfirm }) => {
  const open = useEditorStore((s) => s.signatureModalOpen);
  const setOpen = useEditorStore((s) => s.setSignatureModalOpen);
  const locale = useEditorStore((s) => s.locale);
  const t = getT(locale);

  const [tab, setTab] = useState<'draw' | 'upload'>('draw');
  const [inkColor, setInkColor] = useState(INK_COLORS[0]);
  const [thickness, setThickness] = useState(3);
  const [hasStroke, setHasStroke] = useState(false);
  const [saved, setSaved] = useState<string[]>(() => loadSavedSignatures());

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!open || tab !== 'draw') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(dpr, dpr);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }
    setHasStroke(false);
  }, [open, tab]);

  if (!open) return null;

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getPoint(e);
    lastPtRef.current = pt;

    const ctx = canvasRef.current?.getContext('2d');
    if (ctx) {
      ctx.fillStyle = inkColor;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, thickness / 2, 0, Math.PI * 2);
      ctx.fill();
      setHasStroke(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPtRef.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;

    const pt = getPoint(e);
    const prev = lastPtRef.current;
    const midX = (prev.x + pt.x) / 2;
    const midY = (prev.y + pt.y) / 2;

    ctx.strokeStyle = inkColor;
    ctx.lineWidth = thickness;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.quadraticCurveTo(prev.x, prev.y, midX, midY);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();

    lastPtRef.current = pt;
    setHasStroke(true);
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
    lastPtRef.current = null;
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    setHasStroke(false);
  };

  const handleConfirmDraw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const trimmed = trimCanvasToDataUrl(canvas);
    if (!trimmed) return;
    setSaved((prev) => saveSignatureToStorage(trimmed.dataUrl, prev));
    onConfirm(trimmed.dataUrl, trimmed.aspectRatio);
    setOpen(false);
  };

  const handleUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const img = new Image();
      img.onload = () => {
        const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
        // Normalize to PNG data URL
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const pngUrl = c.toDataURL('image/png');
        setSaved((prev) => saveSignatureToStorage(pngUrl, prev));
        onConfirm(pngUrl, aspect);
        setOpen(false);
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  const handlePickSaved = (url: string) => {
    const img = new Image();
    img.onload = () => {
      onConfirm(url, img.naturalWidth / Math.max(1, img.naturalHeight));
      setOpen(false);
    };
    img.src = url;
  };

  const removeSaved = (url: string) => {
    const next = saved.filter((s) => s !== url);
    setSaved(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <h2 className="font-semibold text-base">{t.sigTitle}</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('draw')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
              tab === 'draw'
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            {t.sigDrawTab}
          </button>
          <button
            type="button"
            onClick={() => setTab('upload')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
              tab === 'upload'
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            {t.sigUploadTab}
          </button>
        </div>

        {/* Body */}
        <div className="p-5">
          {tab === 'draw' ? (
            <>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-500">{t.sigColor}:</span>
                  {INK_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setInkColor(c)}
                      className={`w-5 h-5 rounded-full cursor-pointer transition-transform ${
                        inkColor === c
                          ? 'ring-2 ring-offset-2 ring-blue-500 dark:ring-offset-zinc-900 scale-110'
                          : ''
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-500">{t.sigThickness}:</span>
                  {[2, 3, 5].map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setThickness(w)}
                      className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer ${
                        thickness === w
                          ? 'bg-blue-50 dark:bg-blue-950 text-blue-600'
                          : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <span
                        className="rounded-full bg-current"
                        style={{ width: w + 3, height: w + 3 }}
                      />
                    </button>
                  ))}
                </div>
              </div>

              <div className="relative rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 overflow-hidden">
                <canvas
                  ref={canvasRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className="w-full h-44 touch-none cursor-crosshair block"
                />
                {!hasStroke && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-zinc-400">
                    {t.sigHint}
                  </div>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between">
                <button
                  type="button"
                  onClick={clearCanvas}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  {t.sigClear}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    {t.sigCancel}
                  </button>
                  <button
                    type="button"
                    disabled={!hasStroke}
                    onClick={handleConfirmDraw}
                    className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
                  >
                    {t.sigInsert}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <label className="flex flex-col items-center justify-center h-44 rounded-xl border-2 border-dashed border-zinc-300 dark:border-zinc-700 hover:border-blue-400 cursor-pointer transition-colors">
              <Upload className="w-6 h-6 text-zinc-400 mb-2" />
              <span className="text-xs text-zinc-500">{t.sigUploadHint}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUpload(f);
                }}
              />
            </label>
          )}

          {/* Saved Signatures */}
          {saved.length > 0 && (
            <div className="mt-5 pt-4 border-t border-zinc-200 dark:border-zinc-800">
              <p className="text-[11px] font-medium text-zinc-500 mb-2.5">
                {t.sigSaved}
              </p>
              <div className="flex flex-wrap gap-2">
                {saved.map((url, i) => (
                  <div
                    key={i}
                    className="group relative h-12 px-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white flex items-center cursor-pointer hover:border-blue-500 transition-colors"
                    onClick={() => handlePickSaved(url)}
                  >
                    <img
                      src={url}
                      alt="signature"
                      className="max-h-9 max-w-[110px] object-contain"
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeSaved(url);
                      }}
                      className="opacity-0 group-hover:opacity-100 absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-zinc-800 text-white flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
