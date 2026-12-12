/**
 * On-demand exact full-charset TrueType (.ttf) companion font loader backed by
 * Fontsource API + jsDelivr CDN (zero bundle bloat, 1,800+ Google/open fonts,
 * every static weight 100-900, Latin + Latin-Ext + Cyrillic + Greek subsets).
 *
 * Used for:
 *  1) Seamless per-glyph fallback when a user types a character missing from a
 *     PDF's subsetted embedded font (e.g. typing 'g' in "August" when only "July"
 *     was embedded in Inter SemiBold) — preserving the EXACT typeface AND weight!
 *  2) Non-embedded PDF fonts or when user toggles Bold/Italic to a weight not
 *     embedded in the original PDF.
 *  3) Completely offline-safe: any network error or timeout degrades silently
 *     to the embedded PDF font + local bundled TTFs.
 */

import type { FontFamily } from '../types/editor';

export interface FontsourceMeta {
  id: string;
  family: string;
  subsets: string[];
  weights: number[];
  styles: string[];
  unicodeRange?: Record<string, string>;
  variants?: Record<
    string,
    Record<string, Record<string, { url?: { ttf?: string; woff2?: string } }>>
  >;
}

export interface LoadedWebSubset {
  subset: string;
  bytes: Uint8Array;
  unicodeRange?: string;
}

export interface PopularWebFont {
  slug: string;
  label: string;
  fallbackFamily: FontFamily;
}

export const POPULAR_WEB_FONTS: PopularWebFont[] = [
  { slug: 'inter', label: 'Inter', fallbackFamily: 'modern' },
  { slug: 'roboto', label: 'Roboto', fallbackFamily: 'modern' },
  { slug: 'open-sans', label: 'Open Sans', fallbackFamily: 'modern' },
  { slug: 'montserrat', label: 'Montserrat', fallbackFamily: 'modern' },
  { slug: 'poppins', label: 'Poppins', fallbackFamily: 'modern' },
  { slug: 'lato', label: 'Lato', fallbackFamily: 'modern' },
  { slug: 'plus-jakarta-sans', label: 'Plus Jakarta Sans', fallbackFamily: 'modern' },
  { slug: 'dm-sans', label: 'DM Sans', fallbackFamily: 'modern' },
  { slug: 'jost', label: 'Jost (Futura)', fallbackFamily: 'modern' },
  { slug: 'carlito', label: 'Calibri (Carlito)', fallbackFamily: 'modern' },
  { slug: 'arimo', label: 'Arial (Arimo)', fallbackFamily: 'arial' },
  { slug: 'nunito', label: 'Nunito', fallbackFamily: 'modern' },
  { slug: 'work-sans', label: 'Work Sans', fallbackFamily: 'modern' },
  { slug: 'pt-sans', label: 'PT Sans', fallbackFamily: 'modern' },
  { slug: 'source-sans-3', label: 'Source Sans 3', fallbackFamily: 'modern' },
  { slug: 'ubuntu', label: 'Ubuntu', fallbackFamily: 'modern' },
  { slug: 'fira-sans', label: 'Fira Sans', fallbackFamily: 'modern' },
  { slug: 'ibm-plex-sans', label: 'IBM Plex Sans', fallbackFamily: 'modern' },
  { slug: 'manrope', label: 'Manrope', fallbackFamily: 'modern' },
  { slug: 'raleway', label: 'Raleway', fallbackFamily: 'modern' },
  { slug: 'oswald', label: 'Oswald', fallbackFamily: 'arial' },
  { slug: 'tinos', label: 'Times (Tinos)', fallbackFamily: 'times' },
  { slug: 'caladea', label: 'Cambria (Caladea)', fallbackFamily: 'georgia' },
  { slug: 'merriweather', label: 'Merriweather', fallbackFamily: 'georgia' },
  { slug: 'lora', label: 'Lora', fallbackFamily: 'georgia' },
  { slug: 'pt-serif', label: 'PT Serif', fallbackFamily: 'times' },
  { slug: 'playfair-display', label: 'Playfair Display', fallbackFamily: 'georgia' },
  { slug: 'eb-garamond', label: 'EB Garamond', fallbackFamily: 'georgia' },
  { slug: 'jetbrains-mono', label: 'JetBrains Mono', fallbackFamily: 'mono' },
  { slug: 'roboto-mono', label: 'Roboto Mono', fallbackFamily: 'mono' },
];

