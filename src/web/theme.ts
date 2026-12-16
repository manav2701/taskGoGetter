/**
 * Raw Form Brutalist Poster design system for Project Pulse:
 * - Palette: #E4E2DD (Base), #D9D6D0 (Campaign), #1E1E1E (Primary), #DB4A2B (Accent Red), #F8A348 (Warm Orange), #FF89A9 (Soft Pink)
 * - Typography: Clash Display (700, tight -0.05em tracking) + Satoshi (400-500-700)
 * - Blurred pulsing radial blobs, zero-radius rectangular hover-slide CTAs, #DB4A2B scrollbar
 */

export function escapeHtml(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#1E1E1E"/><rect x="6" y="6" width="20" height="8" fill="#DB4A2B"/><rect x="6" y="18" width="12" height="8" fill="#E4E2DD"/></svg>`;

export const FONTS_HEAD = `<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="alternate icon" href="/favicon.ico">
<link rel="preconnect" href="https://api.fontshare.com">
<link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=clash-display@600,700&f[]=satoshi@400,500,700&display=swap">`;

const ICON_PATHS: Record<string, string> = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  calendar:
    '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  leave:
    '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="m9.5 14 5 5M14.5 14l-5 5"/>',
  tasks:
    '<path d="m3.5 6 1.5 1.5L8 4.5M3.5 12.5 5 14l3-3M3.5 19 5 20.5l3-3M11.5 6h9M11.5 12.5h9M11.5 19h9"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  columns: '<rect x="3" y="4" width="5" height="16"/><rect x="10" y="4" width="5" height="11"/><rect x="17" y="4" width="4" height="14"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M5 20c0-3.5 3.1-6 7-6s7 2.5 7 6"/>',
  building: '<rect x="4" y="3" width="16" height="18"/><path d="M9 21v-4h6v4M8 7h2M14 7h2M8 11h2M14 11h2"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  repeat:
    '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  review: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.2 9.6"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  audit: '<path d="M6 3h8.5L19 7.5V21H6z"/><path d="M14 3v5h5M9.5 13h6M9.5 17h6"/>',
  people:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17.5" cy="9" r="2.5"/><path d="M17 14.2c2.8.3 4.5 2.2 4.5 5.3"/>',
  connect:
    '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  health: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  ai: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  alert: '<path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
};

