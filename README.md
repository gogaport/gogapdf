# gogaPDF

Бесплатный и приватный браузерный редактор PDF (`pdf.gogaportwine.online`).  
Вся обработка выполняется локально в браузере (JavaScript + WebAssembly) — файлы никуда не отправляются.

## Возможности

- **Редактирование существующего текста в цифровых PDF** — клик по строке, автоопределение семейства шрифта (Sans / Serif / Mono), жирности, курсива, размера, цвета текста и фона. Полная поддержка кириллицы.
- **OCR для сканов и фото** — ленивый запуск Tesseract.js (`rus + eng`) прямо в браузере + сглаженная фоновая «заплатка» (inpainting) по граничным пикселям вокруг текста.
- **Инструменты поверх PDF** — добавление нового текста, замазывание (Whiteout) с автоподбором цвета фона, вставка картинок (PNG/JPG/WebP) и рисование/загрузка подписей.
- **Интерфейс** — минимализм (RU / EN, светлая и тёмная темы), Undo / Redo, масштабирование, экспорт чистого PDF без водяных знаков.

## Локальный запуск

```bash
npm install
npm run dev
```

Сборка статики в `dist/`:

```bash
npm run build
```

## Деплой на GitHub Pages (`pdf.gogaportwine.online`)

1. Создай новый публичный репозиторий на GitHub (например, `gogapdf`) и запушь проект в ветку `main`.
2. В настройках репозитория открой **Settings → Pages → Build and deployment** и выбери **Source: GitHub Actions**.
3. Workflow `.github/workflows/deploy.yml` автоматически соберёт и опубликует сайт.
4. У регистратора домена `gogaportwine.online` добавь DNS-запись:
   - **Тип:** `CNAME`
   - **Имя / Host:** `pdf`
   - **Значение / Target:** `<твой-github-username>.github.io`
5. В **Settings → Pages → Custom domain** укажи `pdf.gogaportwine.online` (файл `public/CNAME` уже настроен) и включи **Enforce HTTPS**.
