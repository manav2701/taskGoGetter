import { addCalendarDays, diffCalendarDays, DOW_SHORT, isoWeekday, MONTH_NAMES, monthDateBounds } from '../engine/dates.js';
import type { LeaveEntryRecord } from '../types/domain.js';

function sanitizePdfText(input: string, maxLen = 96): string {
  // Strip non-WinAnsi glyphs cleanly and escape PDF literal parentheses / backslashes.
  const ascii = input
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '-')
    .trim()
    .slice(0, maxLen);
  return ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

interface PdfLine {
  text: string;
  size: number;
  bold?: boolean;
  colorRgb?: [number, number, number];
  gapAfter?: number;
}

function overlapDaysInMonth(
  entry: LeaveEntryRecord,
  firstOfMonth: string,
  lastOfMonth: string,
): number {
  const s = entry.startDate > firstOfMonth ? entry.startDate : firstOfMonth;
  const e = entry.endDate < lastOfMonth ? entry.endDate : lastOfMonth;
  if (e < s) return 0;
  return diffCalendarDays(s, e) + 1;
}

function padCol(val: string, width: number): string {
  const clean = val.replace(/[\r\n\t]+/g, ' ').trim();
  if (clean.length > width) return `${clean.slice(0, Math.max(1, width - 1))}.`;
  return clean.padEnd(width, ' ');
}

/**
 * Generates a real, standalone multi-page PDF 1.4 binary report of every person on
 * leave in the requested month without requiring Chrome/Puppeteer in production.
 */
