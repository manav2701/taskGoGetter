import {
  addCalendarDays,
  diffCalendarDays,
  DOW_SHORT,
  isoWeekday,
  MONTH_NAMES,
  monthDateBounds,
} from '../engine/dates.js';
import type { LeaveEntryRecord } from '../types/domain.js';

/**
 * Pure TypeScript PDF 1.4 ESQYRE-branded editorial report generator for Project Pulse
 * Leave Tracker (A4: 595.304 x 841.89 pt). Uses standard Adobe AFM Helvetica /
 * Helvetica-Bold widths for sub-point alignment, zero external Chromium runtime
 * dependency, and uncompressed readable streams.
 */

const PAGE_W = 595.304;
const PAGE_H = 841.89;
const MARGIN_X = 50;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 495.304 pt
const RIGHT_X = PAGE_W - MARGIN_X; // 545.304 pt
const HEADER_H = 38;
const FOOTER_MIN_Y = 52;
const GREY_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0], // #000000
  [0.361, 0.361, 0.361], // #5c5c5c
  [0.58, 0.58, 0.58], // #949494
  [0.788, 0.788, 0.788], // #c9c9c9
];

// Standard Adobe AFM glyph widths (1/1000 em) for printable ASCII 32..126
const HELV_W: readonly number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

const HELV_BOLD_W: readonly number[] = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

