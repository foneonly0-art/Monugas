import {
  buildReportDataSummarySnapshot,
  evaluateSafeO4Formula,
  populateAndRecalculateO4Fields,
  resolveAuthorizedO4AutoValues,
  validateO4Template,
  validateReportDraft,
} from './reportingEngine';
import {
  allocateAnnualEqualSplit,
  computeImplementationProgress,
  computeIndicatorAchievement,
  hasDuplicateCode,
  reconcileMonthlyToQuarterly,
  reconcileQuarterlyToAnnual,
  reconcileWeeklyToMonthly,
  validateAnnualPlan,
  validateCorrectiveAction,
  validateMonthlyPlan,
  validateQuarterlyPlan,
  validateStrategicPlan,
  validateWeeklyPlan,
} from './planningEngine';
import { triggerFileDownload } from './validation';

// ==================== 1. CANONICAL PLANNING & REPORTING ENGINE COMPATIBILITY ADAPTERS ====================

export {
  allocateAnnualEqualSplit,
  buildReportDataSummarySnapshot,
  computeImplementationProgress,
  computeIndicatorAchievement,
  evaluateSafeO4Formula,
  hasDuplicateCode,
  populateAndRecalculateO4Fields,
  reconcileMonthlyToQuarterly,
  reconcileQuarterlyToAnnual,
  reconcileWeeklyToMonthly,
  resolveAuthorizedO4AutoValues,
  validateAnnualPlan,
  validateCorrectiveAction,
  validateMonthlyPlan,
  validateO4Template,
  validateQuarterlyPlan,
  validateReportDraft,
  validateStrategicPlan,
  validateWeeklyPlan,
};

// ==================== 4. EXCEL (SPREADSHEETML) & PRINTABLE PDF/HTML EXPORTS ====================