export function buildMonthlyLeavePdfBuffer(input: {
  year: number;
  month: number;
  companyFilter?: string;
  generatedAtIso: string;
  timeZone: string;
  entries: LeaveEntryRecord[];
  activeTeamCount: number;
}): Buffer {
  const { year, month, companyFilter, generatedAtIso, timeZone, entries, activeTeamCount } = input;
  const { ymStr, firstOfMonth, lastOfMonth, daysInMonth } = monthDateBounds(year, month);
  const monthLabel = `${MONTH_NAMES[month - 1] ?? ymStr} ${year}`;

  const activeEntries = entries.filter((e) => e.status !== 'Cancelled' && e.status !== 'Rejected');
  const approvedEntries = activeEntries.filter((e) => e.status === 'Approved');
  const uniquePeople = new Set(activeEntries.map((e) => e.slackUserId));
  const totalLeaveDays = approvedEntries.reduce(
    (sum, e) => sum + overlapDaysInMonth(e, firstOfMonth, lastOfMonth),
    0,
  );

  const lines: PdfLine[] = [
    {
      text: 'AH HOLDINGS // PROJECT PULSE',
      size: 10,
      bold: true,
      colorRgb: [0.859, 0.29, 0.169], // #DB4A2B
      gapAfter: 16,
    },
    {
      text: `MONTHLY LEAVE REPORT - ${monthLabel.toUpperCase()}`,
      size: 18,
      bold: true,
      colorRgb: [0.118, 0.118, 0.118], // #1E1E1E
      gapAfter: 20,
    },
    {
      text: `Scope: ${companyFilter || 'All Companies (FCB Academy UAE, Esqyre, Fractur)'}   |   Timezone: ${timeZone}   |   Generated: ${generatedAtIso}`,
      size: 9,
      colorRgb: [0.3, 0.3, 0.3],
      gapAfter: 18,
    },
    {
      text: `SUMMARY: ${activeEntries.length} leave record(s)   |   ${uniquePeople.size} of ${activeTeamCount} team members   |   ${totalLeaveDays} approved leave day(s) in ${ymStr}`,
      size: 10,
      bold: true,
      colorRgb: [0.118, 0.118, 0.118],
      gapAfter: 20,
    },
    {
      text: '1. LEAVE ENTRIES FOR THE MONTH',
      size: 11,
      bold: true,
      colorRgb: [0.859, 0.29, 0.169],
      gapAfter: 14,
    },
    {
      text: `${padCol('PERSON', 20)} ${padCol('COMPANY', 16)} ${padCol('TYPE', 13)} ${padCol('START', 11)} ${padCol('END', 11)} ${padCol('DAYS', 5)} ${padCol('STATUS', 9)}`,
      size: 8.5,
      bold: true,
      colorRgb: [0.118, 0.118, 0.118],
      gapAfter: 13,
    },
    {
      text: '-'.repeat(92),
      size: 8.5,
      colorRgb: [0.45, 0.45, 0.45],
      gapAfter: 12,
    },
  ];

  if (entries.length === 0) {
    lines.push({
      text: `No leave entries recorded for ${monthLabel}.`,
      size: 10,
      colorRgb: [0.35, 0.35, 0.35],
      gapAfter: 18,
    });
  } else {
    for (const e of entries) {
      const days = overlapDaysInMonth(e, firstOfMonth, lastOfMonth);
      const co = e.companies.length > 0 ? e.companies.join('/').replace('FCB Academy UAE', 'FCB UAE') : 'General';
      lines.push({
        text: `${padCol(e.personName, 20)} ${padCol(co, 16)} ${padCol(e.leaveType, 13)} ${padCol(e.startDate, 11)} ${padCol(e.endDate, 11)} ${padCol(String(days), 5)} ${padCol(e.status, 9)}`,
        size: 8.5,
        colorRgb: [0.118, 0.118, 0.118],
        gapAfter: e.note ? 11 : 13,
      });
      if (e.note) {
        lines.push({
          text: `   Note: ${e.note}`,
          size: 8,
          colorRgb: [0.38, 0.38, 0.38],
          gapAfter: 13,
        });
      }
    }
  }

  lines.push({ text: '', size: 8, gapAfter: 12 });
  lines.push({
    text: `2. DAY-BY-DAY OUT OF OFFICE CALENDAR (${monthLabel.toUpperCase()})`,
    size: 11,
    bold: true,
    colorRgb: [0.859, 0.29, 0.169],
    gapAfter: 14,
  });

  let anyDayRows = false;
  for (let day = 0; day < daysInMonth; day += 1) {
    const iso = addCalendarDays(firstOfMonth, day);
    const outToday = activeEntries.filter((e) => e.startDate <= iso && e.endDate >= iso);
    if (outToday.length === 0) continue;
    anyDayRows = true;
    const dow = DOW_SHORT[isoWeekday(iso)] ?? '';
    const who = outToday
      .map((e) => `${e.personName} (${e.leaveType}${e.status !== 'Approved' ? ` - ${e.status}` : ''})`)
      .join('; ');
    lines.push({
      text: `${iso} (${dow}): ${who}`,
      size: 8.5,
      colorRgb: [0.118, 0.118, 0.118],
      gapAfter: 12,
    });
  }
  if (!anyDayRows) {
    lines.push({
      text: 'All scheduled team members are available on all days in this month.',
      size: 9,
      colorRgb: [0.35, 0.35, 0.35],
      gapAfter: 14,
    });
  }

  // Paginate lines cleanly onto Letter pages (612 x 792 pt, top y=752, bottom margin=48)
  const pages: string[] = [];
  let streamOps: string[] = [];
  let y = 752;

  const flushPage = () => {
    const pageNum = pages.length + 1;
    streamOps.push(
      `BT /F1 8 Tf 0.45 0.45 0.45 rg 44 26 Td (Project Pulse Leave Tracker - ${sanitizePdfText(monthLabel)} - Page ${pageNum}) Tj ET`,
    );
    pages.push(streamOps.join('\n'));
    streamOps = [];
    y = 752;
  };

  for (const line of lines) {
    const step = line.gapAfter ?? 14;
    if (y - step < 50) {
      flushPage();
    }
    if (line.text) {
      const font = line.bold ? '/F2' : '/F1';
      const [r, g, b] = line.colorRgb ?? [0.118, 0.118, 0.118];
      streamOps.push(
        `BT ${font} ${line.size} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 44 ${y} Td (${sanitizePdfText(line.text, 108)}) Tj ET`,
      );
    }
    y -= step;
  }
  if (streamOps.length > 0 || pages.length === 0) {
    flushPage();
  }

  // Assemble PDF 1.4 objects
  // 1 = Catalog, 2 = Pages, 3 = Font Helvetica (/F1), 4 = Font Helvetica-Bold (/F2)
  // Using Courier (/F1) & Helvetica-Bold (/F2) keeps table columns aligned!
  const objects: string[] = [];
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);

  const pageObjIds: number[] = [];
  const nextBaseId = 5;
  for (let i = 0; i < pages.length; i += 1) {
    pageObjIds.push(nextBaseId + i * 2);
  }
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`,
  );
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n`);
  objects.push(`4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n`);

  for (let i = 0; i < pages.length; i += 1) {
    const pageId = nextBaseId + i * 2;
    const contentId = pageId + 1;
    const contentStr = pages[i]!;
    const contentLen = Buffer.byteLength(contentStr, 'latin1');
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${contentLen} >>\nstream\n${contentStr}\nendstream\nendobj\n`,
    );
  }

  const parts: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let byteCursor = Buffer.byteLength(parts[0]!, 'latin1');

  for (const obj of objects) {
    offsets.push(byteCursor);
    parts.push(obj);
    byteCursor += Buffer.byteLength(obj, 'latin1');
  }

  const xrefStart = byteCursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]!).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  parts.push(xrefLines.join(''), trailer);

  return Buffer.from(parts.join(''), 'latin1');
}