const KNOWN_ALIAS_TO_SLUG: Array<[RegExp, string]> = [
  // Exact popular Google / Web / UI fonts
  [/^inter[\s_-]?tight/i, 'inter-tight'],
  [/^inter(?:[\s_-]?(?:ui|display|text|var|variable))?(?:\s|$)/i, 'inter'],
  [/^plus[\s_-]?jakarta[\s_-]?sans/i, 'plus-jakarta-sans'],
  [/^dm[\s_-]?sans/i, 'dm-sans'],
  [/^dm[\s_-]?mono/i, 'dm-mono'],
  [/^dm[\s_-]?serif/i, 'dm-serif-display'],
  [/^roboto[\s_-]?condensed/i, 'roboto-condensed'],
  [/^roboto[\s_-]?mono/i, 'roboto-mono'],
  [/^roboto[\s_-]?slab/i, 'roboto-slab'],
  [/^roboto(?:\s|$)/i, 'roboto'],
  [/^open[\s_-]?sans/i, 'open-sans'],
  [/^montserrat/i, 'montserrat'],
  [/^poppins/i, 'poppins'],
  [/^lato(?:\s|$)/i, 'lato'],
  [/^source[\s_-]?sans/i, 'source-sans-3'],
  [/^source[\s_-]?serif/i, 'source-serif-4'],
  [/^source[\s_-]?code/i, 'source-code-pro'],
  [/^pt[\s_-]?sans/i, 'pt-sans'],
  [/^pt[\s_-]?serif/i, 'pt-serif'],
  [/^pt[\s_-]?mono/i, 'pt-mono'],
  [/^pt[\s_-]?root/i, 'inter'],
  [/^nunito[\s_-]?sans/i, 'nunito-sans'],
  [/^nunito(?:\s|$)/i, 'nunito'],
  [/^rubik(?:\s|$)/i, 'rubik'],
  [/^manrope/i, 'manrope'],
  [/^ubuntu[\s_-]?mono/i, 'ubuntu-mono'],
  [/^ubuntu(?:\s|$)/i, 'ubuntu'],
  [/^fira[\s_-]?code/i, 'fira-code'],
  [/^fira[\s_-]?mono/i, 'fira-mono'],
  [/^fira[\s_-]?sans/i, 'fira-sans'],
  [/^work[\s_-]?sans/i, 'work-sans'],
  [/^ibm[\s_-]?plex[\s_-]?sans/i, 'ibm-plex-sans'],
  [/^ibm[\s_-]?plex[\s_-]?serif/i, 'ibm-plex-serif'],
  [/^ibm[\s_-]?plex[\s_-]?mono/i, 'ibm-plex-mono'],
  [/^merriweather/i, 'merriweather'],
  [/^lora(?:\s|$)/i, 'lora'],
  [/^playfair[\s_-]?display/i, 'playfair-display'],
  [/^golos/i, 'golos-text'],
  [/^onest/i, 'onest'],
  [/^oswald/i, 'oswald'],
  [/^raleway/i, 'raleway'],
  [/^mulish/i, 'mulish'],
  [/^barlow[\s_-]?condensed/i, 'barlow-condensed'],
  [/^barlow/i, 'barlow'],
  [/^outfit/i, 'outfit'],
  [/^quicksand/i, 'quicksand'],
  [/^jost/i, 'jost'],
  [/^figtree/i, 'figtree'],
  [/^sora(?:\s|$)/i, 'sora'],
  [/^urbanist/i, 'urbanist'],
  [/^archivo[\s_-]?narrow/i, 'archivo-narrow'],
  [/^archivo/i, 'archivo'],
  [/^albert[\s_-]?sans/i, 'albert-sans'],
  [/^be[\s_-]?vietnam/i, 'be-vietnam-pro'],
  [/^bitter/i, 'bitter'],
  [/^libre[\s_-]?baskerville/i, 'libre-baskerville'],
  [/^jetbrains[\s_-]?mono/i, 'jetbrains-mono'],
  [/^space[\s_-]?mono/i, 'space-mono'],
  [/^noto[\s_-]?sans[\s_-]?mono/i, 'noto-sans-mono'],
  [/^noto[\s_-]?sans/i, 'noto-sans'],
  [/^noto[\s_-]?serif/i, 'noto-serif'],
  [/^space[\s_-]?grotesk/i, 'space-grotesk'],
  [/^lexend/i, 'lexend'],
  [/^karla(?:\s|$)/i, 'karla'],
  [/^heebo/i, 'heebo'],
  [/^hind(?:\s|$)/i, 'hind'],
  [/^cabin(?:\s|$)/i, 'cabin'],
  [/^exo[\s_-]?2/i, 'exo-2'],
  [/^titillium/i, 'titillium-web'],
  [/^arvo/i, 'arvo'],
  [/^crimson/i, 'crimson-pro'],
  [/^eb[\s_-]?garamond/i, 'eb-garamond'],
  [/^cormorant/i, 'cormorant-garamond'],
  [/^spectral/i, 'spectral'],
  [/^alegreya/i, 'alegreya'],
  [/^vollkorn/i, 'vollkorn'],
  [/^inconsolata/i, 'inconsolata'],
  [/^comfortaa/i, 'comfortaa'],
  [/^commissioner/i, 'commissioner'],
  [/^jura/i, 'jura'],
  [/^arimo/i, 'arimo'],
  [/^tinos/i, 'tinos'],
  [/^cousine/i, 'cousine'],
  [/^carlito/i, 'carlito'],
  [/^caladea/i, 'caladea'],
  [/^bebas[\s_-]?neue/i, 'bebas-neue'],

  // Proprietary Office / OS / Brand / Corporate / LaTeX fonts -> exact metric or closest open-source match
  [/^calibri/i, 'carlito'],
  [/^cambria/i, 'caladea'],
  [/^aptos/i, 'inter'],
  [/^corbel|^candara/i, 'open-sans'],
  [/^constantia/i, 'noto-serif'],
  [/^arial[\s_-]?narrow|^helvetica[\s_-]?(?:neue[\s_-]?)?(?:condensed|narrow)|^deja[\s_-]?vu[\s_-]?sans[\s_-]?condensed/i, 'archivo-narrow'],
  [/^arial|helvetica|liberation[\s_-]?sans|neue[\s_-]?haas|nimbus[\s_-]?san|free[\s_-]?sans|swiss|pragmatica|helios|univers|franklin[\s_-]?gothic|akzidenz|aktiv[\s_-]?grotesk|loma/i, 'arimo'],
  [/^times|liberation[\s_-]?serif|nimbus[\s_-]?rom|free[\s_-]?serif|century[\s_-]?schoolbook|charter/i, 'tinos'],
  [/^cm[rbs]|^lm[\s_-]?roman|^cmu[\s_-]?serif|^computer[\s_-]?modern/i, 'eb-garamond'],
  [/^cmss|^lm[\s_-]?sans|^cmu[\s_-]?sans/i, 'inter'],
  [/^cmtt|^lm[\s_-]?mono|^cmu[\s_-]?typewriter/i, 'jetbrains-mono'],
  [/^courier|liberation[\s_-]?mono|nimbus[\s_-]?mon|free[\s_-]?mono/i, 'cousine'],
  [/^sf[\s_-]?(?:pro|ui|compact|display|text)|san[\s_-]?francisco|apple[\s_-]?system|segoe[\s_-]?ui|^segoe(?:\s|$)/i, 'inter'],
  [/^yandex[\s_-]?sans|tinkoff[\s_-]?sans|vk[\s_-]?sans|sber[\s_-]?sans|sb[\s_-]?sans|tilda[\s_-]?sans|als[\s_-]?hauss|rf[\s_-]?dewi|vela[\s_-]?sans|graphik|interstate|sohne|söhne|suisse|geist(?:\s|$)|neue[\s_-]?montreal|roobert|aeonik/i, 'inter'],
  [/^verdana|tahoma|lucida[\s_-]?sans|lucida[\s_-]?grande/i, 'open-sans'],
  [/^trebuchet|optima|ff[\s_-]?meta|syntax|rotis|fs[\s_-]?me|pf[\s_-]?beau/i, 'fira-sans'],
  [/^georgia/i, 'lora'],
  [/^garamond|sabon|bembo/i, 'eb-garamond'],
  [/^palatino|book[\s_-]?antiqua|minion|didot|bodoni/i, 'crimson-pro'],
  [/^baskerville|caslon|hoefler|bookman|utopia/i, 'libre-baskerville'],
  [/^futura|century[\s_-]?gothic|avant[\s_-]?garde|tw[\s_-]?cen|itc[\s_-]?avant/i, 'jost'],
  [/^azo[\s_-]?sans|gotham|gotha[\s_-]?pro|proxima[\s_-]?nova|metropolis|museo[\s_-]?sans|geometria|panton|visby|qanelas|campton|galano|gordita|geomanist|axiforma|mark[\s_-]?pro/i, 'montserrat'],
  [/^avenir|circular|gilroy|tt[\s_-]?norms|tt[\s_-]?commons|tt[\s_-]?hoves|circe|gt[\s_-]?walsheim|cera[\s_-]?pro|euclid|brandon|averta|sofia[\s_-]?pro|satoshi|centra|eina|moderat|harmonia|neutra/i, 'plus-jakarta-sans'],
  [/^myriad|frutiger|gill[\s_-]?sans|the[\s_-]?sans|klavika|corpid/i, 'source-sans-3'],
  [/^din[\s_-]?condensed|trade[\s_-]?gothic|news[\s_-]?gothic|alternate[\s_-]?gothic/i, 'barlow-condensed'],
  [/^din(?:[\s_-]?(?:pro|next))?\b|bahnschrift/i, 'barlow'],
  [/^impact/i, 'anton'],
  [/^comic[\s_-]?sans/i, 'comic-neue'],
  [/^brush[\s_-]?script|segoe[\s_-]?script|lucida[\s_-]?handwriting/i, 'dancing-script'],
  [/^rockwell|clarendon|museo[\s_-]?slab|egyptienne/i, 'arvo'],
  [/^copperplate|trajan/i, 'cinzel'],
  [/^consolas|menlo|monaco|lucida[\s_-]?console|cascadia|sf[\s_-]?mono|hack(?:\s|$)|meslo|input[\s_-]?mono|operator[\s_-]?mono|andale[\s_-]?mono|geist[\s_-]?mono/i, 'jetbrains-mono'],
  [/^deja[\s_-]?vu[\s_-]?sans[\s_-]?mono/i, 'jetbrains-mono'],
  [/^deja[\s_-]?vu[\s_-]?serif/i, 'noto-serif'],
  [/^deja[\s_-]?vu[\s_-]?sans/i, 'noto-sans'],
];

