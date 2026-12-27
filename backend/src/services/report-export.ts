import fs from 'fs';
import { execFile } from 'node:child_process';
import writeXlsxFile, { type Row, type Sheet, type FileContent } from 'write-excel-file/node';
import Handlebars from 'handlebars';
import { logger } from '../utils/logger.js';
import { ServiceUnavailableError } from '../utils/errors.js';
import { DEFAULT_LANGUAGE, sayIn, textDirection, type Language } from '../i18n/index.js';

// ============================================
// REPORT EXPORT SERVICE
// ============================================
// Generates PDF and Excel exports of reports

export type ExportFormat = 'json' | 'csv' | 'xlsx' | 'pdf';

interface ReportData {
  title: string;
  subtitle?: string;
  generatedAt: Date;
  dateRange?: { start: Date; end: Date };
  data: Record<string, unknown> | Record<string, unknown>[];
  summary?: Record<string, unknown>;
}

class ReportExportService {
  // ============================================
  // JSON EXPORT
  // ============================================

  exportToJson(report: ReportData): string {
    return JSON.stringify({
      metadata: {
        title: report.title,
        subtitle: report.subtitle,
        generatedAt: report.generatedAt.toISOString(),
        dateRange: report.dateRange
          ? {
              start: report.dateRange.start.toISOString(),
              end: report.dateRange.end.toISOString(),
            }
          : undefined,
      },
      data: report.data,
      summary: report.summary,
    }, null, 2);
  }

  // ============================================
  // CSV EXPORT
  // ============================================

  exportToCsv(report: ReportData): string {
    const data = Array.isArray(report.data) ? report.data : [report.data];

    if (data.length === 0) {
      return '';
    }

    // Get all unique keys across all objects
    const allKeys = new Set<string>();
    for (const row of data) {
      Object.keys(row).forEach(key => allKeys.add(key));
    }
    const headers = Array.from(allKeys);

    // Build CSV
    const lines: string[] = [];

    // Header line
    lines.push(headers.map(h => this.escapeCsvValue(h)).join(','));

    // Data lines
    for (const row of data) {
      const values = headers.map(h => {
        const val = row[h];
        return this.escapeCsvValue(val);
      });
      lines.push(values.join(','));
    }

    return lines.join('\n');
  }

  private escapeCsvValue(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }

    const str = typeof value === 'object' ? JSON.stringify(value) : String(value);

    // Escape quotes and wrap in quotes if contains comma, newline, or quote
    if (str.includes(',') || str.includes('\n') || str.includes('"')) {
      return `"${str.replace(/"/g, '""')}"`;
    }