export function icon(name: string, size = 18): string {
  const body = ICON_PATHS[name] ?? '';
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** Raw Form geometric Swiss mark in #1E1E1E + #DB4A2B. */
export const BRAND_MARK = `<span class="brand-box" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect width="16" height="16" fill="#1E1E1E"/><rect x="3" y="3" width="10" height="4" fill="#DB4A2B"/><rect x="3" y="9" width="6" height="4" fill="#E4E2DD"/></svg></span>`;

export function formatPersonName(name: string | null | undefined): string {
  const clean = (name ?? '').trim();
  if (!clean) return '';
  return clean
    .split(/\s+/)
    .map((word) => {
      if (!word) return word;
      const first = word[0]!;
      return first >= 'a' && first <= 'z' ? first.toUpperCase() + word.slice(1) : word;
    })
    .join(' ');
}

export function summarizeDashboardRole(
  roleTitle?: string | null,
  department?: string | null,
): string {
  const raw = (roleTitle ?? '').trim().replace(/\s+/g, ' ');
  if (raw) {
    const lower = raw.toLowerCase();
    if (lower.includes('daily operational') && lower.includes('process')) {
      return 'Daily Operations & Process Support';
    }
    if (lower.includes('marketing, partnerships') && lower.includes('revenue growth')) {
      return 'Director of Growth & Partnerships';
    }
    if (lower.includes('kit inventory') && lower.includes('player management')) {
      return 'Academy Operations & Player Management';
    }
    if (lower.includes('public relations') && lower.includes('corporate communications')) {
      return 'PR & Corporate Communications Lead';
    }
    const words = raw.split(/\s+/);
    if (words.length <= 6) return raw;
    const firstClause = raw.split(/[.;|]/)[0]?.trim() || raw;
    const clauseWords = firstClause.split(/\s+/);
    const trimmed = (clauseWords.length <= 6 ? clauseWords : clauseWords.slice(0, 6)).join(' ');
    return trimmed.replace(/[\s,&/\-]+$/g, '').replace(/\b(and|of|the|in|for|across|with|to)$/i, '').trim() || words.slice(0, 5).join(' ');
  }
  const dept = (department ?? '').trim();
  if (dept) {
    const deptWords = dept.split(/\s+/);
    return deptWords.length <= 6 ? dept : deptWords.slice(0, 5).join(' ');
  }
  return 'Team Member';
}

export function avatar(name: string, _id = '', avatarUrl?: string | null): string {
  const formatted = formatPersonName(name);
  const safeSrc =
    typeof avatarUrl === 'string' && /^https:\/\//i.test(avatarUrl) ? avatarUrl : null;
  if (safeSrc) {
    return `<img class="avatar-img" src="${escapeHtml(safeSrc)}" alt="${escapeHtml(formatted)}">`;
  }
  const label = formatted || '?';
  const initials = label
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase();
  return `<span class="avatar" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

export function companySlug(company: string | null | undefined): string {
  const s = (company ?? '').toLowerCase();
  if (s.includes('fcb')) return 'fcb';
  if (s.includes('esqyre') || s.includes('esquire')) return 'esqyre';
  if (s.includes('fractur') || s.includes('fracture')) return 'fractur';
  return 'none';
}

export function companyBadge(company: string | null | undefined): string {
  if (!company) return '';
  const slug = companySlug(company);
  return `<span class="co-pill co-${slug}">${escapeHtml(company)}</span>`;
}

export function priorityBadge(priority: string | null | undefined): string {
  const p = (priority ?? 'normal').toLowerCase();
  if (p === 'urgent') return '<span class="pill pill-red">Urgent</span>';
  if (p === 'high') return '<span class="pill pill-amber">High</span>';
  if (p === 'low') return '<span class="pill pill-gray">Low</span>';
  return '<span class="pill pill-blue">Normal</span>';
}

export function scoreBadge(score?: number | null, confidence?: number | null): string {
  const n =
    typeof score === 'number' && Number.isFinite(score)
      ? Math.min(100, Math.max(0, Math.round(score)))
      : typeof confidence === 'number' && Number.isFinite(confidence)
        ? Math.min(100, Math.max(0, Math.round(confidence * 100)))
        : null;
  if (n === null) return '';
  const cls = n >= 80 ? 'pill-green' : n >= 50 ? 'pill-amber' : 'pill-red';
  return `<span class="pill ${cls}">Score ${n}/100</span>`;
}

function dayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return dayNumber(toIso) - dayNumber(fromIso);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function shortDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1] ?? ''}`;
}

export function longDate(iso: string): string {
  const weekday = WEEKDAYS[(((dayNumber(iso) + 4) % 7) + 7) % 7] ?? '';
  return `${weekday} ${shortDate(iso)}`;
}

export function dueLabel(
  dueDate: string | null,
  todayIso: string,
): { text: string; tone: 'overdue' | 'soon' | 'later' | 'none' } {
  if (!dueDate) return { text: 'No date', tone: 'none' };
  const diff = daysBetween(todayIso, dueDate);
  if (diff < 0) {
    const n = -diff;
    return { text: `${n} day${n === 1 ? '' : 's'} overdue`, tone: 'overdue' };
  }
  if (diff === 0) return { text: 'Due today', tone: 'soon' };
  if (diff === 1) return { text: 'Due tomorrow', tone: 'soon' };
  if (diff <= 7) return { text: `Due in ${diff} days`, tone: 'soon' };
  return { text: `Due ${shortDate(dueDate)}`, tone: 'later' };
}

export function timeAgo(date: Date, now: Date): string {
  const sec = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export const WORKLET_JS = `
class PulseCap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      const pcm = new Int16Array(ch.length);
      let peak = 0;
      for (let i = 0; i < ch.length; i++) {
        const s = Math.max(-1, Math.min(1, ch[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        const a = s < 0 ? -s : s;
        if (a > peak) peak = a;
      }
      this.port.postMessage({ pcm, peak }, [pcm.buffer]);
    }
    return true;
  }
}
registerProcessor('pulse-cap', PulseCap);
`;

export const CSS = String.raw`
:root{
  --base:#E4E2DD;
  --campaign:#D9D6D0;
  --surface:#ECEAE5;
  --white:#FFFFFF;
  --ink:#1E1E1E;
  --muted:#444444;
  --red:#DB4A2B;
  --orange:#F8A348;
  --pink:#FF89A9;
  --line:rgba(30,30,30,0.2);
  --line-strong:rgba(30,30,30,0.45);
  --head:"Clash Display","Inter",system-ui,sans-serif;
  --font:"Satoshi","Inter",system-ui,sans-serif;
  --mono:ui-monospace,"Cascadia Mono","SF Mono",Consolas,monospace;
  --rise:cubic-bezier(0.16,1,0.3,1);
}
*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:#DB4A2B #E4E2DD}
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-track{background:#E4E2DD}
::-webkit-scrollbar-thumb{background:#DB4A2B}
::-webkit-scrollbar-thumb:hover{background:#1E1E1E}
::selection{background:#DB4A2B;color:#FFFFFF}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{
  margin:0;position:relative;overflow-x:hidden;
  background:var(--base);color:var(--ink);
  font:400 15px/1.55 var(--font);
  -webkit-font-smoothing:antialiased;
}
a{color:var(--ink);text-decoration:underline;text-underline-offset:4px;font-weight:500;transition:color .2s ease}
a:hover{color:var(--red)}
:focus-visible{outline:2px solid var(--red);outline-offset:3px}
.skip{position:absolute;left:-999px;top:8px;background:var(--ink);color:var(--base);padding:8px 14px;z-index:100;text-decoration:none}
.skip:focus{left:8px}
.icon{flex:none;vertical-align:middle}
code{font:12.5px var(--mono);background:var(--campaign);border:1px solid var(--line);padding:1px 6px;color:var(--ink)}
pre.codebox{font:12.5px/1.55 var(--mono);background:var(--ink);color:var(--base);padding:16px 18px;border:1px solid var(--ink);overflow-x:auto;margin:8px 0 0}
h1,h2,h3,.rf-display{margin:0;font-family:var(--head);font-weight:700;letter-spacing:0.045em;word-spacing:0.24em;line-height:1.04;text-transform:uppercase}
.muted{color:var(--muted)}
.small{font-size:13px}
.num{font-variant-numeric:tabular-nums}

/* Atmospheric Animated Gradient Blobs */
.rf-blobs{position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:0}
.rf-blob{position:absolute;width:60vw;height:60vw;border-radius:50%;filter:blur(140px);mix-blend-mode:multiply}
.rf-blob-1{top:-18vw;right:-16vw;background:var(--red);animation:blobFloatA 13s ease-in-out infinite alternate}
.rf-blob-2{bottom:-22vw;left:-14vw;background:var(--orange);animation:blobFloatB 15s ease-in-out infinite alternate}
@keyframes blobFloatA{0%{opacity:.22;transform:translate(0,0) scale(1)}100%{opacity:.42;transform:translate(-6vw,5vw) scale(1.08)}}
@keyframes blobFloatB{0%{opacity:.26;transform:translate(0,0) scale(1)}100%{opacity:.46;transform:translate(7vw,-4vw) scale(1.1)}}

.rf-rise{animation:rfRise .8s var(--rise) both}
@keyframes rfRise{from{opacity:0;transform:translateY(22px)}to{opacity:1;transform:translateY(0)}}

/* Minimalist Top Sticky Header + Left Navigation Sidebar */
.topbar{
  position:sticky;top:0;z-index:40;height:60px;
  background:rgba(228,226,221,0.94);backdrop-filter:blur(8px);
  border-bottom:1px solid var(--line);
  display:flex;align-items:center;justify-content:space-between;gap:16px;
  padding:0 24px;
}
.brand{
  display:inline-flex;align-items:center;gap:10px;
  font-family:var(--head);font-weight:700;font-size:19px;letter-spacing:0.055em;word-spacing:0.26em;
  text-transform:uppercase;color:var(--ink);text-decoration:none;flex:none;
}
.brand:hover{color:var(--red)}
.brand-box{display:inline-grid;place-items:center;width:28px;height:28px;flex:none}
.top-actions{display:flex;align-items:center;gap:10px;flex:none}

.app{
  position:relative;z-index:1;
  display:grid;grid-template-columns:228px minmax(0,1fr);
  min-height:calc(100vh - 60px);
}
.side{
  position:sticky;top:60px;height:calc(100vh - 60px);overflow-y:auto;
  background:rgba(217,214,208,0.82);backdrop-filter:blur(8px);
  border-right:1px solid var(--line);
  padding:18px 12px 16px;
  display:flex;flex-direction:column;justify-content:space-between;gap:16px;
}
.side-nav{display:flex;flex-direction:column;gap:16px}
.side-group{display:flex;flex-direction:column;gap:3px}
.side-label{
  padding:0 10px 6px;font:700 10.5px/1 var(--font);letter-spacing:0.16em;
  text-transform:uppercase;color:var(--muted);border-bottom:1px solid var(--line);margin-bottom:4px;
}
.side-link{
  display:flex;align-items:center;gap:9px;padding:9px 10px;
  font:500 12.5px/1.15 var(--font);letter-spacing:0.08em;text-transform:uppercase;
  color:var(--ink);text-decoration:none;border-left:3px solid transparent;
  transition:background-color .18s ease,color .18s ease,border-color .18s ease;
}
.side-link:hover{background:rgba(30,30,30,0.06);color:var(--red);border-left-color:var(--red)}
.side-link[aria-current=page]{background:var(--ink);color:var(--base);font-weight:700;border-left-color:var(--red)}
.side-link .count{margin-left:auto;padding:2px 6px;background:var(--red);color:var(--white);font-size:10px;font-weight:700}
.side-foot{
  border-top:1px solid var(--line);padding:12px 8px 0;
  display:flex;flex-direction:column;gap:5px;font-size:11.5px;color:var(--muted);
}
.mode{display:inline-flex;align-items:center;gap:6px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:10.5px;color:var(--ink)}
.mode .dot{width:8px;height:8px;background:#28a745;display:inline-block}
.mode.dry .dot{background:var(--orange)}

.content{flex:1;min-width:0}
.top{
  display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;
  gap:12px 20px;padding:18px 26px 14px;max-width:1380px;margin:0 auto;
  border-bottom:1px solid var(--line);
}
.top h1{font-size:clamp(30px,3.6vw,46px);line-height:.96;letter-spacing:0.045em;word-spacing:0.22em;color:var(--ink)}
.top p{margin:6px 0 0;color:var(--muted);max-width:620px;font-size:14px}
main{display:flex;flex-direction:column;gap:28px;padding:18px 26px 72px;max-width:1380px;margin:0 auto}

/* Raw Form Category Dividers & Campaign Sections */
.rf-divider{
  padding:32px 24px;margin:0;
  background:radial-gradient(ellipse at 20% 50%,rgba(248,163,72,0.22),transparent 70%);
  border-top:1px solid var(--line);border-bottom:1px solid var(--line);
}
.rf-cat-head{font-size:clamp(26px,4.8vw,56px);line-height:.96;opacity:.92;letter-spacing:0.045em;word-spacing:0.22em}
.rf-campaign{background:var(--campaign);border:1px solid var(--line);padding:24px}
.rf-12col{display:grid;grid-template-columns:1.35fr 1fr;gap:28px;align-items:start}

/* Raw Form Interactive CTA Buttons: 0px radius, left-to-right white slide, #DB4A2B hover text */
.btn{
  position:relative;isolation:isolate;overflow:hidden;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  padding:12px 20px;border:1px solid var(--ink);border-radius:0;
  background:var(--ink);color:var(--base);
  font:700 12px/1.1 var(--font);letter-spacing:.12em;text-transform:uppercase;
  cursor:pointer;text-decoration:none;transition:color .3s ease-out,border-color .3s ease-out;
}
.btn::before{
  content:"";position:absolute;inset:0;background:var(--white);
  transform:translateX(-100%);transition:transform .3s ease-out;z-index:-1;
}
.btn:hover{color:var(--red);border-color:var(--ink);opacity:1}
.btn:hover::before{transform:translateX(0)}
.btn.big{padding:15px 28px;font-size:13px}
.btn.secondary{background:transparent;color:var(--ink);border-color:var(--ink)}
.btn.secondary::before{background:var(--ink)}
.btn.secondary:hover{color:var(--base)}
.btn.yellow,.btn.accent{background:var(--red);color:var(--white);border-color:var(--red)}
.btn.yellow:hover,.btn.accent:hover{color:var(--red);border-color:var(--ink)}
.btn.quiet{background:var(--surface);color:var(--ink);border-color:var(--line-strong)}
.btn.quiet::before{background:var(--ink)}
.btn.quiet:hover{color:var(--white)}
.btn.danger{background:transparent;color:var(--red);border-color:var(--red)}
.btn.danger::before{background:var(--red)}
.btn.danger:hover{color:var(--white)}
.btn.small{padding:8px 14px;font-size:11px;letter-spacing:.1em}
.btn[disabled],.btn[aria-disabled=true]{opacity:.45;cursor:not-allowed}
.btn[disabled]::before{display:none}
.btn.busy{color:transparent!important}
.btn.busy::after{content:"";position:absolute;width:14px;height:14px;border:2px solid rgba(255,255,255,.35);border-top-color:var(--red);border-radius:50%;animation:spin .7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}

.arrow-circle{
  display:inline-grid;place-items:center;width:30px;height:30px;border-radius:50%;
  border:1px solid var(--ink);transition:all .25s ease;flex:none;
}
a:hover .arrow-circle{background:var(--red);border-color:var(--red);color:var(--white)}

/* Editorial Structural Frames (replacing heavy shadows) */
.browser-box,.card{background:var(--surface);border:1px solid var(--line);border-radius:0;min-width:0;display:flex;flex-direction:column}
.card{padding:24px}
.browser-bar{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:11px 18px;background:var(--ink);color:var(--base);border-bottom:1px solid var(--ink);
}
.browser-dots{display:none}
.browser-title{font:700 11px var(--mono);letter-spacing:.12em;color:var(--orange);text-transform:uppercase}
.browser-title.va-title-lg{font:700 17px/1.15 var(--head);letter-spacing:.07em}
.card-sage{background:var(--campaign)}
.card-yellow{background:var(--campaign);border-left:4px solid var(--orange)}
.card-dark{background:var(--ink);color:var(--base)}
.card-dark .muted{color:rgba(228,226,221,.72)}
.card-asym{border-top:2px solid var(--ink)}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;padding-bottom:10px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.card-head h2,.card-head h3{font-size:24px;line-height:.95}
.empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:34px 16px;text-align:center;color:var(--muted)}
.empty strong{color:var(--ink);font-family:var(--head);font-size:20px}

.pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border:1px solid var(--line-strong);border-radius:0;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap;background:transparent;color:var(--ink)}
.pill-green{background:var(--ink);color:var(--base);border-color:var(--ink)}
.pill-amber{background:var(--orange);color:var(--ink);border-color:var(--ink)}
.pill-red{background:var(--red);color:var(--white);border-color:var(--red)}
.pill-blue{background:var(--campaign);color:var(--ink)}
.pill-gray{background:var(--base);color:var(--muted)}

.co-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border:1px solid var(--ink);border-radius:0;font-size:10.5px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;white-space:nowrap}
.co-fcb{background:var(--ink);color:var(--base)}
.co-esqyre,.co-esquire{background:var(--orange);color:var(--ink)}
.co-fractur,.co-fracture{background:var(--red);color:var(--white);border-color:var(--red)}
.co-none{background:transparent;color:var(--ink)}

/* Raw Form 3-Col Company & Profile Grid (16px h-gap, subtle scale, pink hover title shift) */
.bento-3,.rf-card-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:36px 16px}
.bento-card{
  display:flex;flex-direction:column;gap:12px;padding:24px;
  background:var(--surface);border:1px solid var(--line);border-radius:0;
  color:var(--ink);text-decoration:none;transition:border-color .25s ease,transform .35s var(--rise);
}
.bento-card.b-yellow{background:var(--campaign)}
.bento-card.b-dark{background:var(--ink);color:var(--base);border-color:var(--ink)}
.bento-card:hover{border-color:var(--red);transform:translateY(-3px)}
.bento-card:hover .bento-title{color:var(--pink)}
.bento-val{font-family:var(--head);font-size:clamp(38px,4vw,54px);font-weight:700;line-height:.95;letter-spacing:0.01em}

/* Stats / Flow Strip with Swiss Hairline Dividers */
.flow-bar{background:var(--ink);color:var(--base);padding:24px;border:1px solid var(--ink)}
.flow-grid,.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:var(--line)}
.flow-bar .flow-grid{background:rgba(228,226,221,.18)}
.flow-step,.stat{
  display:flex;align-items:center;gap:14px;padding:18px;background:var(--ink);color:var(--base);
  text-decoration:none;transition:background .25s ease;
}
.stat{flex-direction:column;align-items:flex-start;gap:6px;background:var(--surface);color:var(--ink)}
.flow-step:hover{background:#292929;color:var(--orange)}
a.stat:hover{background:var(--campaign);color:var(--red)}
.flow-circle{
  width:46px;height:46px;border-radius:50%;display:grid;place-items:center;
  font-family:var(--head);font-size:19px;font-weight:700;flex:none;
}
.fc-sage{border:1px solid var(--orange);color:var(--orange)}
.fc-yellow{border:1px solid var(--red);color:var(--red)}
.fc-white{border:1px solid var(--pink);color:var(--pink)}
.stat .label{font-size:11.5px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.stat .value{font-family:var(--head);font-size:36px;font-weight:700;line-height:.95}
.stat .sub{font-size:12.5px;color:var(--muted)}
.stat.alert .value{color:var(--red)}

/* Ticker */
.marquee-bar{border-top:1px solid var(--line);border-bottom:1px solid var(--line);overflow:hidden;white-space:nowrap;padding:12px 0;background:var(--campaign)}
.marquee-track{display:inline-flex;gap:34px;font-family:var(--head);font-size:14px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--ink);opacity:.78;animation:marquee 28s linear infinite}
@keyframes marquee{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}

/* People Compact Profile Cards (3-col grid) */
.profile-card{
  display:flex;flex-direction:column;gap:14px;padding:20px;
  background:var(--surface);border:1px solid var(--line);transition:border-color .25s ease;
}
.profile-card:hover{border-color:var(--ink)}
.profile-top{display:flex;gap:14px;align-items:flex-start}
.profile-card .avatar-img,.profile-card .avatar{width:54px;height:54px;transition:transform .35s var(--rise)}
.profile-card:hover .avatar-img,.profile-card:hover .avatar{transform:scale(1.05)}
.profile-name{font-family:var(--head);font-size:20px;line-height:1.04;text-transform:uppercase;letter-spacing:0.035em;word-spacing:0.2em;transition:color .2s ease}
.profile-card:hover .profile-name{color:var(--red)}
.profile-meta{font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-top:4px}
.profile-more{border-top:1px solid var(--line);padding-top:10px;margin-top:auto}
.profile-more summary{cursor:pointer;font-size:11.5px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--ink);list-style:none}
.profile-more summary::-webkit-details-marker{display:none}
.profile-more[open] summary{color:var(--red);margin-bottom:10px}

.avatar{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:0;border:1px solid var(--ink);background:var(--campaign);color:var(--ink);font:700 11px/1 var(--font);flex:none}
.avatar-img{width:34px;height:34px;object-fit:cover;border-radius:0;border:1px solid var(--ink);flex:none;background:var(--campaign)}
.profile-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
.who{display:inline-flex;align-items:center;gap:9px;min-width:0}

.notice{display:flex;align-items:flex-start;gap:10px;padding:13px 16px;border:1px solid var(--ink);border-radius:0;font-weight:500}
.notice.ok{background:var(--campaign);color:var(--ink);border-left:4px solid var(--ink)}
.notice.warn{background:rgba(248,163,72,.24);color:var(--ink);border-left:4px solid var(--orange)}
.notice.err{background:var(--red);color:var(--white);border-color:var(--red)}
.cols{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);gap:20px;align-items:stretch}
.chips{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.chip{
  display:inline-flex;align-items:center;gap:6px;
  padding:7px 14px;border-radius:0;border:1px solid var(--line-strong);
  background:transparent;color:var(--ink);font:700 11.5px/1 var(--font);
  letter-spacing:.1em;text-transform:uppercase;text-decoration:none;transition:all .2s ease;
}
.chip:hover{background:var(--ink);color:var(--base);border-color:var(--ink)}
.chip[aria-current=true]{background:var(--red);color:var(--white);border-color:var(--red)}
.toolbar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}

/* Tables */
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th{padding:11px 12px;text-align:left;font:700 11px/1 var(--font);letter-spacing:.14em;text-transform:uppercase;color:var(--muted);background:var(--campaign);border-bottom:1px solid var(--ink);white-space:nowrap}
td{padding:13px 12px;border-bottom:1px solid var(--line);vertical-align:top}
tbody tr{background:transparent;transition:background .15s ease}
tbody tr:hover{background:var(--campaign)}
tr.row-overdue td:first-child{border-left:3px solid var(--red)}
td .title{font-weight:700;color:var(--ink)}
td .sub{color:var(--muted);font-size:12.5px;margin-top:4px}
.tone-overdue{color:var(--white);background:var(--red);padding:2px 7px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;display:inline-block}
.tone-soon{font-weight:700;color:var(--ink)}
.tone-later,.tone-none{color:var(--muted)}

/* Forms */
label.f{display:flex;flex-direction:column;gap:6px;font:700 11px/1 var(--font);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
input[type=text],input[type=email],input[type=url],input[type=date],input[type=number],input[type=password],select,textarea{
  width:100%;padding:10px 12px;border:1px solid var(--line-strong);border-radius:0;
  background:var(--base);color:var(--ink);font:400 14.5px/1.4 var(--font);transition:border-color .2s ease;
}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--red);background:var(--white)}
textarea{resize:vertical;min-height:74px}
.hint{font-size:12.5px;font-weight:400;color:var(--muted);text-transform:none;letter-spacing:0}
.hint.warn{color:var(--red);font-weight:700}
.inline-form{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.inline-form input,.inline-form select{width:auto}
.filter-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;margin-bottom:14px}
.filter-bar label.f{width:auto;min-width:140px}
.checks-row{display:flex;flex-wrap:wrap;gap:10px}
.chk{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:500;cursor:pointer}
.chk input{width:15px;height:15px;accent-color:var(--red)}

/* Composer (sized cleanly so both Voice & Composer fit inside 100% desktop fold) */
.composer form{display:flex;flex-direction:column;flex:1}
.composer-top{padding:14px 18px 8px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
.composer-top h2{font-size:clamp(24px,2.5vw,34px);line-height:1;letter-spacing:0.045em;word-spacing:0.22em}
.composer-top p{margin:6px 0 0;color:var(--muted);font-size:13.5px;line-height:1.4}
.composer textarea{border:1px solid var(--line-strong);margin:0 18px 10px;width:calc(100% - 36px);padding:10px 12px;min-height:80px;max-height:220px;font-size:14.5px}
.composer-opts{display:flex;flex-wrap:wrap;gap:8px;padding:0 18px 10px;align-items:center}
.composer-opts select{width:auto;padding:7px 10px;font-size:12.5px}
.composer-bar{margin-top:auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 18px;border-top:1px solid var(--line);background:var(--campaign)}
.rec-status{font-size:12px;font-weight:500;color:var(--muted)}
.examples{display:flex;flex-wrap:wrap;gap:8px;padding:0 18px 10px}
.example{padding:6px 12px;border-radius:0;border:1px solid var(--line-strong);background:transparent;color:var(--ink);font:700 11px/1 var(--font);letter-spacing:.08em;text-transform:uppercase;cursor:pointer;transition:all .2s ease}
.example:hover{background:var(--ink);color:var(--base);border-color:var(--ink)}

/* Plan Review */
.plan-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;align-items:flex-start;margin-bottom:6px}
.plan-list{list-style:none;margin:16px 0 0;padding:0;display:flex;flex-direction:column;gap:16px;counter-reset:row}
.plan-row{position:relative;display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:14px;padding:18px;border:1px solid var(--line);border-radius:0;background:var(--base);counter-increment:row}
.plan-row::before{content:counter(row);display:grid;place-items:center;width:30px;height:30px;margin-top:20px;background:var(--ink);color:var(--base);font-family:var(--head);font-weight:700;font-size:14px}
.plan-row.is-skipped{opacity:.45;counter-increment:none}
.plan-row.is-skipped::before{content:"–";background:var(--red)}
.plan-fields{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}
.plan-fields .title-f,.plan-fields .wide{grid-column:1/-1}
.plan-fields .col-3{grid-column:span 3}
.plan-fields .col-2{grid-column:span 2}
.plan-row .remove{align-self:start;margin-top:22px}
.plan-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-top:20px;padding-top:18px;border-top:1px solid var(--line)}
.plan-actions .group{display:flex;gap:10px;flex-wrap:wrap}
.request-box{margin:10px 0 0;padding:12px 14px;background:var(--campaign);border:1px solid var(--line);white-space:pre-wrap;font-size:13.5px}

/* Calendar UI */
.cal-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.cal-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));border-top:1px solid var(--ink);border-left:1px solid var(--ink);background:var(--surface)}
.cal-dow{padding:10px;font:700 11px/1 var(--font);letter-spacing:.14em;text-transform:uppercase;color:var(--base);background:var(--ink);border-right:1px solid rgba(255,255,255,.15);border-bottom:1px solid var(--ink);text-align:center}
.cal-day{min-height:132px;padding:8px;border-right:1px solid var(--line);border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:6px;background:var(--surface)}
.cal-day.is-weekend{background:var(--campaign)}
.cal-day.is-out{opacity:.55}
.cal-day.is-today{background:rgba(248,163,72,.22);border-bottom:2px solid var(--red)}
.cal-day-top{display:flex;align-items:center;justify-content:space-between;gap:4px;font-family:var(--head);font-size:14px;font-weight:700}
.cal-add{font-size:12px;font-weight:700;padding:2px 8px;border:1px solid var(--line-strong);background:transparent;cursor:pointer;color:var(--ink)}
.cal-add:hover{background:var(--ink);color:var(--base)}
.cal-chip{display:flex;flex-direction:column;gap:2px;padding:6px 8px;font-size:12px;border:1px solid var(--line);background:var(--base);color:var(--ink);text-align:left;cursor:pointer;text-decoration:none;transition:border-color .15s ease}
.cal-chip:hover{border-color:var(--red)}
.cal-chip.co-fcb{border-left:3px solid var(--ink)}
.cal-chip.co-esqyre,.cal-chip.co-esquire{border-left:3px solid var(--orange);background:rgba(248,163,72,.16)}
.cal-chip.co-fractur,.cal-chip.co-fracture{background:var(--ink);color:var(--base);border-left:3px solid var(--red)}
.cal-chip.co-fractur .cal-chip-meta,.cal-chip.co-fracture .cal-chip-meta{color:var(--orange)}
.cal-chip.is-overdue{border-color:var(--red)}
.cal-chip.is-done{opacity:.5;text-decoration:line-through}
.cal-chip-title{font-weight:700;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cal-chip-meta{font-size:10.5px;color:var(--muted);display:flex;justify-content:space-between;gap:4px;font-weight:500}

/* Kanban */
.kanban{display:grid;grid-template-columns:repeat(5,minmax(230px,1fr));gap:14px;overflow-x:auto;padding-bottom:8px}
.kanban-col{background:var(--campaign);border:1px solid var(--line);padding:12px;display:flex;flex-direction:column;gap:10px;min-height:280px}
.kanban-col-head{display:flex;align-items:center;justify-content:space-between;font-family:var(--head);font-size:15px;font-weight:700;padding:4px 0 8px;border-bottom:1px solid var(--ink)}
.kanban-card{background:var(--surface);border:1px solid var(--line);padding:12px;display:flex;flex-direction:column;gap:7px;cursor:pointer;text-decoration:none;color:var(--ink);transition:border-color .18s ease}
.kanban-card:hover{border-color:var(--red)}
.kanban-card.is-overdue{border-left:3px solid var(--red)}
.kanban-card-title{font-weight:700;font-size:13.5px;line-height:1.3}
.kanban-card-meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between;font-size:11.5px;color:var(--muted);font-weight:500}

/* Dialog */
dialog.task-dialog{border:1px solid var(--ink);border-radius:0;padding:0;width:min(780px,95vw);max-height:90vh;background:var(--surface);color:var(--ink)}
dialog.task-dialog::backdrop{background:rgba(30,30,30,.72);backdrop-filter:blur(4px)}
.dlg-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;background:var(--ink);color:var(--base);border-bottom:1px solid var(--ink);position:sticky;top:0;z-index:2}
.dlg-body{padding:22px;display:flex;flex-direction:column;gap:18px;overflow-y:auto}
.dlg-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.subtask-item{display:flex;align-items:center;gap:9px;padding:8px 10px;background:var(--base);border:1px solid var(--line)}
.subtask-item.done span{text-decoration:line-through;color:var(--muted)}
.comment-item{padding:10px 12px;background:var(--base);border:1px solid var(--line);font-size:13.5px}

/* Lists & Review */
.rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.rows li{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 4px;border-bottom:1px solid var(--line)}
.rows li:last-child{border-bottom:none}
.rows .main{min-width:0;display:flex;flex-direction:column;gap:4px}
.rows .main .title{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rows .meta{flex:none;text-align:right;font-size:13px}
.evidence{display:grid;gap:10px;margin:14px 0}
.evidence dt{font:700 11px/1 var(--font);letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin-bottom:3px}
.evidence dd{margin:0}
.proof-preview-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;margin-top:8px}
.proof-preview-card{border:1px solid var(--line-strong);background:var(--base);padding:12px;display:flex;flex-direction:column;gap:10px}
.proof-preview-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:13px;font-weight:700}
.proof-img{display:block;max-width:100%;max-height:400px;object-fit:contain;border:1px solid var(--line);background:#fff}
.proof-frame{width:100%;height:420px;border:1px solid var(--ink);background:#fff}
.proof-note-box{padding:10px 12px;background:var(--surface);border-left:3px solid var(--orange);white-space:pre-wrap;font-size:13.5px;line-height:1.45}
.review-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding-top:14px;border-top:1px solid var(--line)}
.review-actions .inline-form{flex:1;min-width:260px}
.review-actions .inline-form input{flex:1;min-width:180px}
.settings{display:grid;gap:16px;max-width:760px}

/* Main Voice Agent Studio + Animated Mascot SVG Face */
.va-studio-body{padding:16px 18px;display:grid;grid-template-columns:176px minmax(0,1fr);gap:16px;align-items:stretch;flex:1}
.va-left{display:flex;flex-direction:column;align-items:center;gap:8px}
.va-stage{
  position:relative;width:164px;height:164px;padding:0;
  border:1px solid var(--ink);border-radius:0;background:#f7f5ef;
  cursor:pointer;overflow:hidden;transition:border-color .2s ease,background-color .2s ease;
  --va-talk:0;
}
.va-stage:hover{border-color:var(--red)}
.va-stage[data-mood=listening]{background:var(--campaign);border-color:var(--ink)}
.va-stage[data-mood=speaking]{background:var(--orange);border-color:var(--red)}
.va-stage[data-mood=happy]{background:var(--pink);border-color:var(--ink)}
.va-stage[data-mood=error]{background:rgba(219,74,43,.2);border-color:var(--red)}
.va-stage:disabled{opacity:.7;cursor:wait}
.va-bun-svg{display:block;width:100%;height:100%}
.va-bun-rig{transform-origin:210px 210px;transition:transform .22s var(--rise)}
[data-avatar-face-feature^="eye-"]{transform-box:fill-box;transform-origin:center center;transition:transform .16s ease}
[data-avatar-compiled-surface-marking^="mouth-"]{transform-box:fill-box;transform-origin:center center;transition:transform .07s linear}
[data-avatar-compiled-surface-marking^="blush-"]{transform-box:fill-box;transform-origin:center center;transition:transform .2s ease,fill-opacity .2s ease}

.va-stage[data-mood=idle] .va-bun-rig{animation:bunIdle 3.8s ease-in-out infinite}
.va-stage[data-mood=idle] [data-avatar-face-feature^="eye-"]{animation:bunBlink 4.6s ease-in-out infinite}
.va-stage[data-mood=connecting] .va-bun-rig{animation:bunTilt 1.1s ease-in-out infinite}
.va-stage[data-mood=connecting] [data-avatar-face-feature^="eye-"]{transform:scale(1.12)}
.va-stage[data-mood=listening] .va-bun-rig{animation:bunListen 2s ease-in-out infinite}
.va-stage[data-mood=listening] [data-avatar-face-feature^="eye-"]{transform:scale(1.1);animation:bunBlink 5s ease-in-out infinite}
.va-stage[data-mood=listening] [data-avatar-compiled-surface-marking^="blush-"]{transform:scale(1.12);fill-opacity:1}
.va-stage[data-mood=thinking] .va-bun-rig{transform:rotate(-5deg) translateY(-4px);animation:bunTilt 1.8s ease-in-out infinite}
.va-stage[data-mood=thinking] [data-avatar-face-feature^="eye-"]{transform:translate(4px,-4px) scaleY(.75)}
.va-stage[data-mood=speaking] .va-bun-rig{animation:bunTalk .55s ease-in-out infinite}
.va-stage[data-mood=speaking] [data-avatar-compiled-surface-marking="mouth-outline"],
.va-stage[data-mood=speaking] [data-avatar-compiled-surface-marking="mouth-inner"]{
  transform:scaleY(calc(1 + var(--va-talk) * 1.45)) scaleX(calc(1 + var(--va-talk) * 0.16));
}
.va-stage[data-mood=speaking] [data-avatar-face-feature^="eye-"]{transform:scale(1.06)}
.va-stage[data-mood=speaking] [data-avatar-compiled-surface-marking^="blush-"]{transform:scale(1.18);fill-opacity:1}
.va-stage[data-mood=happy] .va-bun-rig{animation:bunHappy .65s var(--rise) 2}
.va-stage[data-mood=happy] [data-avatar-face-feature^="eye-"]{transform:scaleY(.38) scaleX(1.18)}
.va-stage[data-mood=happy] [data-avatar-compiled-surface-marking^="blush-"]{transform:scale(1.22);fill-opacity:1}
.va-stage[data-mood=error] .va-bun-rig{transform:rotate(5deg) translateY(3px)}
.va-stage[data-mood=error] [data-avatar-face-feature^="eye-"]{transform:scaleY(.45) scaleX(.9)}

@keyframes bunIdle{0%,100%{transform:translateY(0) rotate(0deg)}50%{transform:translateY(-4px) rotate(.8deg)}}
@keyframes bunTilt{0%,100%{transform:rotate(-4deg) translateY(-2px)}50%{transform:rotate(4deg) translateY(-2px)}}
@keyframes bunListen{0%,100%{transform:translateY(-2px) scale(1.01)}50%{transform:translateY(-6px) scale(1.02)}}
@keyframes bunTalk{0%,100%{transform:translateY(0) rotate(-1deg)}50%{transform:translateY(-7px) rotate(1.5deg)}}
@keyframes bunHappy{0%,100%{transform:translateY(0) scale(1)}40%{transform:translateY(-12px) scale(1.05)}}
@keyframes bunBlink{0%,92%,100%{transform:scaleY(1)}96%{transform:scaleY(.08)}}

.va-right{display:flex;flex-direction:column;gap:10px;min-width:0}
.va-status-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.va-log{flex:1;min-height:112px;max-height:165px;overflow-y:auto;padding:10px 12px;border:1px solid var(--line);display:flex;flex-direction:column;gap:8px;background:var(--base)}
.va-msg{margin:0;padding:8px 11px;border:1px solid var(--line);font-size:13.5px;line-height:1.4;max-width:92%}
.va-msg.you{align-self:flex-end;background:var(--ink);color:var(--base);border-color:var(--ink)}
.va-msg.pulse{align-self:flex-start;background:var(--surface);color:var(--ink)}
.va-msg.tool{align-self:flex-start;background:var(--campaign);color:var(--ink);border-left:3px solid var(--orange);font-size:12px;font-weight:700}
.va-msg.err{align-self:flex-start;background:var(--red);color:var(--white);border-color:var(--red);font-size:12.5px}
.va-form{display:flex;gap:8px}
.va-form input{flex:1;padding:9px 11px;font-size:13.5px}
.va-meter{height:5px;background:var(--campaign);width:100%;border:1px solid var(--line);overflow:hidden}
.va-meter>div{height:100%;width:0%;background:var(--red);transition:width .06s linear}

/* Raw Form Dark Footer */
.rf-foot{
  position:relative;z-index:1;overflow:hidden;
  background:var(--ink);color:var(--base);padding:48px 28px 28px;border-top:1px solid var(--ink);
}
.rf-foot-grid{max-width:1380px;margin:0 auto;display:grid;grid-template-columns:1.6fr 1fr 1fr 1fr;gap:28px}
.rf-foot h3{font-size:22px;color:var(--base);margin-bottom:10px}
.rf-foot a{color:rgba(228,226,221,.82);text-decoration:none;font-size:13.5px;display:block;padding:3px 0}
.rf-foot a:hover{color:var(--pink)}
.rf-foot-bottom{
  max-width:1380px;margin:28px auto 0;padding-top:18px;border-top:1px solid rgba(228,226,221,.16);
  display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;
}
.rf-year{font-family:var(--head);font-size:clamp(42px,8vw,116px);font-weight:700;line-height:.82;color:rgba(255,255,255,.10);letter-spacing:0.02em}

/* Login */
.login{position:relative;z-index:1;min-height:100vh;display:grid;place-items:center;padding:24px}
.login .browser-box{width:100%;max-width:520px;background:var(--surface);border:1px solid var(--ink)}
.login-inner{padding:34px;display:flex;flex-direction:column;gap:22px}

@media (max-width:1180px){
  .bento-3,.rf-card-grid,.cols,.rf-12col{grid-template-columns:1fr}
  .flow-grid,.stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .rf-foot-grid{grid-template-columns:1fr 1fr}
}
@media (max-width:920px){
  .topbar{padding:0 16px;flex-wrap:wrap;height:auto;min-height:58px;padding-top:8px;padding-bottom:8px}
  .app{grid-template-columns:1fr}
  .side{position:static;height:auto;border-right:none;border-bottom:1px solid var(--line);padding:12px 16px}
  .side-nav{flex-direction:row;flex-wrap:wrap;gap:12px}
  .side-group{flex-direction:row;flex-wrap:wrap;align-items:center;gap:4px}
  .side-label{border-bottom:none;margin-bottom:0;padding:4px 8px 4px 0}
  .side-foot{display:none}
  .top,main{padding-left:16px;padding-right:16px}
  .cal-grid{grid-template-columns:1fr}
  .cal-dow{display:none}
  .cal-day{min-height:auto}
}
@media (max-width:640px){
  .flow-grid,.stats,.rf-foot-grid{grid-template-columns:1fr}
  .va-studio-body{grid-template-columns:1fr}
  .plan-row{grid-template-columns:1fr}
  .plan-row::before{margin-top:0}
  .plan-row .remove{margin-top:0;justify-self:start}
  .plan-fields .col-3,.plan-fields .col-2{grid-column:1/-1}
  .composer textarea{margin:0 16px 12px;width:calc(100% - 32px)}
  table.stack thead{display:none}
  table.stack tr{display:block;border-bottom:1px solid var(--ink);padding:10px 4px}
  table.stack td{display:flex;gap:12px;justify-content:space-between;border:none;padding:4px 8px}
  table.stack td::before{content:attr(data-label);font:700 11px/1 var(--font);color:var(--muted);text-transform:uppercase;letter-spacing:.1em;flex:none;padding-top:2px}
  table.stack td>*{text-align:right}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation:none!important;transition:none!important}
}
.person-picker{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--ink);background:var(--card)}
.picker-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;min-height:28px}
.picker-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 9px;background:var(--ink);color:var(--bg);font-size:12px;font-weight:700;letter-spacing:.03em}
.picker-chip button{border:none;background:none;color:var(--bg);cursor:pointer;font-size:14px;line-height:1;padding:0 2px;font-weight:700}
.picker-chip button:hover{color:var(--red)}
.picker-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.picker-controls input[type=search]{flex:1 1 190px;min-width:160px}
.picker-controls select{flex:1 1 220px;min-width:180px}
`;

export const CLIENT_JS = String.raw`
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  $$('form[data-busy]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (form.getAttribute('data-submitting')) { e.preventDefault(); return; }
      var btn = e.submitter || $('[type=submit]', form);
      form.setAttribute('data-submitting', '1');
      if (btn) {
        setTimeout(function () { btn.classList.add('busy'); btn.setAttribute('aria-busy', 'true'); }, 0);
      }
    });
  });

  $$('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var val = btn.getAttribute('data-copy') || '';
      if (navigator.clipboard && val) {
        navigator.clipboard.writeText(val).then(function () {
          var prev = btn.textContent;
          btn.textContent = 'Copied!';
          setTimeout(function () { btn.textContent = prev; }, 1500);
        });
      }
    });
  });

  $$('[data-person-picker]').forEach(function (root) {
    var fieldName = root.getAttribute('data-field') || 'userIds';
    var chipsBox = $('[data-picker-chips]', root);
    var searchInput = $('[data-picker-search]', root);
    var selectEl = $('[data-picker-select]', root);
    var addBtn = $('[data-picker-add]', root);
    if (!chipsBox || !selectEl) return;

    var allOpts = Array.prototype.slice.call(selectEl.options).slice(1).map(function (o) {
      return {
        value: o.value,
        label: o.getAttribute('data-label') || o.textContent || o.value,
        text: o.textContent || o.value,
        search: (o.getAttribute('data-search') || o.textContent || '').toLowerCase()
      };
    });

    function getSelectedSet() {
      var set = {};
      $$('input[type="hidden"]', chipsBox).forEach(function (inp) {
        if (inp.value) set[inp.value] = true;
      });
      return set;
    }

    function syncEmptyState() {
      var empty = $('[data-picker-empty]', chipsBox);
      var count = $$('input[type="hidden"]', chipsBox).length;
      if (empty) empty.style.display = count > 0 ? 'none' : '';
    }

    function refreshDropdown() {
      var q = (searchInput ? searchInput.value : '').trim().toLowerCase();
      var selected = getSelectedSet();
      var matches = allOpts.filter(function (o) {
        if (selected[o.value]) return false;
        return !q || o.search.indexOf(q) !== -1;
      });
      while (selectEl.options.length > 0) selectEl.remove(0);
      var placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = q
        ? (matches.length ? matches.length + ' match' + (matches.length === 1 ? '' : 'es') + ' — pick or press Enter' : 'No matching people')
        : 'Choose member from dropdown (' + matches.length + ')…';
      selectEl.appendChild(placeholder);
      matches.forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.text;
        opt.setAttribute('data-label', o.label);
        selectEl.appendChild(opt);
      });
      if (q && matches.length === 1) selectEl.value = matches[0].value;
    }

    function addValue(val) {
      if (!val) return;
      var selected = getSelectedSet();
      if (selected[val]) return;
      var match = allOpts.find(function (o) { return o.value === val; });
      var label = match ? match.label : val;
      var chip = document.createElement('span');
      chip.className = 'picker-chip';
      chip.setAttribute('data-picker-chip', val);
      var txt = document.createElement('span');
      txt.textContent = label;
      var hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = fieldName;
      hidden.value = val;
      var rm = document.createElement('button');
      rm.type = 'button';
      rm.setAttribute('aria-label', 'Remove ' + label);
      rm.innerHTML = '&times;';
      rm.addEventListener('click', function () {
        chip.remove();
        syncEmptyState();
        refreshDropdown();
      });
      chip.appendChild(txt);
      chip.appendChild(hidden);
      chip.appendChild(rm);
      chipsBox.appendChild(chip);
      if (searchInput) searchInput.value = '';
      syncEmptyState();
      refreshDropdown();
    }

    $$('[data-picker-chip] button', chipsBox).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var chip = btn.closest('[data-picker-chip]');
        if (chip) chip.remove();
        syncEmptyState();
        refreshDropdown();
      });
    });

    if (searchInput) {
      searchInput.addEventListener('input', refreshDropdown);
      searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          var val = selectEl.value;
          if (!val && selectEl.options.length === 2) val = selectEl.options[1].value;
          if (val) addValue(val);
        }
      });
    }
    selectEl.addEventListener('change', function () {
      if (selectEl.value) addValue(selectEl.value);
    });
    if (addBtn) {
      addBtn.addEventListener('click', function () {
        if (selectEl.value) addValue(selectEl.value);
      });
    }
    syncEmptyState();
    refreshDropdown();
  });

  var prompt = $('[data-prompt]');
  if (prompt) {
    var grow = function () {
      prompt.style.height = 'auto';
      prompt.style.height = Math.min(prompt.scrollHeight, 300) + 'px';
      var go = $('[data-draft-submit]');
      if (go) go.disabled = prompt.value.trim().length < 3;
    };
    prompt.addEventListener('input', grow);
    prompt.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && prompt.form) {
        e.preventDefault();
        if (prompt.value.trim().length >= 3 && prompt.form.requestSubmit) prompt.form.requestSubmit();
      }
    });
    $$('[data-example]').forEach(function (b) {
      b.addEventListener('click', function () {
        prompt.value = b.getAttribute('data-example') || '';
        grow(); prompt.focus();
      });
    });
    grow();
  }

  function writeStr(v, o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
  function toWav(blob) {
    return blob.arrayBuffer().then(function (buf) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      var ctx = new Ctx();
      return ctx.decodeAudioData(buf).then(function (audio) {
        ctx.close();
        var rate = 16000;
        var off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * rate)), rate);
        var src = off.createBufferSource();
        src.buffer = audio; src.connect(off.destination); src.start();
        return off.startRendering();
      });
    }).then(function (rendered) {
      var pcm = rendered.getChannelData(0);
      var view = new DataView(new ArrayBuffer(44 + pcm.length * 2));
      writeStr(view, 0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true);
      writeStr(view, 8, 'WAVE'); writeStr(view, 12, 'fmt ');
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
      view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      writeStr(view, 36, 'data'); view.setUint32(40, pcm.length * 2, true);
      for (var i = 0; i < pcm.length; i++) {
        var s = Math.max(-1, Math.min(1, pcm[i]));
        view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }
      return new Blob([view], { type: 'audio/wav' });
    });
  }

  var rec = $('[data-recorder]');
  if (rec && prompt) {
    var btn = $('[data-rec-btn]', rec), label = $('[data-rec-label]', rec), status = $('[data-rec-status]', rec);
    var base = rec.getAttribute('data-base') || '/app';
    var MAX = 180, mr = null, chunks = [], stream = null, timer = null, started = 0;
    var fmt = function (s) { return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); };
    var setState = function (s, msg) {
      rec.setAttribute('data-state', s);
      status.textContent = msg || '';
      label.textContent = s === 'recording' ? 'Stop' : 'Dictate';
      btn.setAttribute('aria-pressed', s === 'recording' ? 'true' : 'false');
    };
    var stop = function () {
      clearInterval(timer);
      if (mr && mr.state !== 'inactive') mr.stop();
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    };
    var tick = function () {
      var s = Math.floor((Date.now() - started) / 1000);
      status.textContent = fmt(s) + ' of ' + fmt(MAX);
      if (s >= MAX) stop();
    };
    var done = function () {
      var secs = (Date.now() - started) / 1000;
      if (secs < 1) { setState('idle', 'Too short — hold a little longer.'); return; }
      setState('working', 'Transcribing…');
      var blob = new Blob(chunks, { type: (mr && mr.mimeType) || 'audio/webm' });
      toWav(blob).then(function (wav) {
        return fetch(base + '/plan/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav });
      }).then(function (r) {
        return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Transcription failed'); return j; });
      }).then(function (j) {
        if (!j.text) { setState('idle', 'Nothing was heard.'); return; }
        prompt.value = (prompt.value ? prompt.value.replace(/\s+$/, '') + '\n\n' : '') + j.text;
        prompt.dispatchEvent(new Event('input'));
        prompt.focus();
        setState('idle', 'Added to your request.');
      }).catch(function (err) { setState('error', err.message || 'Dictation failed.'); });
    };
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder)) {
      btn.disabled = true;
    }
    btn.addEventListener('click', function () {
      var state = rec.getAttribute('data-state');
      if (state === 'recording') { stop(); return; }
      if (state === 'working') return;
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
        stream = s; chunks = [];
        mr = new MediaRecorder(s);
        mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        mr.onstop = done;
        mr.start();
        started = Date.now();
        setState('recording', '');
        timer = setInterval(tick, 250); tick();
      }).catch(function (err) {
        setState('error', err && err.name === 'NotAllowedError' ? 'Microphone blocked.' : 'No microphone found.');
      });
    });
  }

  var plan = $('[data-plan]');
  if (plan) {
    var list = $('[data-plan-list]', plan), tpl = $('#plan-row-tpl'), count = $('input[name=count]', plan);
    var submit = $('[data-plan-submit]', plan), add = $('[data-add-row]', plan);
    var refresh = function () {
      var n = $$('[data-row]:not(.is-skipped)', plan).length;
      submit.textContent = n === 0 ? 'Nothing to assign' : 'Approve and assign ' + n + (n === 1 ? ' task' : ' tasks');
      submit.disabled = n === 0;
    };
    if (add && tpl) {
      add.addEventListener('click', function () {
        var i = parseInt(count.value, 10) || 0;
        if (i >= 20) return;
        list.insertAdjacentHTML('beforeend', tpl.innerHTML.replace(/__i__/g, String(i)));
        count.value = String(i + 1);
        var fresh = $('[data-row]:last-child input[type=text]', list);
        if (fresh) fresh.focus();
        refresh();
      });
    }
    list.addEventListener('click', function (e) {
      var b = e.target.closest('[data-skip]');
      if (!b) return;
      var row = b.closest('[data-row]');
      var box = $('input[name^=skip_]', row);
      box.checked = !box.checked;
      row.classList.toggle('is-skipped', box.checked);
      b.textContent = box.checked ? 'Restore' : 'Remove';
      refresh();
    });
    refresh();
  }

  var taskDlg = $('#task-dialog');
  var delDlg = $('#delete-confirm-dialog');
  if (delDlg) {
    var delForm = $('#del-confirm-form', delDlg);
    var delTitleEl = $('#del-task-title', delDlg);
    var delIdEl = $('#del-task-id', delDlg);
    var delBackEl = $('#del-task-back', delDlg);
    $$('[data-del-cancel]', delDlg).forEach(function (b) {
      b.addEventListener('click', function () { delDlg.close(); });
    });
    delDlg.addEventListener('click', function (e) { if (e.target === delDlg) delDlg.close(); });
    document.addEventListener('click', function (e) {
      var trig = e.target && e.target.closest ? e.target.closest('[data-delete-trigger]') : null;
      if (!trig) return;
      e.preventDefault();
      var taskId = trig.getAttribute('data-task-id') || '';
      var title = trig.getAttribute('data-task-title') || taskId;
      var action = trig.getAttribute('data-delete-action') || '/app/tasks/delete';
      var back = trig.getAttribute('data-delete-back') || (location.pathname + location.search);
      if (typeof delDlg.showModal === 'function' && delForm && delIdEl && delBackEl && delTitleEl) {
        delForm.setAttribute('action', action);
        delIdEl.value = taskId;
        delBackEl.value = back;
        delTitleEl.textContent = title;
        delDlg.showModal();
      } else if (window.confirm('Do you confirm to delete "' + title + '"?') && delForm && delIdEl && delBackEl) {
        delForm.setAttribute('action', action);
        delIdEl.value = taskId;
        delBackEl.value = back;
        delForm.submit();
      }
    });
  }
  var quickDlg = $('#quick-assign-dialog');
  if (taskDlg) {
    var closeBtn = $('[data-dlg-close]', taskDlg);
    if (closeBtn) closeBtn.addEventListener('click', function () { taskDlg.close(); });
    taskDlg.addEventListener('click', function (e) { if (e.target === taskDlg) taskDlg.close(); });
    $$('[data-open-task]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.preventDefault();
        var id = el.getAttribute('data-open-task');
        var body = $('#task-dialog-body');
        if (!id || !body) return;
        body.innerHTML = '<div class="muted">Loading task…</div>';
        taskDlg.showModal();
        fetch('/app/task-detail?id=' + encodeURIComponent(id) + '&back=' + encodeURIComponent(location.pathname + location.search))
          .then(function (r) { return r.text(); })
          .then(function (html) { body.innerHTML = html; })
          .catch(function () { body.innerHTML = '<div class="notice err">Could not load task details.</div>'; });
      });
    });
  }
  if (quickDlg) {
    var qClose = $('[data-quick-close]', quickDlg);
    if (qClose) qClose.addEventListener('click', function () { quickDlg.close(); });
    quickDlg.addEventListener('click', function (e) { if (e.target === quickDlg) quickDlg.close(); });
    $$('[data-quick-date]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var d = btn.getAttribute('data-quick-date') || '';
        var input = $('input[name=dueDate]', quickDlg);
        if (input && d) input.value = d;
        quickDlg.showModal();
      });
    });
  }

  // Single Main Voice Agent Studio with strict singleton connection lock & animated bun face
  var vaRoot = $('#voice-agent');
  if (vaRoot) {
    var orb = $('#va-orb', vaRoot);
    var toggleBtn = $('#va-toggle-btn', vaRoot);
    var moodPill = $('#va-mood-pill', vaRoot);
    var stateEl = $('#va-state', vaRoot);
    var logEl = $('#va-log', vaRoot);
    var meterEl = $('#va-meter-bar', vaRoot);
    var form = $('#va-form', vaRoot);
    var input = $('#va-input', vaRoot);

    var ws = null, mic = null, capCtx = null, outCtx = null, workletNode = null;
    var pending = [], held = 0, nextAt = 0, playing = [];
    var connState = 'idle'; // 'idle' | 'connecting' | 'live'
    var sessionSeq = 0;
    var liveTextNode = null, moodTimer = null, lastClickAt = 0;
    var CAPTURE_HZ = 16000, PLAYBACK_HZ = 24000, FRAME = 640;

    function addLine(cls, txt) {
      var p = document.createElement('p');
      p.className = 'va-msg ' + cls;
      p.textContent = txt;
      logEl.appendChild(p);
      logEl.scrollTop = logEl.scrollHeight;
      return p;
    }

    function setMood(mood, label) {
      if (orb) {
        orb.setAttribute('data-mood', mood);
        orb.disabled = (mood === 'connecting');
        if (mood !== 'speaking') orb.style.setProperty('--va-talk', '0');
      }
      if (moodPill) moodPill.textContent = mood.toUpperCase();
      if (stateEl && label) stateEl.textContent = label;
      if (toggleBtn) {
        toggleBtn.disabled = (connState === 'connecting');
        if (connState === 'live') toggleBtn.textContent = 'Stop Live Voice';
        else if (connState === 'connecting') toggleBtn.textContent = 'Connecting…';
        else toggleBtn.textContent = 'Start Live Voice';
      }
    }

    function flushPlayback() {
      for (var i = 0; i < playing.length; i++) {
        try { playing[i].stop(); } catch (e) {}
      }
      playing = [];
      nextAt = outCtx ? outCtx.currentTime : 0;
      if (orb) orb.style.setProperty('--va-talk', '0');
    }

    function playPcm(buf, seq) {
      if (seq !== sessionSeq || !outCtx) return;
      var pcm = new Int16Array(buf);
      if (!pcm.length) return;
      var audio = outCtx.createBuffer(1, pcm.length, PLAYBACK_HZ);
      var ch = audio.getChannelData(0);
      var sumSq = 0;
      for (var i = 0; i < pcm.length; i++) {
        var sample = pcm[i] / 0x8000;
        ch[i] = sample;
        sumSq += sample * sample;
      }
      var rms = Math.sqrt(sumSq / pcm.length);
      var talkVal = Math.min(1.4, Math.max(0.15, rms * 5.2));
      var src = outCtx.createBufferSource();
      src.buffer = audio;
      src.connect(outCtx.destination);
      var at = Math.max(outCtx.currentTime + 0.05, nextAt);
      src.start(at);
      nextAt = at + audio.duration;
      playing.push(src);

      var delayMs = Math.max(0, Math.round((at - outCtx.currentTime) * 1000));
      setTimeout(function () {
        if (seq !== sessionSeq || connState !== 'live') return;
        setMood('speaking', 'Pulse is speaking…');
        if (orb) orb.style.setProperty('--va-talk', talkVal.toFixed(2));
      }, delayMs);

      src.onended = function () {
        playing = playing.filter(function (s) { return s !== src; });
        if (seq === sessionSeq && playing.length === 0) {
          if (orb) orb.style.setProperty('--va-talk', '0');
          if (connState === 'live') setMood('listening', 'Listening — speak naturally');
        }
      };
    }

    function teardown(nextMood, nextLabel) {
      sessionSeq += 1;
      connState = 'idle';
      liveTextNode = null;
      if (moodTimer) { clearTimeout(moodTimer); moodTimer = null; }
      flushPlayback();
      if (workletNode) { try { workletNode.port.close(); workletNode.disconnect(); } catch (e) {} }
      if (mic) { try { mic.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }
      if (capCtx) { capCtx.close().catch(function () {}); }
      if (outCtx) { outCtx.close().catch(function () {}); }
      if (ws) {
        try { ws.onopen = null; ws.onmessage = null; ws.onerror = null; ws.onclose = null; ws.close(); } catch (e) {}
      }
      ws = null; mic = null; capCtx = null; outCtx = null; workletNode = null;
      pending = []; held = 0;
      if (meterEl) meterEl.style.width = '0%';
      setMood(nextMood || 'idle', nextLabel || 'Click the avatar or Start Live Voice to talk');
    }

    // Global singleton cleanup guarantees zero duplicate/parallel voice agents
    if (typeof window.__pulseVoiceStop === 'function') {
      try { window.__pulseVoiceStop(); } catch (e) {}
    }
    window.__pulseVoiceStop = function () { teardown('idle', 'Stopped'); };
    window.addEventListener('pagehide', function () { teardown('idle'); });

    function startLive() {
      var nowMs = Date.now();
      if (nowMs - lastClickAt < 350) return;
      lastClickAt = nowMs;
      if (connState !== 'idle') return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof AudioContext === 'undefined') {
        addLine('err', 'Live audio requires Chrome, Edge, or Safari over HTTPS/localhost.');
        setMood('error', 'Browser audio unavailable');
        return;
      }

      teardown('connecting', 'Connecting live voice…');
      var mySeq = ++sessionSeq;
      connState = 'connecting';
      setMood('connecting', 'Connecting live voice…');

      var proto = location.protocol === 'https:' ? 'wss' : 'ws';
      var socket = new WebSocket(proto + '://' + location.host + '/v1/voice');
      socket.binaryType = 'arraybuffer';
      ws = socket;

      socket.onmessage = function (e) {
        if (mySeq !== sessionSeq) return;
        if (e.data instanceof ArrayBuffer) { playPcm(e.data, mySeq); return; }
        var v; try { v = JSON.parse(e.data); } catch (err) { return; }
        if (v.type === 'ready') {
          connState = 'live';
          setMood('listening', 'Listening — speak naturally');
        } else if (v.type === 'heard' && v.text) {
          if (input) input.value = v.text;
        } else if (v.type === 'said' && v.text) {
          if (!liveTextNode) liveTextNode = addLine('pulse', '');
          liveTextNode.textContent += v.text;
          logEl.scrollTop = logEl.scrollHeight;
        } else if (v.type === 'tool') {
          liveTextNode = null;
          addLine('tool', (v.ok ? '✓ ' : '✗ ') + v.name + (v.summary ? ': ' + v.summary : ''));
          if (v.ok && playing.length === 0) {
            setMood('happy', 'Updated — continuing…');
            if (moodTimer) clearTimeout(moodTimer);
            moodTimer = setTimeout(function () {
              if (mySeq === sessionSeq && connState === 'live' && playing.length === 0) {
                setMood('listening', 'Listening — speak naturally');
              }
            }, 1400);
          }
        } else if (v.type === 'interrupted') {
          liveTextNode = null;
          flushPlayback();
          if (connState === 'live') setMood('listening', 'Listening — speak naturally');
        } else if (v.type === 'turn_end') {
          liveTextNode = null;
          if (connState === 'live' && playing.length === 0) {
            setMood('listening', 'Listening — speak naturally');
          }
        } else if (v.type === 'notice') {
          addLine('tool', v.message || 'Voice notice');
        } else if (v.type === 'timeout') {
          addLine('err', v.message || 'Voice session timed out to protect AI budget.');
          teardown('idle', v.message || 'Session timed out — click Start Live Voice to resume');
        } else if (v.type === 'error') {
          addLine('err', v.message || 'Live voice failed.');
          teardown('error', 'Voice error — try again');
        }
      };

      socket.onerror = function () {
        if (mySeq !== sessionSeq) return;
        addLine('err', 'Voice socket connection failed.');
        teardown('error', 'Connection failed — try again');
      };

      socket.onclose = function () {
        if (mySeq !== sessionSeq) return;
        teardown('idle', 'Session ended — click Start Live Voice to reconnect');
      };

      socket.onopen = function () {
        if (mySeq !== sessionSeq) { try { socket.close(); } catch (e) {} return; }
        navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        }).then(function (stream) {
          if (mySeq !== sessionSeq) {
            stream.getTracks().forEach(function (t) { t.stop(); });
            return;
          }
          mic = stream;
          capCtx = new AudioContext({ sampleRate: CAPTURE_HZ });
          return capCtx.audioWorklet.addModule('/assets/worklet.js').then(function () {
            if (mySeq !== sessionSeq) return;
            var src = capCtx.createMediaStreamSource(stream);
            workletNode = new AudioWorkletNode(capCtx, 'pulse-cap');
            var silentFrames = 0;
            var audioPaused = false;
            var SILENCE_PEAK = 0.014;
            var BARGE_IN_PEAK = 0.045;
            var SILENCE_FRAME_LIMIT = 75;
            workletNode.port.onmessage = function (ev) {
              if (mySeq !== sessionSeq) return;
              var d = ev.data;
              var peak = d.peak || 0;
              if (meterEl) meterEl.style.width = Math.min(100, Math.round(peak * 220)) + '%';
              // Suppress speaker-echo bleed while Mo is actively speaking out loud unless user clearly barges in
              if (playing.length > 0 && peak < BARGE_IN_PEAK) {
                pending = []; held = 0;
                return;
              }
              if (peak < SILENCE_PEAK) {
                silentFrames += 1;
                if (silentFrames > SILENCE_FRAME_LIMIT) {
                  pending = []; held = 0;
                  if (!audioPaused && ws === socket && socket.readyState === WebSocket.OPEN) {
                    audioPaused = true;
                    socket.send(JSON.stringify({ type: 'end' }));
                  }
                  return;
                }
              } else {
                silentFrames = 0;
                audioPaused = false;
              }
              pending.push(d.pcm);
              held += d.pcm.length;
              if (held < FRAME) return;
              var out = new Int16Array(held), at = 0;
              for (var i = 0; i < pending.length; i++) { out.set(pending[i], at); at += pending[i].length; }
              pending = []; held = 0;
              if (ws === socket && socket.readyState === WebSocket.OPEN) socket.send(out.buffer);
            };
            src.connect(workletNode);
            var mute = capCtx.createGain(); mute.gain.value = 0;
            workletNode.connect(mute).connect(capCtx.destination);
            outCtx = new AudioContext({ sampleRate: PLAYBACK_HZ });
            return outCtx.resume();
          });
        }).catch(function () {
          if (mySeq !== sessionSeq) return;
          addLine('err', 'Microphone permission denied or unavailable.');
          teardown('error', 'Microphone permission needed');
        });
      };
    }

    function toggleLive() {
      if (connState === 'connecting') return;
      if (connState === 'live' || ws) {
        teardown('idle', 'Session stopped — click Start Live Voice to talk');
        return;
      }
      startLive();
    }

    if (orb) orb.addEventListener('click', toggleLive);
    if (toggleBtn) toggleBtn.addEventListener('click', toggleLive);

    if (form && input) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var msg = input.value.trim();
        if (!msg) return;
        input.value = '';
        addLine('you', msg);
        if (ws && ws.readyState === WebSocket.OPEN && connState === 'live') {
          ws.send(JSON.stringify({ type: 'text', text: msg }));
          return;
        }
        setMood('thinking', 'Thinking…');
        fetch('/app/assistant/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: msg })
        }).then(function (r) { return r.json(); })
          .then(function (j) {
            var anyTool = Array.isArray(j.toolsUsed) && j.toolsUsed.length > 0;
            if (anyTool) {
              j.toolsUsed.forEach(function (t) {
                addLine('tool', (t.ok ? '✓ ' : '✗ ') + t.name + ': ' + t.summary);
              });
            }
            addLine('pulse', j.reply || j.error || 'Done.');
            setMood(anyTool ? 'happy' : 'idle', 'Click the avatar or Start Live Voice to talk');
            if (anyTool) {
              setTimeout(function () {
                if (connState === 'idle') setMood('idle', 'Click the avatar or Start Live Voice to talk');
              }, 1600);
            }
          })
          .catch(function () {
            addLine('err', 'Assistant request failed.');
            setMood('error', 'Request failed — try again');
          });
      });
    }
  }
})();
`;
