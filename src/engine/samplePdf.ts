import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { loadFontBytes } from './fontManager';
import type { Locale } from '../types/editor';

/**
 * Generates a realistic sample PDF (Russian or English) featuring:
 * - Arial/Liberation Sans Bold & Regular (including mixed bold+regular on same line!)
 * - Times/Liberation Serif & Italic
 * - Dark header banner + light card + table
 */
export async function generateSamplePdf(locale: Locale): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const [sansRegBytes, sansBoldBytes, timesRegBytes, timesItalicBytes] =
    await Promise.all([
      loadFontBytes('modern-regular'),
      loadFontBytes('modern-bold'),
      loadFontBytes('times-regular'),
      loadFontBytes('times-italic'),
    ]);

  const sans = await pdfDoc.embedFont(sansRegBytes, { subset: true });
  const sansBold = await pdfDoc.embedFont(sansBoldBytes, { subset: true });
  const serif = await pdfDoc.embedFont(timesRegBytes, { subset: true });
  const serifItalic = await pdfDoc.embedFont(timesItalicBytes, { subset: true });

  const page = pdfDoc.addPage([595.28, 841.89]); // A4
  const { width, height } = page.getSize();

  // Dark header banner
  page.drawRectangle({
    x: 0,
    y: height - 118,
    width,
    height: 118,
    color: rgb(0.09, 0.14, 0.24),
  });

  if (locale === 'ru') {
    page.drawText('СЧЁТ НА ОПЛАТУ № 2026-042', {
      x: 48,
      y: height - 56,
      size: 20,
      font: sansBold,
      color: rgb(1, 1, 1),
    });
    page.drawText('от 27 ноября 2026 г. · ООО «Портвейн Диджитал»', {
      x: 48,
      y: height - 84,
      size: 11,
      font: sans,
      color: rgb(0.78, 0.85, 0.96),
    });

    // Info card with inline mixed Bold + Regular on the same line
    page.drawRectangle({
      x: 48,
      y: height - 220,
      width: width - 96,
      height: 74,
      color: rgb(0.95, 0.96, 0.98),
    });
    page.drawText('Заказчик:', {
      x: 64,
      y: height - 172,
      size: 11,
      font: sansBold,
      color: rgb(0.24, 0.29, 0.38),
    });
    page.drawText('ИП Иванов Алексей Сергеевич', {
      x: 126,
      y: height - 172,
      size: 11,
      font: sans,
      color: rgb(0.08, 0.1, 0.15),
    });
    page.drawText('Контакт:', {
      x: 64,
      y: height - 196,
      size: 11,
      font: sansBold,
      color: rgb(0.24, 0.29, 0.38),
    });
    page.drawText('hello@gogaportwine.online · +7 (999) 123-45-67', {
      x: 126,
      y: height - 196,
      size: 11,
      font: sans,
      color: rgb(0.08, 0.1, 0.15),
    });

    page.drawText('Состав работ и услуг', {
      x: 48,
      y: height - 266,
      size: 14,
      font: sansBold,
      color: rgb(0.09, 0.14, 0.24),
    });

    page.drawRectangle({
      x: 48,
      y: height - 302,
      width: width - 96,
      height: 26,
      color: rgb(0.92, 0.94, 0.98),
    });
    page.drawText('Наименование', { x: 58, y: height - 293, size: 10, font: sansBold, color: rgb(0.2, 0.25, 0.35) });
    page.drawText('Кол-во', { x: 360, y: height - 293, size: 10, font: sansBold, color: rgb(0.2, 0.25, 0.35) });
    page.drawText('Сумма', { x: 455, y: height - 293, size: 10, font: sansBold, color: rgb(0.2, 0.25, 0.35) });

    const rows = [
      ['Разработка дизайна веб-интерфейса', '1 шт.', '45 000 ₽'],
      ['Верстка и адаптация под мобильные устройства', '1 шт.', '35 000 ₽'],
      ['Настройка домена и деплой на GitHub Pages', '1 шт.', '12 000 ₽'],
    ];

    rows.forEach((row, idx) => {
      const y = height - 332 - idx * 34;
      page.drawText(row[0], { x: 58, y, size: 11, font: sans, color: rgb(0.1, 0.12, 0.16) });
      page.drawText(row[1], { x: 360, y, size: 11, font: sans, color: rgb(0.25, 0.28, 0.35) });
      page.drawText(row[2], { x: 455, y, size: 11, font: sansBold, color: rgb(0.1, 0.12, 0.16) });
      page.drawLine({
        start: { x: 48, y: y - 12 },
        end: { x: width - 48, y: y - 12 },
        thickness: 0.6,
        color: rgb(0.88, 0.9, 0.94),
      });
    });

    page.drawText('Итого к оплате:', {
      x: 335,
      y: height - 462,
      size: 13,
      font: sansBold,
      color: rgb(0.09, 0.14, 0.24),
    });
    page.drawText('92 000 ₽', {
      x: 455,
      y: height - 462,
      size: 14,
      font: sansBold,
      color: rgb(0.14, 0.38, 0.92),
    });

    page.drawText('Примечание (Times New Roman / Serif):', {
      x: 48,
      y: height - 530,
      size: 11,
      font: sansBold,
      color: rgb(0.2, 0.25, 0.35),
    });
    page.drawText(
      'Кликните по любой строке этого документа — жирный шрифт, курсив и засечки сохранятся.',
      {
        x: 48,
        y: height - 552,
        size: 11.5,
        font: serif,
        color: rgb(0.18, 0.2, 0.25),
      }
    );
    page.drawText(
      'Вы также можете добавить свою подпись ниже с помощью инструмента «Подпись».',
      {
        x: 48,
        y: height - 572,
        size: 11.5,
        font: serifItalic,
        color: rgb(0.28, 0.3, 0.36),
      }
    );

    page.drawText('Исполнитель: __________________________', {
      x: 48,
      y: 110,
      size: 11,
      font: sans,
      color: rgb(0.2, 0.25, 0.35),
    });
    page.drawText('Дата: 27.11.2026', {
      x: 410,
      y: 110,
      size: 11,
      font: sans,
      color: rgb(0.2, 0.25, 0.35),
    });
  } else {
    page.drawText('INVOICE #2026-042', {
      x: 48,
      y: height - 56,
      size: 21,
      font: sansBold,
      color: rgb(1, 1, 1),
    });
    page.drawText('Issued November 27, 2026 · Portwine Digital Studio', {
      x: 48,
      y: height - 84,
      size: 11,
      font: sans,
      color: rgb(0.78, 0.85, 0.96),
    });

    page.drawRectangle({
      x: 48,
      y: height - 220,
      width: width - 96,
      height: 74,
      color: rgb(0.95, 0.96, 0.98),
    });
    page.drawText('Billed to:', {
      x: 64,
      y: height - 172,
      size: 11,
      font: sansBold,
      color: rgb(0.24, 0.29, 0.38),
    });
    page.drawText('Alex Mercer Consulting LLC', {
      x: 126,
      y: height - 172,
      size: 11,
      font: sans,
      color: rgb(0.08, 0.1, 0.15),
    });
    page.drawText('Contact:', {
      x: 64,
      y: height - 196,
      size: 11,
      font: sansBold,
      color: rgb(0.24, 0.29, 0.38),
    });
    page.drawText('hello@gogaportwine.online · +1 (555) 234-5678', {
      x: 126,
      y: height - 196,
      size: 11,
      font: sans,
      color: rgb(0.08, 0.1, 0.15),
    });

    page.drawText('Services Breakdown', {
      x: 48,
      y: height - 266,
      size: 14,
      font: sansBold,
      color: rgb(0.09, 0.14, 0.24),
    });

    page.drawRectangle({
      x: 48,
      y: height - 302,
      width: width - 96,
      height: 26,
      color: rgb(0.92, 0.94, 0.98),
    });
    page.drawText('Description', { x: 58, y: height - 293, size: 10, font: sansBold, color: rgb(0.2, 0.25, 0.35) });
    page.drawText('Qty', { x: 370, y: height - 293, size: 10, font: sansBold, color: rgb(0.2, 0.25, 0.35) });
    page.drawText('Amount', { x: 455, y: height - 293, size: 10, font: sansBold, color: rgb(0.2, 0.25, 0.35) });

    const rows = [
      ['UI/UX Product Design & Prototyping', '1', '$1,200.00'],
      ['Frontend Engineering & Responsive Polish', '1', '$1,600.00'],
      ['Deployment & Custom Domain Setup', '1', '$350.00'],
    ];

    rows.forEach((row, idx) => {
      const y = height - 332 - idx * 34;
      page.drawText(row[0], { x: 58, y, size: 11, font: sans, color: rgb(0.1, 0.12, 0.16) });
      page.drawText(row[1], { x: 375, y, size: 11, font: sans, color: rgb(0.25, 0.28, 0.35) });
      page.drawText(row[2], { x: 455, y, size: 11, font: sansBold, color: rgb(0.1, 0.12, 0.16) });
      page.drawLine({
        start: { x: 48, y: y - 12 },
        end: { x: width - 48, y: y - 12 },
        thickness: 0.6,
        color: rgb(0.88, 0.9, 0.94),
      });
    });

    page.drawText('Total Due:', {
      x: 365,
      y: height - 462,
      size: 13,
      font: sansBold,
      color: rgb(0.09, 0.14, 0.24),
    });
    page.drawText('$3,150.00', {
      x: 455,
      y: height - 462,
      size: 14,
      font: sansBold,
      color: rgb(0.14, 0.38, 0.92),
    });

    page.drawText('Notes (Times New Roman / Serif):', {
      x: 48,
      y: height - 530,
      size: 11,
      font: sansBold,
      color: rgb(0.2, 0.25, 0.35),
    });
    page.drawText(
      'Click any line in this PDF — bold, italic, serif and colors are preserved automatically.',
      {
        x: 48,
        y: height - 552,
        size: 11.5,
        font: serif,
        color: rgb(0.18, 0.2, 0.25),
      }
    );
    page.drawText(
      'You can also place a drawn signature below using the Signature tool.',
      {
        x: 48,
        y: height - 572,
        size: 11.5,
        font: serifItalic,
        color: rgb(0.28, 0.3, 0.36),
      }
    );

    page.drawText('Authorized Signature: __________________________', {
      x: 48,
      y: 110,
      size: 11,
      font: sans,
      color: rgb(0.2, 0.25, 0.35),
    });
    page.drawText('Date: 2026-11-27', {
      x: 410,
      y: 110,
      size: 11,
      font: sans,
      color: rgb(0.2, 0.25, 0.35),
    });
  }

  return pdfDoc.save();
}
