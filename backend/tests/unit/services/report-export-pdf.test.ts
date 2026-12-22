import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================
// PDF EXPORT WITH PUPPETEER - SUCCESS PATHS
// ============================================
// This test file covers the successful puppeteer PDF generation paths
// that require different mocks than the main test file

// Mock fs to return true for Chrome path detection
const mockExistsSync = vi.fn();
vi.mock('fs', () => ({
  default: {
    existsSync: (...args: unknown[]) => mockExistsSync(...args),
  },
}));

// Mock logger
vi.mock('../../../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// Mock puppeteer-core with successful behavior
const mockPdfBuffer = Buffer.from('%PDF-1.7\nrenderer fixture\n%%EOF\n');
const mockClose = vi.fn();
const mockPdf = vi.fn().mockResolvedValue(mockPdfBuffer);
const mockSetContent = vi.fn().mockResolvedValue(undefined);
const mockNewPage = vi.fn().mockResolvedValue({
  setJavaScriptEnabled: vi.fn().mockResolvedValue(undefined),
  setContent: mockSetContent,
  pdf: mockPdf,
});
const mockLaunch = vi.fn().mockResolvedValue({
  newPage: mockNewPage,
  close: mockClose,
});

vi.mock('puppeteer-core', () => ({
  default: {
    launch: (...args: unknown[]) => mockLaunch(...args),
  },
}));

import { reportExportService } from '../../../src/services/report-export.js';
import { logger } from '../../../src/utils/logger.js';

describe('ReportExportService - PDF with Puppeteer', () => {
  const sampleReport = {
    title: 'Test Report',
    subtitle: 'Monthly Summary',
    generatedAt: new Date('2025-01-07T12:00:00Z'),
    dateRange: {
      start: new Date('2025-01-01'),
      end: new Date('2025-01-31'),
    },
    data: [
      { id: '1', name: 'Item 1', value: 100 },
      { id: '2', name: 'Item 2', value: 200 },
    ],
    summary: {
      totalItems: 2,
      totalValue: 300,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Default: no Chrome found
    mockExistsSync.mockReturnValue(false);
  });

  // ============================================
  // SUCCESSFUL PUPPETEER PDF GENERATION
  // ============================================

  describe('exportToPdf with puppeteer', () => {
    it('should generate PDF using puppeteer when Chrome is found (macOS)', async () => {
      // Mock Chrome found at macOS path
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      // Should return the puppeteer-generated PDF
      expect(result).toEqual(mockPdfBuffer);

      // Verify puppeteer was called correctly
      expect(mockLaunch).toHaveBeenCalledWith({
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        headless: true,
      });
      expect(mockNewPage).toHaveBeenCalled();
      expect(mockSetContent).toHaveBeenCalledWith(
        expect.stringContaining('<!DOCTYPE html>'),
        { waitUntil: 'load' }
      );
      expect(mockPdf).toHaveBeenCalledWith(expect.objectContaining({ format: 'A4', printBackground: true, displayHeaderFooter: true }));
      expect(mockClose).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        { bytes: mockPdfBuffer.length },
        'PDF generated successfully'
      );
    });

    it('should generate PDF using Chromium on macOS', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/Applications/Chromium.app/Contents/MacOS/Chromium';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: '/Applications/Chromium.app/Contents/MacOS/Chromium',
        })
      );
    });

    it('should generate PDF using Chrome on Linux', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/usr/bin/google-chrome';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: '/usr/bin/google-chrome',
        })
      );
    });

    it('should generate PDF using chromium-browser on Linux', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/usr/bin/chromium-browser';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: '/usr/bin/chromium-browser',
        })
      );
    });

    it('should generate PDF using chromium on Linux', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/usr/bin/chromium';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: '/usr/bin/chromium',
        })
      );
    });

    it('should generate PDF using Chrome on Windows (Program Files)', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        })
      );
    });

    it('should generate PDF using Chrome on Windows (Program Files x86)', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        })
      );
    });

    it('should use first available Chrome path', async () => {
      // Return true for multiple paths - should use first one found
      mockExistsSync.mockImplementation((path: string) => {
        return (
          path === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' ||
          path === '/usr/bin/google-chrome'
        );
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      // Should use the first matching path (macOS)
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        })
      );
    });

    it('should pass report content to page.setContent', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      });

      await reportExportService.exportToPdf(sampleReport);

      const htmlArg = mockSetContent.mock.calls[0][0];
      expect(htmlArg).toContain('Test Report');
      expect(htmlArg).toContain('Monthly Summary');
      expect(htmlArg).toContain('Item 1');
      expect(htmlArg).toContain('Item 2');
    });

    it('should handle report without subtitle in PDF', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      });

      const reportWithoutSubtitle = { ...sampleReport, subtitle: undefined };
      await reportExportService.exportToPdf(reportWithoutSubtitle);

      const htmlArg = mockSetContent.mock.calls[0][0];
      expect(htmlArg).toContain('Test Report');
      expect(htmlArg).not.toContain('class="subtitle"');
    });

    it('should handle report without date range in PDF', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      });

      const reportWithoutDateRange = { ...sampleReport, dateRange: undefined };
      await reportExportService.exportToPdf(reportWithoutDateRange);

      const htmlArg = mockSetContent.mock.calls[0][0];
      expect(htmlArg).not.toContain('Date Range');
    });
  });

  // ============================================
  // PUPPETEER ERROR HANDLING
  // ============================================

  describe('exportToPdf error handling', () => {
    it.each(['<!DOCTYPE html><p>not a PDF</p>', '%PDF-1.7\ntruncated content'])('rejects incomplete or mislabeled renderer output', async invalid => {
      mockExistsSync.mockReturnValue(true);
      mockPdf.mockResolvedValueOnce(Buffer.from(invalid));
      await expect(reportExportService.export(sampleReport, 'pdf')).rejects.toMatchObject({ statusCode: 503 });
      expect(mockClose).toHaveBeenCalledOnce();
    });

    it('escapes user-provided titles, columns, values and summary text before printing', async () => {
      mockExistsSync.mockReturnValue(true);
      const input = '<img src=x> & A';
      await reportExportService.exportToPdf({ ...sampleReport, title: input, data: [{ [input]: input }], summary: { total: input } });
      const html = mockSetContent.mock.lastCall![0] as string;
      expect(html).not.toContain('<img');
      expect(html).toContain('&lt;img src&#x3D;x&gt; &amp; A');
      expect(html).toContain("default-src 'none'");
    });
    it('returns a service error when the browser cannot launch', async () => {
      mockExistsSync.mockReturnValue(true);
      mockLaunch.mockRejectedValueOnce(new Error('Browser failed to launch'));
      await expect(reportExportService.exportToPdf(sampleReport)).rejects.toMatchObject({ statusCode: 503 });
      expect(logger.warn).toHaveBeenCalled();
    });

    it.each([mockSetContent, mockPdf])('closes the browser and returns a service error when the page fails', async stage => {
      mockExistsSync.mockReturnValue(true);
      stage.mockRejectedValueOnce(new Error('Renderer failed'));
      await expect(reportExportService.exportToPdf(sampleReport)).rejects.toMatchObject({ statusCode: 503 });
      expect(mockClose).toHaveBeenCalledOnce();
    });

    it('reports a missing renderer without a file attachment', async () => {
      mockExistsSync.mockReturnValue(false);
      await expect(reportExportService.export(sampleReport, 'pdf')).rejects.toMatchObject({ statusCode: 503 });
      expect(mockLaunch).not.toHaveBeenCalled();
    });
  });

  describe('Chrome detection edge cases', () => {
    it('handles inaccessible executable paths', async () => {
      mockExistsSync.mockImplementation(() => { throw new Error('Permission denied'); });
      await expect(reportExportService.exportToPdf(sampleReport)).rejects.toMatchObject({ statusCode: 503 });
      expect(mockLaunch).not.toHaveBeenCalled();
    });

    it('should continue checking paths after one throws', async () => {
      let callCount = 0;
      mockExistsSync.mockImplementation((path: string) => {
        callCount++;
        // First few paths throw
        if (callCount < 5) {
          throw new Error('Permission denied');
        }
        // Then return true for chromium
        return path === '/usr/bin/chromium';
      });

      const result = await reportExportService.exportToPdf(sampleReport);

      expect(result).toEqual(mockPdfBuffer);
      expect(mockLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          executablePath: '/usr/bin/chromium',
        })
      );
    });
  });

  // ============================================
  // UNIFIED EXPORT METHOD WITH PUPPETEER
  // ============================================

  describe('export method with PDF format', () => {
    it('should return puppeteer PDF via unified export method', async () => {
      mockExistsSync.mockImplementation((path: string) => {
        return path === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      });

      const result = await reportExportService.export(sampleReport, 'pdf');

      expect(result.content).toEqual(mockPdfBuffer);
      expect(result.mimeType).toBe('application/pdf');
      expect(result.extension).toBe('.pdf');
    });
  });
});