const OBFUSCATED_NAME_RE =
  /^(?:cidfont|tt\d+|f\d+|g_d\d+_f\d+|font\d+|c\d+_\d+|t\d+|subset|unknown|unnamed|pdf|xobject)/i;

const metaCache = new Map<string, Promise<FontsourceMeta | null>>();
const notFoundSlugs = new Set<string>();
const subsetBytesCache = new Map<string, Promise<Uint8Array | null>>();
const registeringFaces = new Map<string, Promise<void>>();
const loadedSubsetsByVariant = new Map<string, Map<string, LoadedWebSubset>>();

const listeners = new Set<() => void>();

export function onWebFontLoaded(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function notifyWebFontLoaded() {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Pick a verified weight-rich Fontsource companion slug (full Latin + Cyrillic + symbols)
 * matching the font category when the original PDF font name is proprietary / 404 / obfuscated.
 */
export function getCategoryFallbackWebSlug(
  family: FontFamily,
  weight = 400
): string {
  switch (family) {
    case 'mono':
      return 'jetbrains-mono';
    case 'georgia':
      return 'noto-serif';
    case 'times':
      return weight === 400 || weight === 700 ? 'tinos' : 'noto-serif';
    case 'arial':
      return weight >= 400 && weight <= 700 ? 'arimo' : 'inter';
    default:
      return 'inter';
  }
}

/**
 * Resolve the effective Fontsource slug for CSS & PDF export:
 * if a proprietary slug already returned HTTP 404 from Fontsource, transparently
 * redirect to the verified weight-rich category companion slug.
 */
export function resolveEffectiveWebSlug(
  slug: string | null | undefined,
  fallbackFamily: FontFamily,
  weight = 400
): string | null {
  if (!slug) return null;
  if (notFoundSlugs.has(slug)) {
    return getCategoryFallbackWebSlug(fallbackFamily, weight);
  }
  return slug;
}

/**
 * Strip PDF subset prefix (e.g. "ABCDEF+"), trailing numeric suffixes ("-9742"),
 * optical-size tags ("_18pt"), and style/weight suffixes to get a clean family name.
 * Preserves width modifiers (`Condensed`, `Narrow`) so condensed fonts match their exact companion!
 */
export function extractBaseFamilyName(rawName: string): string {
  if (!rawName) return '';
  let name = rawName.trim();
  // Strip 6-letter subset prefix e.g. "ABCDEF+Inter-SemiBold"
  name = name.replace(/^[A-Z]{6}\+/, '');
  // Strip trailing random numeric IDs from pdf-lib/subsetters e.g. "NotoSans-Bold-9742" or "Inter-SemiBold-7720-3800"
  name = name.replace(/(?:[-_]\d{3,6})+$/, '');
  // Strip optical size markers e.g. "Inter_18pt-SemiBold" or "Inter 24pt"
  name = name.replace(/[\s_-]?\d{1,2}pt\b/gi, '');
  // Strip PostScript foundry suffixes at the end
  name = name.replace(/(?:PSMT|MT|PS|Std|Pro|LT|WGL|Cyr|EF|BQ|BT|TT)$/i, '');
  // Strip trailing weight/style tokens (loop in case of "SemiBoldItalic" or "-Bold-Oblique"),
  // intentionally keeping width modifiers (`Condensed`/`Narrow`) intact for accurate alias matching!
  const styleTail =
    /[\s_-]*(?:extra[\s_-]?light|ultra[\s_-]?light|semi[\s_-]?bold|demi[\s_-]?bold|extra[\s_-]?bold|ultra[\s_-]?bold|bold[\s_-]?italic|bold[\s_-]?oblique|medium[\s_-]?italic|light[\s_-]?italic|thin|hairline|extralight|ultralight|xlight|light|regular|regu|reg|normal|roman|book|medium|med|semibold|demibold|demi|semi|bold|extrabold|ultrabold|xbold|black|heavy|italic|oblique|slant|slanted|kursiv|bd|bi|it|rg|md|sb|lt|bk|display|text|caption|subhead|web)$/i;
  for (let i = 0; i < 4; i++) {
    const next = name.replace(styleTail, '').trim();
    if (next === name || next.length < 2) break;
    name = next;
  }
  // Insert spaces into CamelCase e.g. "PlusJakartaSans" -> "Plus Jakarta Sans"
  name = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\bDeja Vu\b/g, 'DejaVu')
    .replace(/\bJet Brains\b/g, 'JetBrains')
    .replace(/\bOpen Sans\b/gi, 'Open Sans')
    .trim();

  return name;
}

/**
 * Resolve a PDF font's clean base family name to a Fontsource font slug,
 * or null if the font name is obfuscated / generic.
 */
export function resolveWebFontSlug(baseFamilyName: string): string | null {
  const clean = baseFamilyName.trim();
  if (!clean || clean.length < 2) return null;
  if (OBFUSCATED_NAME_RE.test(clean)) return null;

  for (const [re, slug] of KNOWN_ALIAS_TO_SLUG) {
    if (re.test(clean)) return slug;
  }

  // Automatic slug normalization for any Google Font name (e.g. "Barlow Semi Condensed" -> "barlow-semi-condensed")
  const slug = clean
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');

  if (!slug || slug.length < 2 || slug.length > 48 || /^\d+$/.test(slug)) {
    return null;
  }
  return slug;
}

export function getWebFontCssFamily(
  slug: string,
  weight: number,
  italic: boolean
): string {
  const safeSlug = slug.replace(/[^a-z0-9-]/gi, '');
  const normWeight = Math.min(900, Math.max(100, Math.round(weight / 100) * 100));
  return `GogaWeb_${safeSlug}_${normWeight}_${italic ? 'i' : 'n'}`;
}

function variantCacheKey(slug: string, weight: number, italic: boolean): string {
  const normWeight = Math.min(900, Math.max(100, Math.round(weight / 100) * 100));
  return `${slug}:${normWeight}:${italic ? 'italic' : 'normal'}`;
}

export function detectNeededSubsets(text: string): string[] {
  const subsets = new Set<string>(['latin']);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x0400 && code <= 0x045f) ||
      code === 0x0490 ||
      code === 0x0491 ||
      code === 0x04b0 ||
      code === 0x04b1 ||
      code === 0x2116 // №
    ) {
      subsets.add('cyrillic');
    } else if (
      (code >= 0x0460 && code <= 0x052f) ||
      code === 0x20b4 // ₴
    ) {
      subsets.add('cyrillic-ext');
    } else if (
      (code >= 0x0100 && code <= 0x02ff) ||
      (code >= 0x1e00 && code <= 0x1eff) ||
      (code >= 0x20a0 && code <= 0x20cf && code !== 0x20ac) || // ₽, ₸, etc.
      code === 0x2113
    ) {
      subsets.add('latin-ext');
    } else if (code >= 0x0370 && code <= 0x03ff) {
      subsets.add('greek');
    } else if (code >= 0x0590 && code <= 0x05ff) {
      subsets.add('hebrew');
    } else if (code >= 0x0600 && code <= 0x06ff) {
      subsets.add('arabic');
    }
  }
  return Array.from(subsets);
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number
): Promise<{ res: Response | null; status: number }> {
  if (typeof fetch !== 'function') return { res: null, status: 0 };
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      mode: 'cors',
      signal: ctrl?.signal,
    });
    return { res: res.ok ? res : null, status: res.status };
  } catch {
    return { res: null, status: 0 };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function fetchFontsourceMeta(slug: string): Promise<FontsourceMeta | null> {
  const existing = metaCache.get(slug);
  if (existing) return existing;

  const promise = (async (): Promise<FontsourceMeta | null> => {
    const { res, status } = await fetchWithTimeout(
      `https://api.fontsource.org/v1/fonts/${encodeURIComponent(slug)}`,
      4500
    );
    if (!res) {
      if (status === 404) {
        notFoundSlugs.add(slug);
      }
      return null;
    }
    try {
      const json = (await res.json()) as FontsourceMeta;
      if (!json || !Array.isArray(json.weights) || json.weights.length === 0) {
        notFoundSlugs.add(slug);
        return null;
      }
      return json;
    } catch {
      return null;
    }
  })();

  metaCache.set(slug, promise);
  return promise;
}

function pickClosestWeight(available: number[], target: number): number {
  let best = available[0];
  let bestDiff = Math.abs(best - target);
  for (const w of available) {
    const diff = Math.abs(w - target);
    if (diff < bestDiff || (diff === bestDiff && w >= target)) {
      best = w;
      bestDiff = diff;
    }
  }
  return best;
}

function isValidSfntBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 64) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = view.getUint32(0, false);
  return sig === 0x00010000 || sig === 0x74727565 || sig === 0x4f54544f;
}