    return str;
  }

  // ============================================
  // EXCEL EXPORT
  // ============================================

  async exportToExcel(report: ReportData, language: Language = DEFAULT_LANGUAGE): Promise<Buffer> {
    const say = sayIn(language);
    const cell = (v: unknown): string | number | boolean => {
      if (v == null) return '';
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
      return JSON.stringify(v);
    };
    const records = Array.isArray(report.data) ? report.data : [report.data];
    const headers = [...new Set(records.flatMap(row => Object.keys(row)))];
    const rows: Row[] = [[{ value: report.title, fontWeight: 'bold', fontSize: 16, columnSpan: 6 }]];
    if (report.subtitle) rows.push([{ value: report.subtitle, fontStyle: 'italic', fontSize: 12, columnSpan: 6 }]);
    rows.push([{ value: say`Generated: ${report.generatedAt.toISOString()}`, fontSize: 10, textColor: '#666666' }], []);
    // A column named after a field ("status") keeps that name unless there is a translation for it.
    const heading = (header: string) => {
      const label = say(this.formatKey(header));
      return label === this.formatKey(header) ? say(header) : label;
    };
    const widths = headers.map(header => Math.min(header.length, 50) + 2);
    if (headers.length) rows.push(headers.map(header => ({ value: heading(header), fontWeight: 'bold', textColor: '#FFFFFF', backgroundColor: '#164E56' })));
    for (const record of records) {
      const values = headers.map((header, i) => {
        const value = cell(record[header]);
        widths[i] = Math.max(widths[i], Math.min(50, String(value).length) + 2);
        return value;
      });
      rows.push(values);
    }
    const sheets: Sheet<FileContent>[] = [{ sheet: say('Report Data'), data: rows, columns: widths.map(width => ({ width })) }];
    if (report.summary) {
      const summary: Row[] = [[{ value: say('Report Summary'), fontWeight: 'bold', fontSize: 14 }], []];
      for (const [key, value] of Object.entries(report.summary)) {
        summary.push([{ value: say(this.formatKey(key)), fontWeight: 'bold' }, cell(value)]);
      }
      sheets.push({ sheet: say('Summary'), data: summary, columns: [{ width: 25 }, { width: 30 }] });
    }
    return writeXlsxFile(sheets).toBuffer();
  }

  private formatKey(key: string): string {
    // Convert snake_case or camelCase to Title Case
    return key
      .replace(/_/g, ' ')
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, str => str.toUpperCase())
      .trim();
  }

  // ============================================
  // PDF EXPORT
  // ============================================

  async exportToPdf(report: ReportData, language: Language = DEFAULT_LANGUAGE): Promise<Buffer> {
    if (process.env.REPORT_PDF_RENDERER === 'weasyprint') {
      const html = this.generatePdfHtml(report, language);
      try {
        const bytes = await new Promise<Buffer>((resolve, reject) => {
          const renderer = execFile('/usr/bin/weasyprint',
            ['--quiet', '--encoding', 'utf-8', '--allowed-protocols', 'data', '--', '-', '-'],
            { encoding: 'buffer', timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 },
            (error, stdout) => error ? reject(error) : resolve(stdout),
          );
          renderer.stdin?.on('error', reject);
          renderer.stdin?.end(html);
        });
        return this.completePdf(bytes);
      } catch (error) {
        logger.warn({ error }, 'Report PDF rendering failed');
        throw new ServiceUnavailableError('The report could not be rendered as a PDF. Try the export again.');
      }
    }
    const executablePath = this.findChrome();
    if (!executablePath) {
      throw new ServiceUnavailableError('The PDF renderer is unavailable. Configure a Chromium executable on the report server.');
    }

    try {
      const { default: puppeteer } = await import('puppeteer-core');
      const browser = await puppeteer.launch({ executablePath, headless: true });
      try {
        const page = await browser.newPage();
        await page.setJavaScriptEnabled(false);
        await page.setContent(this.generatePdfHtml(report, language), { waitUntil: 'load' });
        const bytes = Buffer.from(await page.pdf({
          format: 'A4', printBackground: true,
          margin: { top: '16mm', bottom: '17mm', left: '15mm', right: '15mm' },
          displayHeaderFooter: true,
          headerTemplate: '<span></span>',
          footerTemplate: '<div style="width:100%;padding:0 15mm;text-align:right;font:9px sans-serif;color:#45616b">FireLater &nbsp;·&nbsp; <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
        }));
        return this.completePdf(bytes);
      } finally {
        await browser.close();
      }
    } catch (error) {
      logger.warn({ error }, 'Report PDF rendering failed');
      throw new ServiceUnavailableError('The report could not be rendered as a PDF. Try the export again.');
    }
  }

  private completePdf(bytes: Buffer): Buffer {
    if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) || !bytes.subarray(-64).toString('ascii').trimEnd().endsWith('%%EOF')) {
      throw new Error('Renderer returned an incomplete PDF.');
    }
    logger.info({ bytes: bytes.length }, 'PDF generated successfully');
    return bytes;
  }

  private findChrome(): string | undefined {
    const paths = [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      // macOS
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      // Linux
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      // Windows
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ];

    for (const path of paths) {
      try {
        if (path && fs.existsSync(path)) {
          return path;
        }
      } catch {
        continue;
      }
    }

    return undefined;
  }

  private generatePdfHtml(report: ReportData, language: Language): string {
    const say = sayIn(language);
    const data = Array.isArray(report.data) ? report.data : [report.data];

    const escape = (value: unknown) => {
      if (value == null) return '';
      const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
      return Handlebars.Utils.escapeExpression(text);
    };
    let tableHtml = '';
    if (data.length > 0) {
      const allKeys = new Set<string>();
      for (const row of data) {
        Object.keys(row).forEach(key => allKeys.add(key));
      }
      const headers = Array.from(allKeys);

      // Wide datasets stay readable in a field list. Every column remains present.
      tableHtml = headers.length > 7
        ? data.map((row, i) => `<section class="record"><h2>${escape(say`Record ${i + 1}`)}</h2><dl>${headers.map(h =>
          `<div><dt>${escape(say(this.formatKey(h)))}</dt><dd>${escape(row[h])}</dd></div>`).join('')}</dl></section>`).join('')
        : `
<table>
  <thead>
    <tr>
      ${headers.map(h => `<th>${escape(say(this.formatKey(h)))}</th>`).join('')}
    </tr>
  </thead>
  <tbody>
    ${data.map(row => `
    <tr>
      ${headers.map(h => {
        const val = row[h];
        return `<td>${escape(val)}</td>`;
      }).join('')}
    </tr>
    `).join('')}
  </tbody>
</table>`;
    }

    let summaryHtml = '';
    if (report.summary) {
      summaryHtml = `
<div class="summary">
  <h2>${escape(say('Summary'))}</h2>
  <dl>
    ${Object.entries(report.summary).map(([key, value]) => `
    <div class="summary-item">
      <dt>${escape(say(this.formatKey(key)))}</dt>
      <dd>${escape(value)}</dd>
    </div>
    `).join('')}
  </dl>
</div>`;
    }

    return `
<!DOCTYPE html>
<html lang="${language}" dir="${textDirection(language)}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>${escape(report.title)}</title>
  <style>
    ${process.env.REPORT_PDF_RENDERER === 'weasyprint' ? `@page { size: A4; margin: 16mm 15mm 17mm; @bottom-right { content: "FireLater · " counter(page) " / " counter(pages); font: 9px sans-serif; color: #45616b; } }` : ''}
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      line-height: 1.6;
      color: #1f2937;
      max-width: 1000px;
      margin: 0 auto;
      padding: 0;
      overflow-wrap: anywhere;
    }
    .header {
      border-bottom: 2px solid #096863;
      padding-bottom: 20px;
      margin-bottom: 30px;
    }
    h1 {
      font-size: 24px;
      color: #1f2937;
      margin: 0 0 8px 0;
    }
    .subtitle {
      font-size: 14px;
      color: #6b7280;
      margin: 0;
    }
    .meta {
      font-size: 12px;
      color: #46616b;
      margin-top: 10px;
    }
    table {
      width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      margin: 20px 0;
      font-size: 13px;
    }
    th, td {
      border: 1px solid #e5e7eb;
      padding: 10px 12px;
      text-align: start;
    }
    th {
      background: #163947;
      color: white;
      font-weight: 600;
    }
    tr:nth-child(even) {
      background: #f9fafb;
    }
    .summary {
      background: #f3f4f6;
      padding: 20px;
      border-radius: 8px;
      margin-top: 30px;
    }
    .summary h2 {
      margin: 0 0 15px 0;
      font-size: 18px;
    }
    .summary dl {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 15px;
      margin: 0;
    }
    .summary-item {
      background: white;
      padding: 12px;
      border-radius: 6px;
    }
    .summary-item dt {
      font-size: 12px;
      color: #6b7280;
      margin-bottom: 4px;
    }
    .summary-item dd {
      font-size: 18px;
      font-weight: 600;
      color: #1f2937;
      margin: 0;
    }
    .record h2 { break-after: avoid; font-size: 15px; color: #096863; }
    .record dl { margin: 0; }
    .record dl > div { display: grid; grid-template-columns: 30% 1fr; gap: 10px; border-top: 1px solid #dbe4e5; padding: 5px 0; break-inside: avoid; }
    .record dt { font-weight: 600; }
    .record dd { margin: 0; white-space: pre-wrap; }
    td { white-space: pre-wrap; }
    .footer {
      margin-top: 40px;
      padding-top: 20px;
      border-top: 1px solid #e5e7eb;
      font-size: 11px;
      color: #46616b;
      text-align: center;
    }
    @media print {
      body { padding: 0; }
      .header { page-break-after: avoid; }
      table { page-break-inside: auto; }
      tr { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>${escape(report.title)}</h1>
    ${report.subtitle ? `<p class="subtitle">${escape(report.subtitle)}</p>` : ''}
    <p class="meta">
      ${escape(say`Generated: ${report.generatedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`)}
      ${report.dateRange ? ` | ${escape(say`Date Range: ${report.dateRange.start.toISOString().slice(0, 10)} - ${report.dateRange.end.toISOString().slice(0, 10)}`)}` : ''}
    </p>
  </div>

  ${tableHtml || `<p>${escape(say('No records in this report.'))}</p>`}
  ${summaryHtml}


</body>
</html>`;
  }

  // ============================================
  // UNIFIED EXPORT METHOD
  // ============================================

  async export(
    report: ReportData,
    format: ExportFormat,
    /** Language of the headings in spreadsheets and PDFs. JSON and CSV are data and stay as they are. */
    language: Language = DEFAULT_LANGUAGE
  ): Promise<{ content: Buffer | string; mimeType: string; extension: string }> {
    switch (format) {
      case 'json':
        return {
          content: this.exportToJson(report),
          mimeType: 'application/json',
          extension: '.json',
        };

      case 'csv':
        return {
          content: this.exportToCsv(report),
          mimeType: 'text/csv',
          extension: '.csv',
        };

      case 'xlsx':
        return {
          content: await this.exportToExcel(report, language),
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          extension: '.xlsx',
        };

      case 'pdf':
        return {
          content: await this.exportToPdf(report, language),
          mimeType: 'application/pdf',
          extension: '.pdf',
        };

      default:
        throw new Error(`Unsupported export format: ${format}`);
    }
  }
}

export const reportExportService = new ReportExportService();
