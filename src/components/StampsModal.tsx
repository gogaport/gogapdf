import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  FileText,
  PenTool,
  Plus,
  RotateCcw,
  Sparkles,
  Stamp,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';
import { getT } from '../i18n/translations';
import { clampImageDimensions, isSafeRasterImageFile } from '../engine/fileSafety';
import {
  formatTodayDate,
  generateRubberStampDataUrl,
  processStampImageToDataUrl,
  resolvePresetText,
} from '../engine/stampProcessor';

const SIG_STORAGE_KEY = 'gogapdf-saved-signatures';
const STAMP_STORAGE_KEY = 'gogapdf-saved-stamps';
const REQ_STORAGE_KEY = 'gogapdf-requisite-presets';

const INK_COLORS = ['#0f172a', '#1d4ed8', '#1e3a8a'];
const STAMP_COLORS = ['#1d4ed8', '#1e3a8a', '#b91c1c', '#15803d', '#0f172a'];

export interface RequisitePreset {
  id: string;
  label: string;
  text: string;
}

interface SavedStampItem {
  id: string;
  dataUrl: string;
  aspectRatio: number;
}

export interface StampsModalProps {
  onConfirmSignature: (dataUrl: string, aspectRatio: number) => void;
  onConfirmStamp: (dataUrl: string, aspectRatio: number) => void;
  onConfirmRequisiteText: (text: string) => void;
}