function cleanAscii(input: string): string {
  return input
    .replace(/[\u2014\u2013]/g, ': ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfEsc(input: string): string {
  const s = cleanAscii(input);
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function measureTextPt(text: string, size: number, bold = false, charSpace = 0): number {
  const s = cleanAscii(text);
  const table = bold ? HELV_BOLD_W : HELV_W;
  let units = 0;
  for (let i = 0; i < s.length; i += 1) {
    const idx = s.charCodeAt(i) - 32;
    units += table[idx >= 0 && idx < table.length ? idx : 0] ?? 556;
  }
  const extraSpace = s.length > 1 ? (s.length - 1) * charSpace : 0;
  return (units / 1000) * size + extraSpace;
}

function fitSingleLine(
  text: string,
  maxWidthPt: number,
  size: number,
  bold = false,
  charSpace = 0,
): string {
  const s = cleanAscii(text);
  if (measureTextPt(s, size, bold, charSpace) <= maxWidthPt) return s;
  const suffix = '...';
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = s.slice(0, mid).trimEnd() + suffix;
    if (measureTextPt(candidate, size, bold, charSpace) <= maxWidthPt) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo <= 0 ? suffix : s.slice(0, lo).trimEnd() + suffix;
}

function wrapTextPt(text: string, maxWidthPt: number, size: number, bold = false): string[] {
  const clean = cleanAscii(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureTextPt(candidate, size, bold) <= maxWidthPt) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (measureTextPt(word, size, bold) <= maxWidthPt) {
        current = word;
      } else {
        // Hard-break long unspaced tokens inside cell bounds
        let chunk = '';
        for (const ch of word) {
          if (measureTextPt(chunk + ch, size, bold) <= maxWidthPt) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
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

function formatCompactCompany(companies: string[]): string {
  if (!companies.length) return 'To confirm';
  return companies
    .map((c) => (c === 'FCB Academy UAE' ? 'FCB UAE' : c))
    .join(', ');
}

function formatDateSpan(start: string, end: string): string {
  if (start === end) return start;
  return `${start} to ${end}`;
}

class PdfDocBuilder {
  private pages: string[][] = [];
  private ops: string[] = [];
  private y = PAGE_H - 56;
  private readonly rightHeaderLabel: string;
  private readonly footerMetaLeft: string;

  constructor(opts: { rightHeaderLabel: string; footerMetaLeft: string }) {
    this.rightHeaderLabel = opts.rightHeaderLabel;
    this.footerMetaLeft = opts.footerMetaLeft;
    this.startPage();
  }

  private startPage(): void {
    this.ops = [];
    // Black header bar: 38pt tall, full width
    this.rectFill(0, PAGE_H - HEADER_H, PAGE_W, HEADER_H, [0, 0, 0]);
    // ESQYRE wordmark on left (exact 66pt wide via calculated Tc spacing)
    const brandText = 'ESQYRE';
    const baseWidth = measureTextPt(brandText, 12, true, 0);
    const brandTc = Math.max(0, (66 - baseWidth) / (brandText.length - 1));
    this.text(brandText, MARGIN_X, PAGE_H - 23.2, {
      size: 12,
      bold: true,
      color: [1, 1, 1],
      charSpace: brandTc,
    });
    // Right uppercase label at 5.6pt tracked .32em (~1.8pt)
    const hdrLabel = cleanAscii(this.rightHeaderLabel).toUpperCase();
    const hdrTc = 1.75;
    const hdrW = measureTextPt(hdrLabel, 5.6, true, hdrTc);
    this.text(hdrLabel, RIGHT_X - hdrW, PAGE_H - 21.5, {
      size: 5.6,
      bold: true,
      color: [0.75, 0.75, 0.75],
      charSpace: hdrTc,
    });
    this.y = PAGE_H - 56;
  }

  get cursorY(): number {
    return this.y;
  }

  moveY(delta: number): void {
    this.y -= delta;
  }

  ensureSpace(neededHeight: number): boolean {
    if (this.y - neededHeight >= FOOTER_MIN_Y) return false;
    this.pages.push(this.ops);
    this.startPage();
    return true;
  }

  rectFill(
    x: number,
    bottomY: number,
    w: number,
    h: number,
    rgb: readonly [number, number, number],
  ): void {
    this.ops.push(
      `q ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ${x.toFixed(2)} ${bottomY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`,
    );
  }

  rectStroke(
    x: number,
    bottomY: number,
    w: number,
    h: number,
    lineWidth: number,
    rgb: readonly [number, number, number],
  ): void {
    this.ops.push(
      `q ${lineWidth.toFixed(2)} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x.toFixed(2)} ${bottomY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S Q`,
    );
  }

  line(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    lineWidth: number,
    rgb: readonly [number, number, number],
  ): void {
    this.ops.push(
      `q ${lineWidth.toFixed(2)} w ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S Q`,
    );
  }

  text(
    str: string,
    x: number,
    baselineY: number,
    opts: {
      size: number;
      bold?: boolean;
      color?: readonly [number, number, number];
      charSpace?: number;
    },
  ): void {
    const clean = cleanAscii(str);
    if (!clean) return;
    const font = opts.bold ? '/F2' : '/F1';
    const [r, g, b] = opts.color ?? [0.149, 0.149, 0.149];
    const tc = opts.charSpace ?? 0;
    const tcOp = tc > 0 ? `${tc.toFixed(3)} Tc ` : '';
    this.ops.push(
      `BT ${font} ${opts.size.toFixed(2)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${tcOp}${x.toFixed(2)} ${baselineY.toFixed(2)} Td (${pdfEsc(clean)}) Tj${tc > 0 ? ' 0 Tc' : ''} ET`,
    );
  }

  textRight(
    str: string,
    rightEdgeX: number,
    baselineY: number,
    opts: {
      size: number;
      bold?: boolean;
      color?: readonly [number, number, number];
      charSpace?: number;
    },
  ): void {
    const w = measureTextPt(str, opts.size, Boolean(opts.bold), opts.charSpace ?? 0);
    this.text(str, rightEdgeX - w, baselineY, opts);
  }

  finalizePages(): string[] {
    if (this.ops.length > 0 || this.pages.length === 0) {
      this.pages.push(this.ops);
    }
    const total = this.pages.length;
    const footerTc = 1.08; // ~0.2em on 5.4pt
    const footerColor: readonly [number, number, number] = [0.451, 0.451, 0.451];

    return this.pages.map((pageOps, idx) => {
      const pageLabel = `PAGE ${idx + 1} OF ${total}`;
      const pageLabelW = measureTextPt(pageLabel, 5.4, true, footerTc);
      const out = [...pageOps];
      // Footer border-top .5pt #d9d9d9 above bottom 20pt padding
      out.push(
        `q 0.50 w 0.851 0.851 0.851 RG ${MARGIN_X.toFixed(2)} 33.00 m ${RIGHT_X.toFixed(2)} 33.00 l S Q`,
      );
      out.push(
        `BT /F1 5.40 Tf ${footerColor[0].toFixed(3)} ${footerColor[1].toFixed(3)} ${footerColor[2].toFixed(3)} rg ${footerTc.toFixed(3)} Tc ${MARGIN_X.toFixed(2)} 20.00 Td (${pdfEsc(this.footerMetaLeft.toUpperCase())}) Tj 0 Tc ET`,
      );
      out.push(
        `BT /F2 5.40 Tf 0.000 0.000 0.000 rg ${footerTc.toFixed(3)} Tc ${(RIGHT_X - pageLabelW).toFixed(2)} 20.00 Td (${pdfEsc(pageLabel)}) Tj 0 Tc ET`,
      );
      return out.join('\n');
    });
  }
}

/**
 * Generates an ESQYRE-branded multi-page A4 PDF report for any month across
 * FCB Academy UAE, Esqyre, and Fractur leave records.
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
  const pendingCount = activeEntries.filter((e) => e.status !== 'Approved').length;
  const uniquePeople = new Set(activeEntries.map((e) => e.slackUserId));
  const totalApprovedDays = approvedEntries.reduce(
    (sum, e) => sum + overlapDaysInMonth(e, firstOfMonth, lastOfMonth),
    0,
  );

  // Day-by-day coverage data & peak absence metric
  const dayOutRows: Array<{ iso: string; dow: string; outList: LeaveEntryRecord[] }> = [];
  let peakAbsence = 0;
  for (let day = 0; day < daysInMonth; day += 1) {
    const iso = addCalendarDays(firstOfMonth, day);
    const outToday = activeEntries.filter((e) => e.startDate <= iso && e.endDate >= iso);
    if (outToday.length > peakAbsence) peakAbsence = outToday.length;
    if (outToday.length > 0) {
      dayOutRows.push({
        iso,
        dow: DOW_SHORT[isoWeekday(iso)] ?? '',
        outList: outToday,
      });
    }
  }

  // Breakdown metrics for charts (counts overlapping days in month)
  const companyBuckets = new Map<string, number>([
    ['FCB Academy UAE', 0],
    ['Esqyre', 0],
    ['Fractur', 0],
  ]);
  const typeBuckets = new Map<string, number>();

  for (const e of activeEntries) {
    const days = overlapDaysInMonth(e, firstOfMonth, lastOfMonth);
    if (days <= 0) continue;
    typeBuckets.set(e.leaveType, (typeBuckets.get(e.leaveType) ?? 0) + days);
    if (e.companies.length === 0) {
      companyBuckets.set('Unassigned', (companyBuckets.get('Unassigned') ?? 0) + days);
    } else {
      for (const co of e.companies) {
        companyBuckets.set(co, (companyBuckets.get(co) ?? 0) + days);
      }
    }
  }

  const doc = new PdfDocBuilder({
    rightHeaderLabel: `LEAVE REPORT / ${monthLabel.toUpperCase()}`,
    footerMetaLeft: `ESQYRE | FCB ACADEMY UAE | FRACTUR | TIMEZONE: ${timeZone} | GENERATED ${generatedAtIso}`,
  });

  // ── 1. Title Block ──
  doc.text('PUBLISHED MONTHLY LEAVE RECORD', MARGIN_X, doc.cursorY - 6, {
    size: 6.2,
    bold: true,
    color: [0.451, 0.451, 0.451],
    charSpace: 1.98,
  });
  doc.moveY(14);

  doc.text(`Leave Report: ${monthLabel}`, MARGIN_X, doc.cursorY - 15, {
    size: 19,
    bold: false,
    color: [0, 0, 0],
  });
  doc.moveY(26);

  const scopeLabel = companyFilter || 'All Companies (FCB Academy UAE, Esqyre, Fractur)';
  const subLines = wrapTextPt(
    `Scope: ${scopeLabel} | Timezone: ${timeZone} | Generated: ${generatedAtIso} | Source: Project Pulse Leave Registry`,
    CONTENT_W,
    8.6,
    false,
  );
  for (const sl of subLines) {
    doc.text(sl, MARGIN_X, doc.cursorY - 7, { size: 8.6, color: [0.4, 0.4, 0.4] });
    doc.moveY(12.5);
  }
  doc.moveY(4);
  doc.line(MARGIN_X, doc.cursorY, RIGHT_X, doc.cursorY, 0.75, [0, 0, 0]);
  doc.moveY(12);

  // ── 2. Dark Callout Summary (#080808) ──
  const rosterSharePct =
    activeTeamCount > 0 ? Math.round((uniquePeople.size / activeTeamCount) * 100) : 0;
  const summaryBody =
    activeEntries.length > 0
      ? `Recorded ${activeEntries.length} active leave record(s) across ${uniquePeople.size} of ${activeTeamCount} team members (${rosterSharePct}% of roster), totaling ${totalApprovedDays} approved leave day(s) in ${monthLabel}. Slack task nudges pause automatically during Approved leave dates and resume afterward.${pendingCount > 0 ? ` ${pendingCount} ${pendingCount === 1 ? 'entry requires' : 'entries require'} manager approval.` : ''}`
      : `Zero active leave entries were recorded for ${monthLabel} across ${activeTeamCount} active roster members. Standard Slack reminder schedules applied across every team workday.`;

  const calloutLines = wrapTextPt(summaryBody, CONTENT_W - 24, 8.2, false).slice(0, 4);
  const calloutH = 11 + 13 + calloutLines.length * 12 + 7;
  doc.rectFill(MARGIN_X, doc.cursorY - calloutH, CONTENT_W, calloutH, [0.031, 0.031, 0.031]);
  doc.text('EXECUTIVE SUMMARY', MARGIN_X + 12, doc.cursorY - 16, {
    size: 6.2,
    bold: true,
    color: [1, 1, 1],
    charSpace: 1.74,
  });
  let cy = doc.cursorY - 29;
  for (const cl of calloutLines) {
    doc.text(cl, MARGIN_X + 12, cy, {
      size: 8.2,
      color: [0.85, 0.85, 0.85],
    });
    cy -= 12;
  }
  doc.moveY(calloutH + 13);

  // ── 3. Four-Column KPI Strip ──
  const kpiH = 44;
  const kpiColW = CONTENT_W / 4;
  const kpis = [
    { val: String(activeEntries.length), cap: 'ACTIVE RECORDS (PUBLISHED)' },
    { val: String(totalApprovedDays), cap: 'APPROVED LEAVE DAYS' },
    { val: `${uniquePeople.size} / ${activeTeamCount}`, cap: 'MEMBERS WITH LEAVE' },
    { val: `${peakAbsence} out`, cap: 'PEAK DAILY ABSENCE' },
  ];
  const kpiTop = doc.cursorY;
  const kpiBot = kpiTop - kpiH;
  doc.line(MARGIN_X, kpiTop, RIGHT_X, kpiTop, 0.75, [0, 0, 0]);
  doc.line(MARGIN_X, kpiBot, RIGHT_X, kpiBot, 0.5, [0.851, 0.851, 0.851]);
  kpis.forEach((k, idx) => {
    const cx = MARGIN_X + idx * kpiColW;
    if (idx > 0) {
      doc.line(cx, kpiBot + 6, cx, kpiTop - 6, 0.5, [0.851, 0.851, 0.851]);
    }
    const padL = idx === 0 ? 0 : 10;
    doc.text(k.val, cx + padL, kpiTop - 21, { size: 15, bold: true, color: [0, 0, 0] });
    doc.text(k.cap, cx + padL, kpiTop - 34, {
      size: 5.5,
      bold: false,
      color: [0.451, 0.451, 0.451],
      charSpace: 0.75,
    });
  });
  doc.moveY(kpiH + 14);

  // ── 4. Two-Column Greyscale Vector Charts ──
  const chartBoxW = (CONTENT_W - 16) / 2; // 239.65pt
  const chartBoxH = 114;
  const chartTop = doc.cursorY;
  const chartBot = chartTop - chartBoxH;
  const leftX = MARGIN_X;
  const rightX = MARGIN_X + chartBoxW + 16;

  // Left chart box: Horizontal bar chart by company
  doc.rectStroke(leftX, chartBot, chartBoxW, chartBoxH, 0.5, [0.863, 0.863, 0.863]);
  doc.text('LEAVE DAYS BY COMPANY', leftX + 10, chartTop - 13, {
    size: 5.8,
    bold: true,
    color: [0.451, 0.451, 0.451],
    charSpace: 1.16,
  });

  const companySeries = Array.from(companyBuckets.entries()).slice(0, 4);
  const maxCoDays = Math.max(1, ...companySeries.map(([, v]) => v));
  const barLabelW = 72;
  const barMaxW = chartBoxW - 20 - barLabelW - 34; // 34pt right padding so value never clips
  let barY = chartTop - 32;
  companySeries.forEach(([label, val], idx) => {
    const shortCo = label === 'FCB Academy UAE' ? 'FCB UAE' : label;
    doc.text(fitSingleLine(shortCo, barLabelW - 4, 6.6, false), leftX + 10, barY, {
      size: 6.6,
      color: [0.15, 0.15, 0.15],
    });
    const trackX = leftX + 10 + barLabelW;
    doc.rectFill(trackX, barY - 1.5, barMaxW, 8.5, [0.945, 0.945, 0.945]);
    const w = val > 0 ? Math.max(3, (val / maxCoDays) * barMaxW) : 0;
    if (w > 0) {
      const shade = GREY_PALETTE[idx % GREY_PALETTE.length]!;
      doc.rectFill(trackX, barY - 1.5, w, 8.5, shade);
    }
    doc.text(`${val}d`, trackX + Math.max(w, 0) + 5, barY + 0.5, {
      size: 6.4,
      bold: true,
      color: [0, 0, 0],
    });
    barY -= 20;
  });

  // Right chart box: Vertical column chart by leave category
  doc.rectStroke(rightX, chartBot, chartBoxW, chartBoxH, 0.5, [0.863, 0.863, 0.863]);
  doc.text('LEAVE DAYS BY CATEGORY', rightX + 10, chartTop - 13, {
    size: 5.8,
    bold: true,
    color: [0.451, 0.451, 0.451],
    charSpace: 1.16,
  });

  const defaultCats = ['Annual', 'Sick', 'Personal', 'Remote / WFH'];
  const catEntries =
    typeBuckets.size > 0
      ? Array.from(typeBuckets.entries()).slice(0, 4)
      : defaultCats.map((k): [string, number] => [k, 0]);
  const maxCatDays = Math.max(1, ...catEntries.map(([, v]) => v));
  const plotLeft = rightX + 16;
  const plotW = chartBoxW - 32;
  const baseLineY = chartBot + 24;
  const maxColH = 54;
  doc.line(plotLeft, baseLineY, plotLeft + plotW, baseLineY, 0.6, [0, 0, 0]);

  const slotW = plotW / catEntries.length;
  const colBarW = Math.min(24, slotW * 0.52);
  catEntries.forEach(([cat, val], idx) => {
    const centerX = plotLeft + slotW * idx + slotW / 2;
    const barLeft = centerX - colBarW / 2;
    const colH = val > 0 ? Math.max(4, (val / maxCatDays) * maxColH) : 1.5;
    const shade = val > 0 ? GREY_PALETTE[idx % GREY_PALETTE.length]! : ([0.85, 0.85, 0.85] as const);
    doc.rectFill(barLeft, baseLineY, colBarW, colH, shade);

    const valTxt = `${val}d`;
    const valW = measureTextPt(valTxt, 6.2, true);
    doc.text(valTxt, centerX - valW / 2, baseLineY + colH + 4, {
      size: 6.2,
      bold: true,
      color: [0, 0, 0],
    });

    const catShort = fitSingleLine(cat.replace('Remote / WFH', 'WFH'), slotW - 4, 6.0, false);
    const catW = measureTextPt(catShort, 6.0, false);
    doc.text(catShort, centerX - catW / 2, baseLineY - 10, {
      size: 6.0,
      color: [0.35, 0.35, 0.35],
    });
  });

  doc.moveY(chartBoxH + 14);

  // ── 5. Section 1: Leave Entries Table ──
  const drawEntriesHeader = () => {
    const h = 17;
    const top = doc.cursorY;
    doc.rectFill(MARGIN_X, top - h, CONTENT_W, h, [0, 0, 0]);
    const hdrOpts = { size: 5.9, bold: true, color: [1, 1, 1] as const, charSpace: 0.94 };
    const textY = top - 11.5;
    doc.text('PERSON', MARGIN_X + 6, textY, hdrOpts);
    doc.text('COMPANY', MARGIN_X + 116, textY, hdrOpts);
    doc.text('TYPE', MARGIN_X + 204, textY, hdrOpts);
    doc.text('PERIOD', MARGIN_X + 276, textY, hdrOpts);
    doc.textRight('DAYS', MARGIN_X + 414, textY, hdrOpts);
    doc.text('STATUS', MARGIN_X + 426, textY, hdrOpts);
    doc.moveY(h);
  };

  doc.ensureSpace(46);
  doc.text('1. LEAVE ENTRIES FOR THE MONTH', MARGIN_X, doc.cursorY - 9, {
    size: 10.8,
    bold: true,
    color: [0, 0, 0],
  });
  doc.moveY(15);
  drawEntriesHeader();

  if (entries.length === 0) {
    doc.rectFill(MARGIN_X, doc.cursorY - 22, CONTENT_W, 22, [0.965, 0.965, 0.965]);
    doc.text(`No leave entries recorded for ${monthLabel}.`, MARGIN_X + 6, doc.cursorY - 14, {
      size: 7.4,
      color: [0.451, 0.451, 0.451],
    });
    doc.line(MARGIN_X, doc.cursorY - 22, RIGHT_X, doc.cursorY - 22, 0.5, [0.863, 0.863, 0.863]);
    doc.moveY(22);
  } else {
    entries.forEach((e, idx) => {
      const days = overlapDaysInMonth(e, firstOfMonth, lastOfMonth);
      const noteLines = e.note
        ? wrapTextPt(`Note: ${e.note}`, CONTENT_W - 14, 6.6, false)
        : [];
      const rowH = 18 + (noteLines.length > 0 ? noteLines.length * 9 + 4 : 0);

      if (doc.ensureSpace(rowH)) {
        drawEntriesHeader();
      }

      const rowTop = doc.cursorY;
      const rowBot = rowTop - rowH;
      if (idx % 2 === 1) {
        doc.rectFill(MARGIN_X, rowBot, CONTENT_W, rowH, [0.965, 0.965, 0.965]);
      }

      const yLine = rowTop - 12;
      doc.text(fitSingleLine(e.personName, 102, 7.2, true), MARGIN_X + 6, yLine, {
        size: 7.2,
        bold: true,
        color: [0, 0, 0],
      });
      doc.text(fitSingleLine(formatCompactCompany(e.companies), 82, 7.2), MARGIN_X + 116, yLine, {
        size: 7.2,
      });
      doc.text(fitSingleLine(e.leaveType, 66, 7.2), MARGIN_X + 204, yLine, {
        size: 7.2,
      });
      doc.text(
        fitSingleLine(formatDateSpan(e.startDate, e.endDate), 102, 7.2),
        MARGIN_X + 276,
        yLine,
        { size: 7.2 },
      );
      doc.textRight(String(days), MARGIN_X + 414, yLine, {
        size: 7.2,
        bold: true,
        color: [0, 0, 0],
      });
      doc.text(
        fitSingleLine(e.status.toUpperCase(), 62, 6.4, true, 0.5),
        MARGIN_X + 426,
        yLine,
        {
          size: 6.4,
          bold: true,
          color: e.status === 'Approved' ? [0, 0, 0] : [0.4, 0.4, 0.4],
          charSpace: 0.5,
        },
      );

      if (noteLines.length > 0) {
        let ny = rowTop - 22;
        for (const nl of noteLines) {
          doc.text(nl, MARGIN_X + 6, ny, { size: 6.6, color: [0.451, 0.451, 0.451] });
          ny -= 9;
        }
      }
      doc.line(MARGIN_X, rowBot, RIGHT_X, rowBot, 0.5, [0.863, 0.863, 0.863]);
      doc.moveY(rowH);
    });
  }

  doc.moveY(14);

  // ── 6. Section 2: Day-by-Day Out-of-Office Schedule Table ──
  const drawCalendarHeader = () => {
    const h = 17;
    const top = doc.cursorY;
    doc.rectFill(MARGIN_X, top - h, CONTENT_W, h, [0, 0, 0]);
    const hdrOpts = { size: 5.9, bold: true, color: [1, 1, 1] as const, charSpace: 0.94 };
    const textY = top - 11.5;
    doc.text('DATE', MARGIN_X + 6, textY, hdrOpts);
    doc.text('DAY', MARGIN_X + 82, textY, hdrOpts);
    doc.textRight('OUT', MARGIN_X + 148, textY, hdrOpts);
    doc.text('TEAM MEMBERS ON LEAVE', MARGIN_X + 162, textY, hdrOpts);
    doc.moveY(h);
  };

  doc.ensureSpace(46);
  doc.text(`2. DAY-BY-DAY OUT OF OFFICE SCHEDULE (${monthLabel.toUpperCase()})`, MARGIN_X, doc.cursorY - 9, {
    size: 10.8,
    bold: true,
    color: [0, 0, 0],
  });
  doc.moveY(15);
  drawCalendarHeader();

  if (dayOutRows.length === 0) {
    doc.rectFill(MARGIN_X, doc.cursorY - 22, CONTENT_W, 22, [0.965, 0.965, 0.965]);
    doc.text(
      'All scheduled team members are available across all days in this month.',
      MARGIN_X + 6,
      doc.cursorY - 14,
      { size: 7.4, color: [0.451, 0.451, 0.451] },
    );
    doc.line(MARGIN_X, doc.cursorY - 22, RIGHT_X, doc.cursorY - 22, 0.5, [0.863, 0.863, 0.863]);
    doc.moveY(22);
  } else {
    dayOutRows.forEach((d, idx) => {
      const whoText = d.outList
        .map((e) => `${e.personName} (${e.leaveType}${e.status !== 'Approved' ? `: ${e.status}` : ''})`)
        .join(', ');
      const whoLines = wrapTextPt(whoText, CONTENT_W - 168, 7.2, false);
      const rowH = Math.max(18, 8 + whoLines.length * 10 + 4);

      if (doc.ensureSpace(rowH)) {
        drawCalendarHeader();
      }

      const rowTop = doc.cursorY;
      const rowBot = rowTop - rowH;
      if (idx % 2 === 1) {
        doc.rectFill(MARGIN_X, rowBot, CONTENT_W, rowH, [0.965, 0.965, 0.965]);
      }

      const yFirst = rowTop - 12;
      doc.text(d.iso, MARGIN_X + 6, yFirst, { size: 7.2, bold: true, color: [0, 0, 0] });
      doc.text(d.dow, MARGIN_X + 82, yFirst, { size: 7.2, color: [0.35, 0.35, 0.35] });
      doc.textRight(String(d.outList.length), MARGIN_X + 148, yFirst, {
        size: 7.2,
        bold: true,
        color: [0, 0, 0],
      });

      let wy = yFirst;
      for (const wl of whoLines) {
        doc.text(wl, MARGIN_X + 162, wy, { size: 7.2 });
        wy -= 10;
      }

      doc.line(MARGIN_X, rowBot, RIGHT_X, rowBot, 0.5, [0.863, 0.863, 0.863]);
      doc.moveY(rowH);
    });
  }

  doc.moveY(14);

  // ── 7. Closing Section: Next Actions ──
  const actions = [
    pendingCount > 0
      ? `Review and approve or reject the ${pendingCount} pending leave ${pendingCount === 1 ? 'entry' : 'entries'} in Project Pulse (?tab=leave) so Slack reminder pauses match final plans.`
      : 'Confirm any unscheduled absences or public holidays in Project Pulse (?tab=leave) ahead of next month.',
    peakAbsence > 1
      ? `Coordinate task deadlines around the peak absence day (${peakAbsence} team members out) across FCB Academy UAE, Esqyre, and Fractur.`
      : 'Keep task handovers updated in Slack before scheduled leave dates begin.',
  ];
  const wrappedActions = actions.map((a) => wrapTextPt(a, CONTENT_W - 14, 8.2, false));
  const neededActionH =
    18 + wrappedActions.reduce((s, lines) => s + lines.length * 11.5 + 5, 0);
  doc.ensureSpace(neededActionH);

  doc.text('NEXT ACTIONS FOR MANAGERS', MARGIN_X, doc.cursorY - 6, {
    size: 6.4,
    bold: true,
    color: [0.451, 0.451, 0.451],
    charSpace: 1.66,
  });
  doc.moveY(14);

  for (const lines of wrappedActions) {
    // Crisp 5pt x 0.9pt black dash matching ESQYRE bullet style
    doc.rectFill(MARGIN_X, doc.cursorY - 4.0, 5, 0.9, [0, 0, 0]);
    for (const line of lines) {
      doc.text(line, MARGIN_X + 12, doc.cursorY - 6.8, { size: 8.2 });
      doc.moveY(11.5);
    }
    doc.moveY(3.5);
  }

  // Finalize pages with page numbering footer & assemble PDF 1.4 binary
  const finalizedStreams = doc.finalizePages();
  const objects: string[] = [];
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);

  const pageObjIds: number[] = [];
  const nextBaseId = 5;
  for (let i = 0; i < finalizedStreams.length; i += 1) {
    pageObjIds.push(nextBaseId + i * 2);
  }
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${finalizedStreams.length} >>\nendobj\n`,
  );
  objects.push(
    `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`,
  );
  objects.push(
    `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`,
  );

  for (let i = 0; i < finalizedStreams.length; i += 1) {
    const pageId = nextBaseId + i * 2;
    const contentId = pageId + 1;
    const contentStr = finalizedStreams[i]!;
    const contentLen = Buffer.byteLength(contentStr, 'latin1');
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(3)} ${PAGE_H.toFixed(3)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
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