function escapeXml(value: unknown): string {
  const str = value === undefined || value === null ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(value: unknown): string {
  const str = value === undefined || value === null ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface ExcelSheetSpec {
  name: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null | undefined>>;
}

/**
 * Generates multi-sheet SpreadsheetML (.xls XML 2003) workbook compatible with Excel / LibreOffice / Android sharing
 * offline without requiring third-party runtime dependencies.
 */
export function generateExcelSpreadsheetMl(
  workbookTitle: string,
  metadataPairs: Array<[string, string]>,
  sheets: ExcelSheetSpec[]
): string {
  const metaSheetRows = [
    ['Institution', 'BQQU Smart — Oromia Bureau of Agriculture'],
    ['Workbook Title', workbookTitle],
    ['Generated At (ISO)', new Date().toISOString()],
    ...metadataPairs,
  ];

  const allSheets: ExcelSheetSpec[] = [
    {
      name: 'Metadata',
      headers: ['Property', 'Value'],
      rows: metaSheetRows,
    },
    ...sheets,
  ];

  const worksheetsXml = allSheets
    .map((sheet) => {
      const safeName = escapeXml(sheet.name.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet');
      const headerCells = sheet.headers
        .map((h) => `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
        .join('');
      const bodyRows = sheet.rows
        .map((row) => {
          const cells = row
            .map((cell) => {
              if (typeof cell === 'number' && Number.isFinite(cell)) {
                return `<Cell><Data ss:Type="Number">${cell}</Data></Cell>`;
              }
              return `<Cell><Data ss:Type="String">${escapeXml(cell ?? '')}</Data></Cell>`;
            })
            .join('');
          return `<Row>${cells}</Row>`;
        })
        .join('');

      return `<Worksheet ss:Name="${safeName}"><Table><Row>${headerCells}</Row>${bodyRows}</Table></Worksheet>`;
    })
    .join('');

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Header">
   <Font ss:Bold="1" ss:Color="#FFFFFF"/>
   <Interior ss:Color="#0F2942" ss:Pattern="Solid"/>
  </Style>
 </Styles>
 ${worksheetsXml}
</Workbook>`;
}

export function exportExcelWorkbook(
  fileNameBase: string,
  workbookTitle: string,
  metadataPairs: Array<[string, string]>,
  sheets: ExcelSheetSpec[]
): { ok: boolean; method: 'ANDROID_SHARE' | 'DOWNLOAD' } {
  const xml = generateExcelSpreadsheetMl(workbookTitle, metadataPairs, sheets);
  const fileName = `${fileNameBase.replace(/[^a-zA-Z0-9._-]/g, '_')}.xls`;

  const rnWebView =
    typeof window !== 'undefined'
      ? (window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }).ReactNativeWebView
      : undefined;

  if (rnWebView && typeof rnWebView.postMessage === 'function') {
    rnWebView.postMessage(
      JSON.stringify({
        type: 'BQQU_SHARE_FILE',
        title: workbookTitle,
        fileName,
        content: xml,
      })
    );
    return { ok: true, method: 'ANDROID_SHARE' };
  }

  triggerFileDownload(fileName, xml, 'application/vnd.ms-excel;charset=utf-8');
  return { ok: true, method: 'DOWNLOAD' };
}

export function generateInstitutionalPrintHtml(params: {
  documentCode: string;
  title: string;
  subtitle?: string;
  provisionalBanner?: string;
  metadata: Array<{ label: string; value: string }>;
  sections: Array<{
    heading: string;
    paragraphs?: string[];
    tableHeaders?: string[];
    tableRows?: Array<Array<string | number | null | undefined>>;
  }>;
  signatures?: Array<{ role: string; name: string }>;
}): string {
  const metaHtml = params.metadata
    .map(
      (m) =>
        `<div style="padding:6px 10px;border:1px solid #cbd5e1;border-radius:4px;">
          <div style="font-size:10px;color:#64748b;text-transform:uppercase;">${escapeHtml(m.label)}</div>
          <div style="font-size:12px;font-weight:700;color:#0f2942;">${escapeHtml(m.value)}</div>
        </div>`
    )
    .join('');

  const sectionsHtml = params.sections
    .map((sec) => {
      const paras = (sec.paragraphs || [])
        .map((p) => `<p style="font-size:12px;line-height:1.5;color:#1e293b;margin:4px 0;">${escapeHtml(p)}</p>`)
        .join('');
      let tableHtml = '';
      if (sec.tableHeaders && sec.tableRows) {
        const th = sec.tableHeaders
          .map(
            (h) =>
              `<th style="text-align:left;padding:6px 8px;border-bottom:2px solid #0f2942;font-size:11px;color:#0f2942;background:#f8fafc;">${escapeHtml(h)}</th>`
          )
          .join('');
        const tr = sec.tableRows
          .map(
            (r) =>
              `<tr>${r
                .map(
                  (c) =>
                    `<td style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;color:#0f172a;">${escapeHtml(c ?? '—')}</td>`
                )
                .join('')}</tr>`
          )
          .join('');
        tableHtml = `<table style="width:100%;border-collapse:collapse;margin-top:6px;"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
      }
      return `<section style="margin-top:16px;page-break-inside:avoid;">
        <h3 style="font-size:13px;font-weight:700;color:#0f2942;border-bottom:1px solid #cbd5e1;padding-bottom:4px;margin:0 0 8px 0;">${escapeHtml(sec.heading)}</h3>
        ${paras}
        ${tableHtml}
      </section>`;
    })
    .join('');

  const sigHtml = params.signatures?.length
    ? `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:24px;page-break-inside:avoid;">
        ${params.signatures
          .map(
            (s) =>
              `<div style="border-top:1px solid #475569;padding-top:6px;font-size:11px;">
                <div style="font-weight:700;color:#0f2942;">${escapeHtml(s.role)}</div>
                <div style="color:#334155;">${escapeHtml(s.name || 'Pending Sign-off')}</div>
              </div>`
          )
          .join('')}
      </div>`
    : '';

  const bannerHtml = params.provisionalBanner
    ? `<div style="margin:10px 0;padding:8px 12px;border:1px solid #d97706;background:#fffbeb;color:#92400e;font-size:11px;font-weight:600;">
        ${escapeHtml(params.provisionalBanner)}
      </div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(params.documentCode)} — ${escapeHtml(params.title)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 20px; }
</style>
</head>
<body>
  <header style="border-bottom:3px solid #0f2942;padding-bottom:10px;margin-bottom:14px;">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;">
      <div>
        <div style="font-size:11px;font-weight:700;color:#15803d;letter-spacing:0.06em;">BQQU SMART · OROMIA AGRICULTURAL MANAGEMENT</div>
        <h1 style="font-size:18px;margin:4px 0 2px 0;color:#0f2942;">${escapeHtml(params.title)}</h1>
        ${params.subtitle ? `<div style="font-size:12px;color:#475569;">${escapeHtml(params.subtitle)}</div>` : ''}
      </div>
      <div style="text-align:right;font-size:11px;color:#334155;">
        <div><strong>Code:</strong> ${escapeHtml(params.documentCode)}</div>
        <div><strong>Extracted:</strong> ${escapeHtml(new Date().toISOString().slice(0, 19).replace('T', ' '))}</div>
      </div>
    </div>
  </header>
  ${bannerHtml}
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px;">
    ${metaHtml}
  </div>
  ${sectionsHtml}
  ${sigHtml}
  <footer style="margin-top:24px;border-top:1px solid #cbd5e1;padding-top:8px;font-size:10px;color:#64748b;display:flex;justify-content:space-between;">
    <span>Generated Offline by BQQU Smart Institutional Engine</span>
    <span>Confidentiality & Audit Trace Preserved</span>
  </footer>
</body>
</html>`;
}

export function dispatchInstitutionalPrint(
  html: string,
  fallbackFileName = 'bqqu-report.html',
  title = 'BQQU Institutional Report'
): 'ANDROID_PRINT' | 'BROWSER_PRINT' | 'DOWNLOAD_FALLBACK' {
  const rnWebView =
    typeof window !== 'undefined'
      ? (window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }).ReactNativeWebView
      : undefined;

  if (rnWebView && typeof rnWebView.postMessage === 'function') {
    rnWebView.postMessage(JSON.stringify({ type: 'BQQU_PRINT_HTML', title, html }));
    return 'ANDROID_PRINT';
  }

  if (typeof document !== 'undefined') {
    // Hidden iframe print keeps user inside SPA without window.open popup blocks
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          triggerFileDownload(fallbackFileName, html, 'text/html;charset=utf-8');
        }
        setTimeout(() => {
          iframe.parentNode?.removeChild(iframe);
        }, 1500);
      }, 150);
      return 'BROWSER_PRINT';
    }
  }

  triggerFileDownload(fallbackFileName, html, 'text/html;charset=utf-8');
  return 'DOWNLOAD_FALLBACK';
}