async function fetchSubsetTtfBytes(
  slug: string,
  actualWeight: number,
  actualStyle: 'normal' | 'italic',
  subset: string,
  meta: FontsourceMeta
): Promise<Uint8Array | null> {
  const key = `${slug}:${actualWeight}:${actualStyle}:${subset}`;
  const cached = subsetBytesCache.get(key);
  if (cached) return cached;

  const url =
    meta.variants?.[String(actualWeight)]?.[actualStyle]?.[subset]?.url?.ttf ||
    `https://cdn.jsdelivr.net/fontsource/fonts/${encodeURIComponent(slug)}@latest/${subset}-${actualWeight}-${actualStyle}.ttf`;

  const promise = (async (): Promise<Uint8Array | null> => {
    const { res } = await fetchWithTimeout(url, 6000);
    if (!res) return null;
    try {
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!isValidSfntBytes(bytes)) return null;
      return bytes;
    } catch {
      return null;
    }
  })();

  subsetBytesCache.set(key, promise);
  return promise;
}

/**
 * Ensure exact static TTF subset(s) for `(slug, weight, italic)` covering `text`
 * are downloaded, cached for `pdf-lib` export, and registered in `document.fonts`.
 * If `slug` is not on Fontsource (404) and `fallbackFamily` is given, transparently
 * loads the verified weight-rich category companion so missing glyphs match exact weight.
 * Returns true if at least one subset loaded. Never throws.
 */
