# gogaPDF

Free, private, browser-based PDF editor — edit text in digital PDFs and scanned documents directly in your browser without uploading files to any server.

**Live app:** https://pdf.gogaportwine.online

<details>
<summary><strong>Описание на русском</strong></summary>

**gogaPDF** — бесплатный браузерный редактор PDF без регистрации, лимитов и водяных знаков. Вся обработка выполняется локально в браузере (JavaScript + WebAssembly), файлы никуда не отправляются.

- **Редактирование текста в цифровых PDF:** клик по любой строке открывает inline-редактирование с автоподбором шрифта (Arial, Times New Roman, Noto Sans, Georgia, Courier с полной кириллицей), жирности, курсива, размера, цвета и фона. Смешанные стили в одной строке разделяются автоматически.
- **OCR для сканов и фото:** ленивый запуск Tesseract.js (`rus + eng`), автоопределение жирных заголовков и сглаженное восстановление фона бумаги (inpainting) вместо белых заплаток.
- **Инструменты поверх PDF:** новый текст, замазка (Whiteout) с автопипеткой фона, вставка изображений (PNG/JPG/WebP) и рисование/загрузка подписей.
- **Удобство:** светлая и тёмная темы, переключатель `RU / EN`, `Undo / Redo`, зум (`Ctrl + колесо`), миниатюры страниц, экспорт чистого PDF.

</details>

---

## Features

- **Inline PDF text editing** — click any text run to edit words or numbers directly on the page while leaving untouched parts of the document lossless.
- **Accurate style & weight preservation** — 4-layer font detection (embedded OpenType `head`/`OS/2`/`post`/`hmtx`/`name` binary inspection, PDF.js font metadata, `Fill+Stroke` / double-strike fake-bold detection, and visual stroke-width measurement) with 5 bundled Cyrillic + Latin TTF families (`Liberation Sans/Serif/Mono` + `Noto Sans/Serif`) and automatic glyph fallback for currency symbols (`₽`, `₸`).
- **Client-side OCR for scans & photos** — drop a scanned PDF or an image (`PNG`, `JPG`, `WebP`) to recognize Russian and English text via lazy-loaded `Tesseract.js` (WASM) with edge-interpolated background inpainting so edits blend naturally into off-white or textured paper.
- **Annotations & overlays** — add new text boxes, auto-color-matched whiteout/redaction rectangles, images/stamps, and smooth drawn or uploaded signatures (saved locally in `localStorage`).
- **100% local & private** — static SPA with zero backend; files never leave the user's device.
- **Minimal UI** — light and dark themes, `RU / EN` language switch, undo/redo history, multi-page thumbnail sidebar, zoom controls, and built-in sample PDFs for instant testing.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `V` | Select / Edit text |
| `T` | Add new text |
| `W` | Whiteout / Redact |
| `S` | Open signature dialog |
| `Delete` / `Backspace` | Delete selected block or overlay |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo |
| `Ctrl+S` | Download edited PDF |
| `Ctrl +` / `Ctrl -` / `Ctrl 0` | Zoom in / Zoom out / Fit width |
| `Ctrl + Wheel` | Smooth zoom |
| `Esc` | Exit editing / reset tool |

## Tech Stack

- **UI:** React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, Lucide Icons
- **PDF Rendering & Parsing:** `pdfjs-dist` (bundled local worker)
- **PDF Editing & Export:** `pdf-lib` + `@pdf-lib/fontkit` (subsetted TTF embedding)
- **OCR:** `tesseract.js` v6 (lazy-loaded WASM, `rus + eng`)

## Local Development

Requires Node.js 20+.

```bash
git clone https://github.com/gogaport/gogapdf.git
cd gogapdf
npm install
npm run dev
```

Build static production bundle into `dist/`:

```bash
npm run build
npm run preview
```

## Deployment

The repository ships with a GitHub Actions workflow (`.github/workflows/deploy.yml`) that builds `dist/` and deploys it to GitHub Pages on every push to `main`.

To deploy your own fork:
1. Update or remove `public/CNAME`.
2. In repository **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Push to `main`.

## Privacy

All PDF parsing, OCR, font subsetting, and export run strictly inside your browser. No files, text, or signatures are transmitted to any server.