function buildSanitizedScreenPrintHtml(title: string, subtitle?: string): string {
  if (typeof document === 'undefined') {
    return `<!doctype html><html><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1></body></html>`;
  }
  const sourceRoot =
    (document.querySelector('main') as HTMLElement | null) || document.body;
  const clone = sourceRoot.cloneNode(true) as HTMLElement;

  // Strip scripts, interactive buttons/controls, and no-print chrome before serializing
  clone
    .querySelectorAll('.no-print, script, style, iframe, object, embed, button, input[type="file"], svg')
    .forEach((el) => el.remove());

  clone.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 16px; font-size: 11px; line-height: 1.45; }
  header.bqqu-print-hd { border-bottom: 2px solid #0f2942; padding-bottom: 8px; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0 12px 0; }
  th, td { border: 1px solid #cbd5e1; padding: 4px 6px; text-align: left; font-size: 10px; }
  th { background: #0f2942; color: #ffffff; }
</style>
</head>
<body>
  <header class="bqqu-print-hd">
    <div style="font-size:10px;font-weight:700;color:#15803d;">BQQU SMART · OROMIA AGRICULTURAL MANAGEMENT</div>
    <h1 style="font-size:16px;margin:4px 0 2px 0;color:#0f2942;">${escapeHtml(title)}</h1>
    ${subtitle ? `<div style="font-size:11px;color:#475569;">${escapeHtml(subtitle)}</div>` : ''}
  </header>
  ${clone.innerHTML}
</body>
</html>`;
}

export function dispatchScreenPrint(
  title: string,
  subtitle?: string,
  fallbackFileName = 'bqqu-screen-print.html'
): 'ANDROID_PRINT' | 'BROWSER_PRINT' | 'DOWNLOAD_FALLBACK' {
  const rnWebView =
    typeof window !== 'undefined'
      ? (window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }).ReactNativeWebView
      : undefined;

  if (rnWebView && typeof rnWebView.postMessage === 'function') {
    const html = buildSanitizedScreenPrintHtml(title, subtitle);
    rnWebView.postMessage(JSON.stringify({ type: 'BQQU_PRINT_HTML', title, html }));
    return 'ANDROID_PRINT';
  }

  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    window.print();
    return 'BROWSER_PRINT';
  }

  const html = buildSanitizedScreenPrintHtml(title, subtitle);
  triggerFileDownload(fallbackFileName, html, 'text/html;charset=utf-8');
  return 'DOWNLOAD_FALLBACK';
}
