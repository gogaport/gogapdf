export type Locale = 'ru' | 'en';
export type Theme = 'light' | 'dark';
export type FontFamily = 'arial' | 'times' | 'modern' | 'georgia' | 'mono';
export type CoverMode = 'auto-solid' | 'inpaint' | 'custom' | 'transparent';
export type ToolType = 'select' | 'text' | 'whiteout' | 'image' | 'signature';

export interface CoverRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DocumentFontInfo {
  id: string;
  pdfFontName: string;
  displayName: string;
  baseFamilyName: string;
  cssFamily: string;
  weight: number;
  italic: boolean;
  fallbackFamily: FontFamily;
  webFontSlug: string | null;
  hasEmbeddedData: boolean;
  canEmbedInPdf: boolean;
  isTrueType: boolean;
  glyphCount: number;
}

export interface TextBlock {
  id: string;
  pageIndex: number;
  source: 'pdf' | 'ocr';

  // Original detected box in unscaled viewport coordinates (scale = 1.0, top-left origin)
  origX: number;
  origY: number;
  origWidth: number;
  origHeight: number;
  origBaselineX: number;
  origBaselineY: number;
  /** Exact neighbor-clamped cover rect(s) that erase original ink without clipping adjacent lines */
  origCoverRects?: CoverRect[];
  /** True when multi-line prose was grouped into a single editable flowing paragraph */
  isParagraph?: boolean;
  /** Measured baseline-to-baseline ratio (e.g. 1.16..1.45) for exact multi-line spacing */
  lineHeightRatio?: number;
  /** Detected paragraph text alignment */
  textAlign?: 'left' | 'center' | 'right';
  /** Horizontal text matrix scale ratio (scaleX / scaleY, default 1.0) */
  horizScale?: number;
  /** True when PDF simulated bold on a regular embedded font via Tr=2 stroke or double-strike */
  isSyntheticBold?: boolean;
  /** CSS clockwise rotation in degrees (0 = horizontal, -90 = bottom-to-top, 90 = top-to-bottom, 180 = inverted) */
  rotation: number;
  origText: string;
  origFontSize: number;
  origFontFamily: FontFamily;
  origDocFontId?: string;
  origFontWeight: number;
  origWebFontSlug?: string | null;
  origBold: boolean;
  origItalic: boolean;
  origUnderline: boolean;
  underlineOffset?: number;
  underlineThickness?: number;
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
  docFontId?: string;
  fontWeight: number;
  webFontSlug?: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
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
  docFontId?: string;
  fontWeight?: number;
  webFontSlug?: string | null;
  bold: boolean;
  italic: boolean;
  underline?: boolean;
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