export async function ensureWebFontLoaded(
  slug: string | null | undefined,
  weight: number,
  italic: boolean,
  sampleText = '',
  fallbackFamily?: FontFamily
): Promise<boolean> {
  if (!slug) return false;
  const normWeight = Math.min(900, Math.max(100, Math.round(weight / 100) * 100));

  let targetSlug = fallbackFamily
    ? resolveEffectiveWebSlug(slug, fallbackFamily, normWeight) ?? slug
    : slug;

  let meta = await fetchFontsourceMeta(targetSlug);
  if (!meta && fallbackFamily && notFoundSlugs.has(targetSlug)) {
    const fbSlug = getCategoryFallbackWebSlug(fallbackFamily, normWeight);
    if (fbSlug !== targetSlug) {
      targetSlug = fbSlug;
      meta = await fetchFontsourceMeta(targetSlug);
      if (meta) {
        // Notify UI immediately so CSS font stack switches from 404 slug to category companion
        notifyWebFontLoaded();
      }
    }
  }
  if (!meta) return false;

  const chosenWeight = pickClosestWeight(meta.weights, normWeight);
  const chosenStyle: 'normal' | 'italic' =
    italic && meta.styles?.includes('italic') ? 'italic' : 'normal';

  const wanted = detectNeededSubsets(sampleText);
  // Preload cyrillic automatically alongside latin if available so RU/EN edits work instantly
  if (meta.subsets.includes('cyrillic') && !wanted.includes('cyrillic')) {
    wanted.push('cyrillic');
  }
  const availableWanted = wanted.filter((s) => meta.subsets.includes(s));
  if (availableWanted.length === 0 && meta.subsets.length > 0) {
    availableWanted.push(meta.subsets[0]);
  }

  const vKey = variantCacheKey(targetSlug, normWeight, italic);
  let variantMap = loadedSubsetsByVariant.get(vKey);
  if (!variantMap) {
    variantMap = new Map();
    loadedSubsetsByVariant.set(vKey, variantMap);
  }

  const cssFamily = getWebFontCssFamily(targetSlug, normWeight, italic);
  let newlyLoaded = false;

  await Promise.all(
    availableWanted.map(async (subset) => {
      const faceKey = `${cssFamily}:${subset}`;
      if (!variantMap!.has(subset)) {
        const bytes = await fetchSubsetTtfBytes(
          targetSlug,
          chosenWeight,
          chosenStyle,
          subset,
          meta!
        );
        if (!bytes) return;

        const unicodeRange = meta!.unicodeRange?.[subset];
        variantMap!.set(subset, { subset, bytes, unicodeRange });
        newlyLoaded = true;
      }

      const entry = variantMap!.get(subset);
      if (!entry) return;

      // Register in browser FontFaceSet for live 1:1 inline editing (deduplicated Promise)
      if (typeof document !== 'undefined' && typeof FontFace !== 'undefined') {
        let regPromise = registeringFaces.get(faceKey);
        if (!regPromise) {
          regPromise = (async () => {
            try {
              const desc: FontFaceDescriptors = {
                weight: '100 900',
                style: italic ? 'italic' : 'normal',
              };
              if (entry.unicodeRange) {
                desc.unicodeRange = entry.unicodeRange;
              }
              const face = new FontFace(cssFamily, entry.bytes.slice(), desc);
              await face.load();
              document.fonts.add(face);
            } catch {
              // Browser rejected font face; bytes remain cached or skipped safely
            }
          })();
          registeringFaces.set(faceKey, regPromise);
        }
        await regPromise;
      }
    })
  );

  if (newlyLoaded) {
    notifyWebFontLoaded();
  }

  return variantMap.size > 0;
}

