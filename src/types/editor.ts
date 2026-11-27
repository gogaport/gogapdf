export type Locale = 'ru' | 'en';
export type Theme = 'light' | 'dark';
export type FontFamily = 'arial' | 'times' | 'modern' | 'georgia' | 'mono';
export type CoverMode = 'auto-solid' | 'inpaint' | 'custom' | 'transparent';
export type ToolType = 'select' | 'text' | 'whiteout' | 'image' | 'signature';

export interface TextBlock {
  id: string;
  pageIndex: number;
  source: 'pdf' | 'ocr';

  // Original detected box in unscaled viewport coordinates (scale = 1.0, top-left origin)
  origX: number;
  origY: number;
  origWidth: number;
  origHeight: number;
  origBaselineY: number;
  origText: string;
  origFontSize: number;
  origFontFamily: FontFamily;
  origBold: boolean;
  origItalic: boolean;
  origColor: string;
  origBgColor: string;
  origLetterSpacing: number;
  isTexturedBg: boolean;

  // Current editable state
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontFamily: FontFamily;
  bold: boolean;
  italic: boolean;
  color: string;
  letterSpacing: number;
  coverMode: CoverMode;
  coverColor: string;
  inpaintDataUrl?: string;
  isModified: boolean;
  isDeleted?: boolean;
}

export interface FreeTextItem {
  id: string;
  kind: 'text';
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
  fontFamily: FontFamily;
  bold: boolean;
  italic: boolean;
  color: string;
  bgColor: string | null;
}

export interface WhiteoutItem {
  id: string;
  kind: 'whiteout';
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

export interface ImageItem {
  id: string;
  kind: 'image';
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  dataUrl: string;
  mimeType: 'image/png' | 'image/jpeg';
  aspectRatio: number;
  isSignature?: boolean;
}

export type OverlayItem = FreeTextItem | WhiteoutItem | ImageItem;

export interface PageMeta {
  pageIndex: number;
  width: number;
  height: number;
  rotation: number;
  isLikelyScan: boolean;
  ocrDone: boolean;
  textCount: number;
}

export interface Selection {
  type: 'textBlock' | 'overlay';
  id: string;
  pageIndex: number;
}

export interface EditorSnapshot {
  textBlocks: Record<number, TextBlock[]>;
  overlays: Record<number, OverlayItem[]>;
}

export interface ToastMessage {
  id: string;
  text: string;
  variant?: 'info' | 'success' | 'error';
}