function loadSavedSignatures(): string[] {
  try {
    const raw = localStorage.getItem(SIG_STORAGE_KEY);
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
    localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

function loadSavedStamps(): SavedStampItem[] {
  try {
    const raw = localStorage.getItem(STAMP_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveStampsToStorage(items: SavedStampItem[]) {
  try {
    localStorage.setItem(STAMP_STORAGE_KEY, JSON.stringify(items.slice(0, 8)));
  } catch {
    // ignore quota errors
  }
}

function defaultRequisites(locale: 'ru' | 'en'): RequisitePreset[] {
  if (locale === 'ru') {
    return [
      { id: 'def-copy', label: 'Копия верна', text: 'Копия верна\n{{DATE}}' },
      { id: 'def-fio', label: 'ФИО / Должность', text: 'Генеральный директор\nИванов И. И.' },
      {
        id: 'def-inn',
        label: 'ИНН / Реквизиты',
        text: 'ООО «Пример»\nИНН 7701234567 / КПП 770101001',
      },
    ];
  }
  return [
    { id: 'def-copy', label: 'Certified True Copy', text: 'CERTIFIED TRUE COPY\n{{DATE}}' },
    { id: 'def-fio', label: 'Name / Title', text: 'Managing Director\nJane Doe' },
    { id: 'def-inn', label: 'Company Details', text: 'Acme Corp.\nTax ID: 12-3456789' },
  ];
}

function loadRequisites(locale: 'ru' | 'en'): RequisitePreset[] {
  try {
    const raw = localStorage.getItem(REQ_STORAGE_KEY);
    if (!raw) return defaultRequisites(locale);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : defaultRequisites(locale);
  } catch {
    return defaultRequisites(locale);
  }
}

function saveRequisites(items: RequisitePreset[]) {
  try {
    localStorage.setItem(REQ_STORAGE_KEY, JSON.stringify(items.slice(0, 30)));
  } catch {
    // ignore quota errors
  }
}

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
      if (img[(y * width + x) * 4 + 3] > 10) {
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

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #e4e4e7 25%, transparent 25%), linear-gradient(-45deg, #e4e4e7 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e4e4e7 75%), linear-gradient(-45deg, transparent 75%, #e4e4e7 75%)',
  backgroundSize: '14px 14px',
  backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0',
  backgroundColor: '#fafafa',
};

export const StampsModal: React.FC<StampsModalProps> = ({
  onConfirmSignature,
  onConfirmStamp,
  onConfirmRequisiteText,
}) => {
  const open = useEditorStore((s) => s.signatureModalOpen);
  const setOpen = useEditorStore((s) => s.setSignatureModalOpen);
  const locale = useEditorStore((s) => s.locale);
  const addToast = useEditorStore((s) => s.addToast);
  const t = getT(locale);

  const [mainTab, setMainTab] = useState<'sign' | 'stamp-photo' | 'stamp-gen' | 'requisites'>(
    'sign'
  );

  // --- Signature tab state ---
  const [sigMode, setSigMode] = useState<'draw' | 'upload'>('draw');
  const [inkColor, setInkColor] = useState(INK_COLORS[0]);
  const [thickness, setThickness] = useState(3);
  const [hasStroke, setHasStroke] = useState(false);
  const [savedSigs, setSavedSigs] = useState<string[]>(() => loadSavedSignatures());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);

  // --- Stamp Photo (auto background removal) state ---
  const [savedStamps, setSavedStamps] = useState<SavedStampItem[]>(() => loadSavedStamps());
  const [rawStampImg, setRawStampImg] = useState<HTMLImageElement | null>(null);
  const [threshold, setThreshold] = useState(58);
  const [processedStamp, setProcessedStamp] = useState<{
    dataUrl: string;
    aspectRatio: number;
  } | null>(null);

  // --- Stamp Generator state ---
  const [genShape, setGenShape] = useState<'circle' | 'rect'>('circle');
  const [genTop, setGenTop] = useState(
    locale === 'ru' ? 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ' : 'LIMITED LIABILITY COMPANY'
  );
  const [genBottom, setGenBottom] = useState(
    locale === 'ru' ? 'РОССИЙСКАЯ ФЕДЕРАЦИЯ • МОСКВА' : 'OFFICIAL DOCUMENT STAMP'
  );
  const [genCenter, setGenCenter] = useState(locale === 'ru' ? '«ГОГАПДФ»' : 'GOGAPDF');
  const [genSub, setGenSub] = useState(locale === 'ru' ? 'ИНН 7701234567' : 'APPROVED');
  const [genColor, setGenColor] = useState(STAMP_COLORS[0]);

  // --- Requisites state ---
  const [requisites, setRequisites] = useState<RequisitePreset[]>(() => loadRequisites(locale));
  const [newReqLabel, setNewReqLabel] = useState('');
  const [newReqText, setNewReqText] = useState('');

  // Initialize signature drawing canvas
  useEffect(() => {
    if (!open || mainTab !== 'sign' || sigMode !== 'draw') return;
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
  }, [open, mainTab, sigMode]);

  // Live re-process uploaded rubber stamp whenever threshold changes
  useEffect(() => {
    if (!rawStampImg) {
      setProcessedStamp(null);
      return;
    }
    const res = processStampImageToDataUrl(rawStampImg, threshold);
    setProcessedStamp(res);
  }, [rawStampImg, threshold]);

  // Live generated stamp preview
  const generatedPreview = useMemo(() => {
    if (!open || mainTab !== 'stamp-gen') return null;
    return generateRubberStampDataUrl({
      shape: genShape,
      topText: genTop,
      bottomText: genBottom,
      centerText: genCenter,
      subCenterText: genSub,
      color: genColor,
    });
  }, [open, mainTab, genShape, genTop, genBottom, genCenter, genSub, genColor]);

  if (!open) return null;

  // --- Signature handlers ---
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
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  };

  const handleConfirmDraw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const trimmed = trimCanvasToDataUrl(canvas);
    if (!trimmed) return;
    setSavedSigs((prev) => saveSignatureToStorage(trimmed.dataUrl, prev));
    onConfirmSignature(trimmed.dataUrl, trimmed.aspectRatio);
    setOpen(false);
  };

  const handleUploadSig = (file: File) => {
    if (!isSafeRasterImageFile(file)) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const { width: safeW, height: safeH } = clampImageDimensions(
          img.naturalWidth,
          img.naturalHeight,
          1600
        );
        const c = document.createElement('canvas');
        c.width = safeW;
        c.height = safeH;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, safeW, safeH);
        const pngUrl = c.toDataURL('image/png');
        setSavedSigs((prev) => saveSignatureToStorage(pngUrl, prev));
        onConfirmSignature(pngUrl, safeW / Math.max(1, safeH));
        setOpen(false);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handlePickSavedSig = (url: string) => {
    const img = new Image();
    img.onload = () => {
      onConfirmSignature(url, img.naturalWidth / Math.max(1, img.naturalHeight));
      setOpen(false);
    };
    img.src = url;
  };

  const removeSavedSig = (url: string) => {
    const next = savedSigs.filter((s) => s !== url);
    setSavedSigs(next);
    try {
      localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  // --- Stamp Photo handlers ---
  const handleUploadStampPhoto = (file: File) => {
    if (!isSafeRasterImageFile(file)) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        setRawStampImg(img);
        setThreshold(58);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  };

  const addStampToLibrary = (dataUrl: string, aspectRatio: number) => {
    const item: SavedStampItem = {
      id: `stp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      dataUrl,
      aspectRatio,
    };
    const next = [item, ...savedStamps.filter((x) => x.dataUrl !== dataUrl)].slice(0, 8);
    setSavedStamps(next);
    saveStampsToStorage(next);
  };

  const removeSavedStamp = (id: string) => {
    const next = savedStamps.filter((x) => x.id !== id);
    setSavedStamps(next);
    saveStampsToStorage(next);
  };

  const handleSaveAndInsertPhotoStamp = () => {
    if (!processedStamp) return;
    addStampToLibrary(processedStamp.dataUrl, processedStamp.aspectRatio);
    onConfirmStamp(processedStamp.dataUrl, processedStamp.aspectRatio);
    setOpen(false);
  };

  // --- Requisites handlers ---
  const handleAddRequisite = () => {
    const label = newReqLabel.trim();
    const text = newReqText.trim();
    if (!label || !text) return;
    const item: RequisitePreset = {
      id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      text,
    };
    const next = [item, ...requisites];
    setRequisites(next);
    saveRequisites(next);
    setNewReqLabel('');
    setNewReqText('');
    addToast(t.reqSavedToast, 'success');
  };

  const handleDeleteRequisite = (id: string) => {
    const next = requisites.filter((r) => r.id !== id);
    setRequisites(next);
    saveRequisites(next);
  };

  const insertRequisite = (template: string) => {
    onConfirmRequisiteText(resolvePresetText(template));
    setOpen(false);
  };

  const todayStr = formatTodayDate();

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-lg bg-white dark:bg-[#121215] border border-zinc-200 dark:border-[#27272a] shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-[#27272a] flex items-center justify-between shrink-0">
          <h2 className="font-semibold text-sm">{t.sigModalTitle}</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t.sigCancel}
            className="p-1 rounded-md text-zinc-400 dark:text-[#71717a] hover:text-zinc-700 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main 4 Tabs */}
        <div className="px-4 pt-3 shrink-0 overflow-x-auto">
          <div className="inline-flex items-center rounded-md bg-zinc-100 dark:bg-[#09090b] dark:border dark:border-[#27272a] p-0.5 text-xs font-medium">
            {(
              [
                ['sign', <PenTool className="w-3.5 h-3.5" key="i" />, t.tabSign],
                ['stamp-photo', <Stamp className="w-3.5 h-3.5" key="i" />, t.tabStampPhoto],
                ['stamp-gen', <Sparkles className="w-3.5 h-3.5" key="i" />, t.tabStampGen],
                ['requisites', <FileText className="w-3.5 h-3.5" key="i" />, t.tabRequisites],
              ] as const
            ).map(([id, icon, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMainTab(id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[4px] whitespace-nowrap cursor-pointer transition-colors ${
                  mainTab === id
                    ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-[#a1a1aa] dark:hover:text-white'
                }`}
              >
                {icon}
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 overflow-y-auto flex-1">
          {/* TAB 1: SIGNATURE */}
          {mainTab === 'sign' && (
            <div>
              <div className="mb-3 inline-flex items-center rounded-md bg-zinc-100 dark:bg-[#09090b] dark:border dark:border-[#27272a] p-0.5 text-[11px] font-medium">
                <button
                  type="button"
                  onClick={() => setSigMode('draw')}
                  className={`px-2.5 py-1 rounded-[4px] cursor-pointer ${
                    sigMode === 'draw'
                      ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                      : 'text-zinc-500 dark:text-[#a1a1aa]'
                  }`}
                >
                  {t.sigDrawTab}
                </button>
                <button
                  type="button"
                  onClick={() => setSigMode('upload')}
                  className={`px-2.5 py-1 rounded-[4px] cursor-pointer ${
                    sigMode === 'upload'
                      ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                      : 'text-zinc-500 dark:text-[#a1a1aa]'
                  }`}
                >
                  {t.sigUploadTab}
                </button>
              </div>

              {sigMode === 'draw' ? (
                <>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-zinc-500 dark:text-[#a1a1aa]">
                        {t.sigColor}:
                      </span>
                      {INK_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setInkColor(c)}
                          className={`w-4 h-4 rounded-full cursor-pointer transition-transform ${
                            inkColor === c
                              ? 'ring-2 ring-offset-2 ring-zinc-900 dark:ring-[#60a5fa] dark:ring-offset-[#121215]'
                              : 'opacity-80 hover:opacity-100'
                          }`}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-xs text-zinc-500 dark:text-[#a1a1aa]">
                        {t.sigThickness}:
                      </span>
                      {[2, 3, 5].map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => setThickness(w)}
                          className={`w-6 h-6 rounded flex items-center justify-center cursor-pointer ${
                            thickness === w
                              ? 'bg-zinc-200 dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa]'
                              : 'text-zinc-500 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c]'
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

                  <div className="relative rounded-md border border-zinc-200 dark:border-[#27272a] bg-white overflow-hidden">
                    <div className="pointer-events-none absolute inset-x-6 bottom-9 border-b border-dashed border-zinc-200" />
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
                      className="px-2.5 py-1.5 rounded-md text-xs font-medium text-zinc-500 dark:text-[#a1a1aa] hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer"
                    >
                      {t.sigClear}
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setOpen(false)}
                        className="px-3 py-1.5 rounded-md text-xs font-medium text-zinc-600 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer"
                      >
                        {t.sigCancel}
                      </button>
                      <button
                        type="button"
                        disabled={!hasStroke}
                        onClick={handleConfirmDraw}
                        className="px-3.5 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] dark:border dark:border-[#3f3f46]/80 text-white dark:text-[#fafafa] text-xs font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
                      >
                        {t.sigInsert}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <label className="flex flex-col items-center justify-center h-44 rounded-md border border-dashed border-zinc-300 dark:border-[#27272a] bg-zinc-50/50 dark:bg-[#09090b] hover:border-zinc-400 dark:hover:border-[#3f3f46] cursor-pointer transition-colors">
                  <Upload className="w-5 h-5 text-zinc-400 dark:text-[#71717a] mb-2" />
                  <span className="text-xs text-zinc-500 dark:text-[#a1a1aa]">
                    {t.sigUploadHint}
                  </span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleUploadSig(f);
                    }}
                  />
                </label>
              )}

              {savedSigs.length > 0 && (
                <div className="mt-4 pt-3.5 border-t border-zinc-200 dark:border-[#27272a]">
                  <p className="text-[11px] font-medium text-zinc-500 dark:text-[#a1a1aa] mb-2">
                    {t.sigSaved}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {savedSigs.map((url, i) => (
                      <div
                        key={i}
                        className="group relative h-11 px-2 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white flex items-center cursor-pointer hover:border-zinc-400"
                        onClick={() => handlePickSavedSig(url)}
                      >
                        <img
                          src={url}
                          alt="signature"
                          className="max-h-8 max-w-[104px] object-contain"
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSavedSig(url);
                          }}
                          className="opacity-0 group-hover:opacity-100 absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-zinc-900 text-white flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: STAMP PHOTO UPLOAD + AUTO BG REMOVAL */}
          {mainTab === 'stamp-photo' && (
            <div className="space-y-4">
              {!rawStampImg ? (
                <label className="flex flex-col items-center justify-center h-44 px-4 text-center rounded-md border border-dashed border-zinc-300 dark:border-[#27272a] bg-zinc-50/50 dark:bg-[#09090b] hover:border-zinc-400 dark:hover:border-[#3f3f46] cursor-pointer transition-colors">
                  <Upload className="w-5 h-5 text-zinc-400 dark:text-[#71717a] mb-2" />
                  <span className="text-xs text-zinc-600 dark:text-[#a1a1aa] max-w-xs">
                    {t.stampUploadHint}
                  </span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleUploadStampPhoto(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              ) : (
                <div className="space-y-3">
                  {/* Live transparent PNG preview */}
                  <div
                    style={CHECKERBOARD_STYLE}
                    className="h-48 rounded-md border border-zinc-200 dark:border-[#27272a] flex items-center justify-center p-3 overflow-hidden"
                  >
                    {processedStamp ? (
                      <img
                        src={processedStamp.dataUrl}
                        alt="Processed stamp"
                        className="max-h-full max-w-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-red-600 bg-white/90 px-2.5 py-1 rounded">
                        {t.stampEmptyWarn}
                      </span>
                    )}
                  </div>

                  {/* Sensitivity slider */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <label className="text-zinc-600 dark:text-[#a1a1aa]">
                        {t.stampThresholdLabel}
                      </label>
                      <span className="font-mono tabular-nums text-zinc-900 dark:text-[#fafafa]">
                        {threshold}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={95}
                      value={threshold}
                      onChange={(e) => setThreshold(Number(e.target.value))}
                      className="w-full accent-zinc-900 dark:accent-[#60a5fa] cursor-pointer"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setRawStampImg(null)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-zinc-500 dark:text-[#a1a1aa] hover:bg-zinc-200/60 dark:hover:bg-[#18181c] cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{t.stampResetPhoto}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!processedStamp}
                      onClick={handleSaveAndInsertPhotoStamp}
                      className="px-3.5 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white dark:text-[#fafafa] text-xs font-medium disabled:opacity-40 cursor-pointer"
                    >
                      {t.stampSaveAndInsert}
                    </button>
                  </div>
                </div>
              )}

              {/* Saved Stamps Library */}
              {savedStamps.length > 0 && (
                <div className="pt-3.5 border-t border-zinc-200 dark:border-[#27272a]">
                  <p className="text-[11px] font-medium text-zinc-500 dark:text-[#a1a1aa] mb-2">
                    {t.stampSavedLibrary}
                  </p>
                  <div className="grid grid-cols-4 gap-2">
                    {savedStamps.map((item) => (
                      <div
                        key={item.id}
                        style={CHECKERBOARD_STYLE}
                        onClick={() => {
                          onConfirmStamp(item.dataUrl, item.aspectRatio);
                          setOpen(false);
                        }}
                        className="group relative h-20 p-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] flex items-center justify-center cursor-pointer hover:border-zinc-500 transition-colors"
                      >
                        <img
                          src={item.dataUrl}
                          alt="stamp"
                          className="max-h-full max-w-full object-contain"
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSavedStamp(item.id);
                          }}
                          className="opacity-0 group-hover:opacity-100 absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-zinc-900 text-white flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: CIRCULAR / RECTANGULAR STAMP GENERATOR */}
          {mainTab === 'stamp-gen' && (
            <div className="space-y-3.5">
              {/* Shape + Color row */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center rounded-md bg-zinc-100 dark:bg-[#09090b] dark:border dark:border-[#27272a] p-0.5 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setGenShape('circle')}
                    className={`px-2.5 py-1 rounded-[4px] cursor-pointer ${
                      genShape === 'circle'
                        ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                        : 'text-zinc-500 dark:text-[#a1a1aa]'
                    }`}
                  >
                    {t.stampGenShapeCircle}
                  </button>
                  <button
                    type="button"
                    onClick={() => setGenShape('rect')}
                    className={`px-2.5 py-1 rounded-[4px] cursor-pointer ${
                      genShape === 'rect'
                        ? 'bg-white dark:bg-[#27272a] text-zinc-900 dark:text-[#fafafa] shadow-2xs'
                        : 'text-zinc-500 dark:text-[#a1a1aa]'
                    }`}
                  >
                    {t.stampGenShapeRect}
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-zinc-500 dark:text-[#a1a1aa]">
                    {t.stampGenColorLabel}:
                  </span>
                  {STAMP_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setGenColor(c)}
                      className={`w-4 h-4 rounded-full cursor-pointer ${
                        genColor === c
                          ? 'ring-2 ring-offset-2 ring-zinc-900 dark:ring-[#60a5fa] dark:ring-offset-[#121215]'
                          : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>

              {/* Quick rectangular presets */}
              {genShape === 'rect' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    t.stampGenQuickCopy,
                    t.stampGenQuickPaid,
                    t.stampGenQuickReceived,
                    t.stampGenQuickOriginal,
                  ].map((label) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => {
                        setGenCenter(label);
                        setGenSub(todayStr);
                      }}
                      className="px-2 py-1 rounded border border-zinc-200 dark:border-[#27272a] bg-zinc-50 dark:bg-[#09090b] text-[11px] font-medium text-zinc-700 dark:text-[#d4d4d8] hover:border-zinc-400 cursor-pointer"
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setGenSub(todayStr)}
                    className="px-2 py-1 rounded border border-zinc-200 dark:border-[#27272a] text-[11px] text-blue-600 dark:text-[#60a5fa] hover:bg-blue-50/50 dark:hover:bg-[#18181c] cursor-pointer"
                  >
                    + {t.stampGenWithDate} ({todayStr})
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-center">
                {/* Preview */}
                <div
                  style={CHECKERBOARD_STYLE}
                  className="sm:col-span-5 h-44 rounded-md border border-zinc-200 dark:border-[#27272a] flex items-center justify-center p-3"
                >
                  {generatedPreview && (
                    <img
                      src={generatedPreview.dataUrl}
                      alt="Stamp preview"
                      className="max-h-full max-w-full object-contain"
                    />
                  )}
                </div>

                {/* Fields */}
                <div className="sm:col-span-7 space-y-2">
                  {genShape === 'circle' && (
                    <>
                      <div>
                        <label className="block text-[11px] text-zinc-500 dark:text-[#a1a1aa] mb-0.5">
                          {t.stampGenTopLabel}
                        </label>
                        <input
                          type="text"
                          value={genTop}
                          onChange={(e) => setGenTop(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 dark:text-[#a1a1aa] mb-0.5">
                          {t.stampGenBottomLabel}
                        </label>
                        <input
                          type="text"
                          value={genBottom}
                          onChange={(e) => setGenBottom(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs"
                        />
                      </div>
                    </>
                  )}
                  <div>
                    <label className="block text-[11px] text-zinc-500 dark:text-[#a1a1aa] mb-0.5">
                      {t.stampGenCenterLabel}
                    </label>
                    <input
                      type="text"
                      value={genCenter}
                      onChange={(e) => setGenCenter(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-500 dark:text-[#a1a1aa] mb-0.5">
                      {t.stampGenSubLabel}
                    </label>
                    <input
                      type="text"
                      value={genSub}
                      onChange={(e) => setGenSub(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={!generatedPreview}
                  onClick={() => {
                    if (!generatedPreview) return;
                    addStampToLibrary(generatedPreview.dataUrl, generatedPreview.aspectRatio);
                    addToast(t.reqSavedToast, 'success');
                  }}
                  className="px-3 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] text-xs font-medium text-zinc-700 dark:text-[#e4e4e7] hover:bg-zinc-100 dark:hover:bg-[#18181c] cursor-pointer"
                >
                  {t.stampGenSaveBtn}
                </button>
                <button
                  type="button"
                  disabled={!generatedPreview}
                  onClick={() => {
                    if (!generatedPreview) return;
                    addStampToLibrary(generatedPreview.dataUrl, generatedPreview.aspectRatio);
                    onConfirmStamp(generatedPreview.dataUrl, generatedPreview.aspectRatio);
                    setOpen(false);
                  }}
                  className="px-3.5 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white dark:text-[#fafafa] text-xs font-medium cursor-pointer"
                >
                  {t.stampGenInsertBtn}
                </button>
              </div>
            </div>
          )}

          {/* TAB 4: REQUISITES & QUICK STAMPS */}
          {mainTab === 'requisites' && (
            <div className="space-y-4">
              {/* 1-click Today's Date card */}
              <div className="flex items-center justify-between gap-3 p-3 rounded-md border border-zinc-200 dark:border-[#27272a] bg-zinc-50/70 dark:bg-[#09090b]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-md bg-white dark:bg-[#18181c] border border-zinc-200 dark:border-[#27272a] flex items-center justify-center text-zinc-600 dark:text-[#60a5fa] shrink-0">
                    <Calendar className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-900 dark:text-[#fafafa]">
                      {t.reqQuickDateBtn}{' '}
                      <span className="font-mono text-zinc-500 dark:text-[#a1a1aa] font-normal">
                        ({todayStr})
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-[#a1a1aa] truncate">
                      {t.reqQuickDateDesc}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => insertRequisite(todayStr)}
                  className="px-3 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white dark:text-[#fafafa] text-xs font-medium cursor-pointer shrink-0"
                >
                  {t.reqInsertBtn}
                </button>
              </div>

              {/* Saved Requisites list */}
              <div className="space-y-2">
                <p className="text-[11px] font-medium text-zinc-500 dark:text-[#a1a1aa]">
                  {t.reqSavedTitle}
                </p>
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                  {requisites.map((preset) => (
                    <div
                      key={preset.id}
                      className="flex items-start justify-between gap-2 p-2.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#121215] hover:border-zinc-300 dark:hover:border-[#3f3f46] transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-zinc-900 dark:text-[#fafafa]">
                          {preset.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-[#a1a1aa] whitespace-pre-wrap break-words">
                          {resolvePresetText(preset.text)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => insertRequisite(preset.text)}
                          className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white text-[11px] font-medium cursor-pointer"
                        >
                          {t.reqInsertBtn}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteRequisite(preset.id)}
                          aria-label={t.deleteBlock}
                          className="p-1 rounded text-zinc-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Add new preset */}
              <div className="pt-3 border-t border-zinc-200 dark:border-[#27272a] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-zinc-500 dark:text-[#a1a1aa]">
                    {t.reqAddTitle}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setNewReqText((prev) =>
                        prev ? `${prev}${prev.endsWith(' ') || prev.endsWith('\n') ? '' : ' '}{{DATE}}` : '{{DATE}}'
                      )
                    }
                    className="text-[11px] font-mono text-blue-600 dark:text-[#60a5fa] hover:underline cursor-pointer"
                  >
                    {t.reqInsertDateToken}
                  </button>
                </div>
                <input
                  type="text"
                  value={newReqLabel}
                  onChange={(e) => setNewReqLabel(e.target.value)}
                  placeholder={t.reqLabelPlaceholder}
                  className="w-full px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs"
                />
                <textarea
                  rows={2}
                  value={newReqText}
                  onChange={(e) => setNewReqText(e.target.value)}
                  placeholder={t.reqTextPlaceholder}
                  className="w-full px-2.5 py-1.5 rounded-md border border-zinc-200 dark:border-[#27272a] bg-white dark:bg-[#09090b] text-xs resize-none"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!newReqLabel.trim() || !newReqText.trim()}
                    onClick={handleAddRequisite}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-zinc-900 hover:bg-zinc-800 dark:bg-[#27272a] dark:hover:bg-[#3f3f46] text-white text-xs font-medium disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t.reqAddBtn}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