/**
 * Return all cached static TTF subsets for `(slug, weight, italic)` ready to embed in `pdf-lib`.
 */
export function getLoadedWebFontSubsets(
  slug: string | null | undefined,
  weight: number,
  italic: boolean,
  fallbackFamily?: FontFamily
): LoadedWebSubset[] {
  const effective = fallbackFamily
    ? resolveEffectiveWebSlug(slug, fallbackFamily, weight)
    : slug ?? null;
  if (!effective) return [];
  const vKey = variantCacheKey(effective, weight, italic);
  const map = loadedSubsetsByVariant.get(vKey);
  if (!map || map.size === 0) return [];
  // Prefer latin first, then cyrillic, then latin-ext, then others
  const order = ['latin', 'cyrillic', 'latin-ext', 'cyrillic-ext', 'greek'];
  return Array.from(map.values()).sort((a, b) => {
    const ia = order.indexOf(a.subset);
    const ib = order.indexOf(b.subset);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

export function isWebFontVariantReady(
  slug: string | null | undefined,
  weight: number,
  italic: boolean,
  fallbackFamily?: FontFamily
): boolean {
  const effective = fallbackFamily
    ? resolveEffectiveWebSlug(slug, fallbackFamily, weight)
    : slug ?? null;
  if (!effective) return false;
  const vKey = variantCacheKey(effective, weight, italic);
  const map = loadedSubsetsByVariant.get(vKey);
  return Boolean(map && map.size > 0);
}
