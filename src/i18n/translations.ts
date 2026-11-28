import type { Locale } from '../types/editor';

export const translations = {
  ru: {
    appName: 'gogaPDF',
    tagline: 'Редактируй PDF прямо в браузере — бесплатно и приватно',
    subtitle:
      'Кликни по любому тексту в PDF, чтобы исправить слова и цифры, распознай скан через OCR, добавь подпись или картинку. Файлы никогда не покидают твой компьютер.',
    dropTitle: 'Перетащи PDF или изображение сюда',
    dropSubtitle: 'или нажми, чтобы выбрать файл (PDF, PNG, JPG, WebP)',
    dropOverlayTitle: 'Отпусти файл, чтобы открыть в gogaPDF',
    chooseFile: 'Выбрать файл',
    trySample: 'Попробовать на примере',
    privacyBadge: '100% локально в браузере · Без сервера · Без водяных знаков',
    featEditTitle: 'Правка текста как в Adobe',
    featEditDesc: 'Нажми на любую строку в документе — шрифт, жирность, курсив и цвет подберутся автоматически.',
    featOcrTitle: 'OCR для сканов и фото',
    featOcrDesc: 'Распознаёт русский и английский, определяет жирные заголовки и аккуратно подбирает фон бумаги.',
    featToolsTitle: 'Подписи, картинки, замазка',
    featToolsDesc: 'Рисуй подпись, вставляй печати и скрывай лишнее с автоподбором цвета.',

    // Top bar & Tools
    openAnother: 'Открыть другой файл',
    toolSelect: 'Выбрать / Редактировать текст',
    toolText: 'Добавить текст',
    toolWhiteout: 'Замазать (Whiteout)',
    toolImage: 'Вставить картинку',
    toolSignature: 'Подпись',
    toolOcr: 'Распознать скан (OCR)',
    ocrRunning: 'Распознавание...',
    highlightText: 'Показать текстовые блоки',
    toggleSidebar: 'Панель страниц',
    undo: 'Отменить',
    redo: 'Повторить',
    zoomIn: 'Увеличить (Ctrl +)',
    zoomOut: 'Уменьшить (Ctrl -)',
    zoomFit: 'По ширине окна',
    downloadPdf: 'Скачать PDF',
    exporting: 'Сохранение...',
    themeLight: 'Светлая тема',
    themeDark: 'Тёмная тема',

    // Floating toolbar
    fontGroupDocument: 'Шрифты документа',
    fontGroupStandard: 'Стандартные шрифты',
    fontArial: 'Arial (Sans)',
    fontTimes: 'Times (Serif)',
    fontModern: 'Modern (Noto)',
    fontGeorgia: 'Georgia (Serif)',
    fontMono: 'Courier (Mono)',
    fontSize: 'Размер шрифта',
    bold: 'Жирный',
    italic: 'Курсив',
    textColor: 'Цвет текста',
    bgMode: 'Фон под текстом',
    bgAuto: 'Авто (сплошной)',
    bgInpaint: 'Умный фон (скан)',
    bgCustom: 'Свой цвет',
    bgTransparent: 'Прозрачный',
    resetBlock: 'Вернуть исходный текст',
    deleteBlock: 'Удалить',
    dragToMove: 'Перетащить',
    whiteoutColor: 'Цвет заливки',
    whiteoutAuto: 'Автоподбор фона',
    fillBackground: 'Фон блока',
    noBg: 'Без фона',

    // Scan banner & OCR
    scanBannerText: 'Похоже, эта страница — скан или изображение без текстового слоя.',
    scanBannerBtn: 'Распознать текст (RU + EN)',
    ocrProgressInit: 'Загрузка OCR-движка...',
    ocrProgressLang: 'Загрузка словарей RU + EN...',
    ocrProgressRun: 'Распознавание текста на странице...',
    ocrDoneToast: (count: number) => {
      const mod10 = count % 10;
      const mod100 = count % 100;
      if (mod10 === 1 && mod100 !== 11) {
        return `OCR завершён: найдена ${count} текстовая строка`;
      }
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
        return `OCR завершён: найдены ${count} текстовые строки`;
      }
      return `OCR завершён: найдено ${count} текстовых строк`;
    },
    ocrEmptyToast: 'На странице не удалось распознать текст',
    ocrErrorToast: 'Ошибка OCR. Проверь подключение к интернету для загрузки словаря.',

    // Signature modal
    sigTitle: 'Добавить подпись',
    sigDrawTab: 'Нарисовать',
    sigUploadTab: 'Загрузить картинку',
    sigClear: 'Очистить',
    sigCancel: 'Отмена',
    sigInsert: 'Вставить подпись',
    sigColor: 'Цвет чернил',
    sigThickness: 'Толщина',
    sigSaved: 'Сохранённые подписи',
    sigHint: 'Нарисуй подпись мышью, тачпадом или пальцем',
    sigUploadHint: 'Выбери PNG с прозрачным фоном или JPG',

    // Misc
    page: 'Стр.',
    of: 'из',
    newTextPlaceholder: 'Введите текст',
    clickToPlaceText: 'Кликните на страницу, чтобы добавить текст',
    dragToWhiteout: 'Выделите область на странице, чтобы замазать её',
    exportSuccess: 'PDF успешно сохранён',
    exportError: 'Не удалось сохранить PDF',
    loadError: 'Не удалось открыть файл. Убедись, что это корректный PDF или изображение.',
    confirmClose: 'Есть несохранённые изменения. Закрыть текущий документ?',
    editsCount: (n: number) => (n === 0 ? 'Без изменений' : `Правок: ${n}`),
  },
  en: {
    appName: 'gogaPDF',
    tagline: 'Edit PDFs right in your browser — free & private',
    subtitle:
      'Click any text in a PDF to edit words and numbers, run OCR on scans, add signatures or images. Files never leave your device.',
    dropTitle: 'Drop a PDF or image here',
    dropSubtitle: 'or click to choose a file (PDF, PNG, JPG, WebP)',
    dropOverlayTitle: 'Drop file to open in gogaPDF',
    chooseFile: 'Choose file',
    trySample: 'Try sample PDF',
    privacyBadge: '100% local in browser · No uploads · No watermarks',
    featEditTitle: 'Adobe-like text editing',
    featEditDesc: 'Click any line to edit inline — font, bold, italic and colors match automatically.',
    featOcrTitle: 'OCR for scans & photos',
    featOcrDesc: 'Recognizes Russian & English, detects bold headers and blends paper background smoothly.',
    featToolsTitle: 'Signatures, images, whiteout',
    featToolsDesc: 'Draw smooth signatures, place stamps/logos and redact with auto background match.',

    // Top bar & Tools
    openAnother: 'Open another file',
    toolSelect: 'Select / Edit text',
    toolText: 'Add text',
    toolWhiteout: 'Whiteout / Redact',
    toolImage: 'Insert image',
    toolSignature: 'Signature',
    toolOcr: 'Recognize scan (OCR)',
    ocrRunning: 'Recognizing...',
    highlightText: 'Highlight editable text',
    toggleSidebar: 'Pages sidebar',
    undo: 'Undo',
    redo: 'Redo',
    zoomIn: 'Zoom in (Ctrl +)',
    zoomOut: 'Zoom out (Ctrl -)',
    zoomFit: 'Fit width',
    downloadPdf: 'Download PDF',
    exporting: 'Saving...',
    themeLight: 'Light theme',
    themeDark: 'Dark theme',

    // Floating toolbar
    fontGroupDocument: 'Document fonts',
    fontGroupStandard: 'Standard fonts',
    fontArial: 'Arial (Sans)',
    fontTimes: 'Times (Serif)',
    fontModern: 'Modern (Noto)',
    fontGeorgia: 'Georgia (Serif)',
    fontMono: 'Courier (Mono)',
    fontSize: 'Font size',
    bold: 'Bold',
    italic: 'Italic',
    textColor: 'Text color',
    bgMode: 'Text background',
    bgAuto: 'Auto solid',
    bgInpaint: 'Smart scan patch',
    bgCustom: 'Custom color',
    bgTransparent: 'Transparent',
    resetBlock: 'Revert to original',
    deleteBlock: 'Delete',
    dragToMove: 'Drag to move',
    whiteoutColor: 'Fill color',
    whiteoutAuto: 'Auto-match background',
    fillBackground: 'Box fill',
    noBg: 'No fill',

    // Scan banner & OCR
    scanBannerText: 'This page looks like a scan or image without selectable text.',
    scanBannerBtn: 'Recognize text (RU + EN)',
    ocrProgressInit: 'Loading OCR engine...',
    ocrProgressLang: 'Downloading RU + EN language data...',
    ocrProgressRun: 'Recognizing text on page...',
    ocrDoneToast: (count: number) =>
      `OCR complete: detected ${count} text line${count === 1 ? '' : 's'}`,
    ocrEmptyToast: 'No text detected on this page',
    ocrErrorToast: 'OCR failed. Check your internet connection to download language models.',

    // Signature modal
    sigTitle: 'Add Signature',
    sigDrawTab: 'Draw',
    sigUploadTab: 'Upload image',
    sigClear: 'Clear',
    sigCancel: 'Cancel',
    sigInsert: 'Insert signature',
    sigColor: 'Ink color',
    sigThickness: 'Stroke',
    sigSaved: 'Saved signatures',
    sigHint: 'Draw your signature using mouse, trackpad or touch',
    sigUploadHint: 'Choose a transparent PNG or JPG image',

    // Misc
    page: 'Page',
    of: 'of',
    newTextPlaceholder: 'Type text',
    clickToPlaceText: 'Click anywhere on the page to add text',
    dragToWhiteout: 'Drag over an area on the page to cover it',
    exportSuccess: 'PDF downloaded',
    exportError: 'Failed to export PDF',
    loadError: 'Could not open file. Make sure it is a valid PDF or image.',
    confirmClose: 'You have unsaved edits. Close the current document?',
    editsCount: (n: number) => (n === 0 ? 'No edits' : `${n} edit${n === 1 ? '' : 's'}`),
  },
} as const;

export function getT(locale: Locale) {
  return translations[locale];
}
