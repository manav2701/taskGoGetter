/**
 * Design system for the manager dashboard: tokens, components, icons and the small
 * client script. Everything is inline so a page is one request with nothing to build,
 * cache or wait for beyond the HTML itself.
 *
 * One system on purpose: one button pair, one card, one radius scale, one link look,
 * one chip style. Colour is carried by meaning (green done, amber needs a look, red
 * overdue or failed) and the single teal accent is used only for focus, links and the
 * place you are.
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

/* ---------------------------------------------------------------- icons */

const ICON_PATHS: Record<string, string> = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  tasks:
    '<path d="m3.5 6 1.5 1.5L8 4.5M3.5 12.5 5 14l3-3M3.5 19 5 20.5l3-3M11.5 6h9M11.5 12.5h9M11.5 19h9"/>',
  review: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.2 9.6"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  audit: '<path d="M6 3h8.5L19 7.5V21H6z"/><path d="M14 3v5h5M9.5 13h6M9.5 17h6"/>',
  people:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17.5" cy="9" r="2.5"/><path d="M17 14.2c2.8.3 4.5 2.2 4.5 5.3"/>',
  health: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  ai: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  alert: '<path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
};

export function icon(name: string, size = 18): string {
  const body = ICON_PATHS[name] ?? '';
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export const BRAND_MARK = `<svg class="brand-mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="8" fill="#16181d"/><path d="M4.5 14.5h4.2l2.6-6.5 3.6 12 2.6-5.5h5" fill="none" stroke="#5eead4" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/* -------------------------------------------------------------- formatting */

const AVATAR_HUES = [8, 24, 40, 150, 175, 200, 215, 350];

export function avatar(name: string, id = ''): string {
  const label = name.trim() || '?';
  const initials = label
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase();
  let hash = 0;
  for (const ch of id || label) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = AVATAR_HUES[hash % AVATAR_HUES.length]!;
  return `<span class="avatar" style="--h:${hue}" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

function dayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

/** Whole days from `fromIso` to `toIso` (positive when `toIso` is later). */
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
  // Day 0 (1 Jan 1970) was a Thursday.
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

/* ------------------------------------------------------------------ styles */

export const CSS = String.raw`
:root{
  --ground:#f6f5f2; --surface:#fff; --surface-2:#faf9f7;
  --ink:#16181d; --ink-2:#3d424b; --muted:#666b74;
  --line:#e7e5e0; --line-strong:#d3d0c8;
  --accent:#0f766e; --accent-ink:#0b5a54; --accent-soft:#e2f3f0;
  --green:#17703a; --green-soft:#e4f3e9;
  --amber:#8f5400; --amber-soft:#fcf0d6;
  --red:#b42318; --red-soft:#fdeceb;
  --blue:#1d5a9e; --blue-soft:#e5eefa;
  --r:14px; --r-sm:9px;
  --shadow:0 1px 2px rgba(22,24,29,.05),0 6px 20px rgba(22,24,29,.04);
  --font:"Inter","Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,Roboto,sans-serif;
  --mono:ui-monospace,"Cascadia Mono","SF Mono",Consolas,monospace;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ground);color:var(--ink);font:15px/1.5 var(--font);letter-spacing:-.005em;-webkit-font-smoothing:antialiased}
a{color:var(--accent-ink);text-decoration:none;background:linear-gradient(currentColor,currentColor) 0 100%/0 1px no-repeat;transition:background-size .18s}
a:hover{background-size:100% 1px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
.skip{position:absolute;left:-999px;top:8px;background:var(--ink);color:#fff;padding:8px 14px;border-radius:8px;z-index:10}
.skip:focus{left:8px}
.icon{flex:none;vertical-align:middle}
code{font:12.5px var(--mono);background:var(--surface-2);border:1px solid var(--line);padding:1px 6px;border-radius:6px}
h1,h2,h3{margin:0;letter-spacing:-.02em;line-height:1.2}
.muted{color:var(--muted)}
.small{font-size:13px}
.num{font-variant-numeric:tabular-nums}

/* shell */
.app{display:grid;grid-template-columns:252px minmax(0,1fr);min-height:100vh}
.side{position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:22px;padding:20px 14px;background:var(--surface);border-right:1px solid var(--line);overflow-y:auto}
.brand{display:flex;align-items:center;gap:10px;padding:2px 8px;font-weight:650;font-size:17px;letter-spacing:-.02em;color:var(--ink);background:none}
.side .btn{width:100%}
.side-nav{display:flex;flex-direction:column;gap:20px}
.nav-group{display:flex;flex-direction:column;gap:2px}
.nav-label{padding:0 10px 6px;font-size:11.5px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--muted)}
.nav-link{display:flex;align-items:center;gap:11px;padding:9px 10px;border-radius:var(--r-sm);color:var(--ink-2);font-weight:500;background:none;transition:background .14s,color .14s}
.nav-link:hover{background:var(--surface-2);color:var(--ink)}
.nav-link[aria-current=page]{background:var(--ink);color:#fff}
.nav-link .count{margin-left:auto;min-width:22px;padding:1px 7px;border-radius:999px;background:var(--red);color:#fff;font-size:12px;font-weight:600;text-align:center}
.nav-link[aria-current=page] .count{background:#fff;color:var(--ink)}
.side-foot{margin-top:auto;padding:12px;border-radius:var(--r-sm);background:var(--surface-2);border:1px solid var(--line);font-size:13px;color:var(--muted)}
.mode{display:inline-flex;align-items:center;gap:7px;font-weight:600;color:var(--ink)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--green)}
.mode.dry .dot{background:#d99a14}
.content{min-width:0}
.top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 20px;padding:30px 36px 6px;max-width:1240px;margin:0 auto}
.top h1{font-size:28px;font-weight:650}
.top p{margin:4px 0 0;color:var(--muted)}
main{display:flex;flex-direction:column;gap:20px;padding:20px 36px 56px;max-width:1240px;margin:0 auto}

/* buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:9px 16px;border:1px solid var(--ink);border-radius:var(--r-sm);background:var(--ink);color:#fff;font:600 14px/1.2 var(--font);cursor:pointer;transition:transform .14s,box-shadow .14s,background .14s,border-color .14s;text-decoration:none;background-image:none}
.btn:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(22,24,29,.18);background-color:#2a2e36}
.btn:active{transform:translateY(0) scale(.985);box-shadow:none}
.btn.secondary{background:var(--surface);color:var(--ink);border-color:var(--line-strong)}
.btn.secondary:hover{background-color:var(--surface-2);box-shadow:0 3px 10px rgba(22,24,29,.08)}
.btn.quiet{background:transparent;color:var(--ink-2);border-color:transparent}
.btn.quiet:hover{background-color:var(--surface-2);box-shadow:none}
.btn.danger{background:var(--surface);color:var(--red);border-color:#efc4c0}
.btn.danger:hover{background-color:var(--red-soft);box-shadow:none}
.btn.big{padding:12px 20px;font-size:15px}
.btn.small{padding:6px 11px;font-size:13px}
.btn[disabled],.btn[aria-disabled=true]{opacity:.5;cursor:not-allowed;transform:none;box-shadow:none}
.btn.busy{position:relative;color:transparent!important}
.btn.busy::after{content:"";position:absolute;width:16px;height:16px;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;animation:spin .7s linear infinite}
.btn.secondary.busy::after,.btn.danger.busy::after{border-color:var(--line-strong);border-top-color:var(--ink)}
@keyframes spin{to{transform:rotate(360deg)}}

/* cards, chips, stats */
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);padding:22px;box-shadow:var(--shadow);min-width:0}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap}
.card-head h2,.card-head h3{font-size:16px;font-weight:650}
.empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:34px 16px;text-align:center;color:var(--muted)}
.empty strong{color:var(--ink);font-weight:600}
.pill{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;font-size:12.5px;font-weight:600;white-space:nowrap}
.pill-green{background:var(--green-soft);color:var(--green)}
.pill-amber{background:var(--amber-soft);color:var(--amber)}
.pill-red{background:var(--red-soft);color:var(--red)}
.pill-blue{background:var(--blue-soft);color:var(--blue)}
.pill-gray{background:#eceae5;color:#4a4f58}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:14px}
.stat{display:flex;flex-direction:column;gap:2px;padding:18px 20px;background:var(--surface);border:1px solid var(--line);border-radius:var(--r);color:var(--ink);transition:transform .16s,box-shadow .16s;background-image:none}
a.stat:hover{transform:translateY(-2px);box-shadow:var(--shadow)}
.stat .label{font-size:13px;color:var(--muted);font-weight:500}
.stat .value{font-size:30px;font-weight:650;letter-spacing:-.03em;line-height:1.15;font-variant-numeric:tabular-nums}
.stat .sub{font-size:13px;color:var(--muted)}
.stat.alert .value{color:var(--red)}
.avatar{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;background:hsl(var(--h) 45% 90%);color:hsl(var(--h) 55% 26%);font-size:11.5px;font-weight:650;flex:none}
.who{display:inline-flex;align-items:center;gap:9px;min-width:0}
.notice{display:flex;align-items:flex-start;gap:10px;padding:13px 16px;border-radius:var(--r-sm);font-weight:500}
.notice.ok{background:var(--green-soft);color:var(--green)}
.notice.warn{background:var(--amber-soft);color:var(--amber)}
.notice.err{background:var(--red-soft);color:var(--red)}
.cols{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:20px}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{padding:6px 14px;border-radius:999px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink-2);font-weight:550;font-size:13.5px;background-image:none;transition:background .14s,border-color .14s}
.chip:hover{background-color:var(--surface-2)}
.chip[aria-current=true]{background:var(--ink);border-color:var(--ink);color:#fff}

/* tables */
.table-wrap{overflow-x:auto;margin:0 -6px}
table{width:100%;border-collapse:collapse;font-size:14.5px}
th{padding:8px 12px;text-align:left;font-size:12px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);white-space:nowrap}
td{padding:13px 12px;border-top:1px solid var(--line);vertical-align:top}
tbody tr{transition:background .12s}
tbody tr:hover{background:var(--surface-2)}
tr.row-overdue td:first-child{box-shadow:inset 3px 0 0 var(--red)}
td .title{font-weight:600;color:var(--ink)}
td .sub{color:var(--muted);font-size:13px;margin-top:2px}
.tone-overdue{color:var(--red);font-weight:600}
.tone-soon{color:var(--amber);font-weight:600}
.tone-later,.tone-none{color:var(--ink-2)}

/* forms */
label.f{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:600;color:var(--ink-2)}
input[type=text],input[type=date],input[type=number],input[type=password],select,textarea{width:100%;padding:10px 12px;border:1px solid var(--line-strong);border-radius:var(--r-sm);background:var(--surface);color:var(--ink);font:400 15px/1.4 var(--font);transition:border-color .14s,box-shadow .14s}
input:hover,select:hover,textarea:hover{border-color:#b9b5aa}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(15,118,110,.18)}
textarea{resize:vertical;min-height:84px}
.hint{font-size:13px;font-weight:400;color:var(--muted)}
.hint.warn{color:var(--amber);font-weight:550}
.inline-form{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.inline-form input{width:auto}
.filter-bar{display:flex;flex-wrap:wrap;gap:14px;align-items:flex-end;margin-bottom:16px}
.filter-bar label.f{width:auto;min-width:150px}

/* composer */
.composer{padding:0;overflow:hidden;transition:box-shadow .16s,border-color .16s}
.composer:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px rgba(15,118,110,.14),var(--shadow)}
.composer-top{padding:22px 24px 6px}
.composer-top h2{font-size:21px;font-weight:650}
.composer-top p{margin:4px 0 0;color:var(--muted)}
.composer textarea{border:none;border-radius:0;box-shadow:none!important;padding:14px 24px 8px;min-height:130px;max-height:360px;font-size:17px;line-height:1.55;resize:none}
.composer-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;border-top:1px solid var(--line);background:var(--surface-2)}
.composer-bar .left{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-width:0}
.rec-btn{display:inline-flex;align-items:center;gap:8px;padding:8px 14px 8px 11px;border-radius:999px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);font:600 14px/1 var(--font);cursor:pointer;transition:background .14s,transform .14s,border-color .14s}
.rec-btn:hover{background:var(--surface-2);transform:translateY(-1px)}
.rec-btn:active{transform:scale(.97)}
.rec-btn[disabled]{opacity:.5;cursor:not-allowed;transform:none}
[data-state=recording] .rec-btn{background:var(--red-soft);border-color:#efc4c0;color:var(--red)}
[data-state=recording] .rec-btn .icon{animation:pulse 1.2s ease-in-out infinite}
[data-state=working] .rec-btn{opacity:.6;pointer-events:none}
@keyframes pulse{50%{opacity:.35}}
.rec-status{font-size:13.5px;color:var(--muted);min-width:0}
[data-state=error] .rec-status{color:var(--red);font-weight:550}
.examples{display:flex;flex-wrap:wrap;gap:8px;padding:0 24px 14px}
.example{padding:5px 12px;border-radius:999px;border:1px dashed var(--line-strong);background:none;color:var(--ink-2);font:500 13px var(--font);cursor:pointer;text-align:left;transition:background .14s}
.example:hover{background:var(--surface-2)}

/* plan review */
.plan-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;align-items:flex-start;margin-bottom:6px}
.plan-head h2{font-size:21px;font-weight:650}
.plan-list{list-style:none;margin:16px 0 0;padding:0;display:flex;flex-direction:column;gap:14px;counter-reset:row}
.plan-row{position:relative;display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:14px;padding:18px;border:1px solid var(--line);border-radius:var(--r);background:var(--surface-2);transition:opacity .16s,border-color .16s;counter-increment:row}
.plan-row::before{content:counter(row);display:grid;place-items:center;width:30px;height:30px;margin-top:20px;border-radius:50%;background:var(--ink);color:#fff;font-weight:650;font-size:13.5px}
.plan-row:focus-within{border-color:var(--accent)}
.plan-row.is-skipped{opacity:.5;counter-increment:none}
.plan-row.is-skipped::before{content:"–";background:var(--muted)}
.plan-fields{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px}
.plan-fields .title-f,.plan-fields .wide{grid-column:1/-1}
.plan-fields .owner-f{grid-column:span 4}
.plan-fields .due-f{grid-column:span 2}
.plan-row .remove{align-self:start;margin-top:22px}
.plan-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-top:20px;padding-top:18px;border-top:1px solid var(--line)}
.plan-actions .group{display:flex;gap:10px;flex-wrap:wrap}
.request-box{margin:12px 0 0;padding:10px 14px;border-radius:var(--r-sm);background:var(--surface-2);border:1px solid var(--line);color:var(--ink-2);white-space:pre-wrap;font-size:14px}
details summary{cursor:pointer;font-weight:550;color:var(--ink-2)}

/* lists */
.rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.rows li{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 0;border-top:1px solid var(--line)}
.rows li:first-child{border-top:none;padding-top:2px}
.rows .main{min-width:0;display:flex;flex-direction:column;gap:2px}
.rows .main .title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rows .meta{flex:none;text-align:right;font-size:13.5px}
.evidence{display:grid;gap:10px;margin:14px 0}
.evidence dt{font-size:12px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin-bottom:2px}
.evidence dd{margin:0}
.review-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding-top:14px;border-top:1px solid var(--line)}
.review-actions .inline-form{flex:1;min-width:260px}
.review-actions .inline-form input{flex:1;min-width:180px}
.settings{display:grid;gap:18px;max-width:760px}

/* sign-in */
.login{min-height:100vh;display:grid;place-items:center;padding:24px}
.login .card{width:100%;max-width:420px;padding:32px;display:flex;flex-direction:column;gap:18px}
.login .brand{padding:0}

@media (max-width:1020px){
  .cols{grid-template-columns:1fr}
}
@media (max-width:900px){
  .app{grid-template-columns:1fr}
  .side{position:static;height:auto;flex-direction:row;flex-wrap:wrap;align-items:center;gap:10px 14px;padding:12px 16px;border-right:none;border-bottom:1px solid var(--line);overflow:visible}
  .side .btn{width:auto;margin-left:auto}
  .side-nav{flex-direction:row;gap:4px;overflow-x:auto;width:100%;order:3;padding-bottom:2px;scrollbar-width:none}
  .nav-group{flex-direction:row;gap:4px}
  .nav-label,.side-foot{display:none}
  .nav-link{white-space:nowrap;padding:8px 12px}
  .top,main{padding-left:18px;padding-right:18px}
  .top{padding-top:22px}
  .top h1{font-size:24px}
}
@media (max-width:720px){
  .plan-row{grid-template-columns:1fr}
  .plan-row::before{margin-top:0}
  .plan-row .remove{margin-top:0;justify-self:start}
  .plan-fields .owner-f,.plan-fields .due-f{grid-column:1/-1}
  .composer textarea{font-size:16px}
  table.stack thead{display:none}
  table.stack tr{display:block;border-top:1px solid var(--line);padding:10px 4px}
  table.stack td{display:flex;gap:12px;justify-content:space-between;border:none;padding:4px 8px}
  table.stack td::before{content:attr(data-label);color:var(--muted);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.05em;flex:none;padding-top:2px}
  table.stack td>*{text-align:right}
  table.stack tr.row-overdue td:first-child{box-shadow:none}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation:none!important;transition:none!important}
}
`;

/* ------------------------------------------------------------ client script */

/**
 * The dashboard is server-rendered and every form works without script. This adds the
 * three things a form cannot do: record and transcribe a spoken request, add and remove
 * rows while reviewing a plan, and show that a slow action (drafting takes a few
 * seconds) has started. No third-party code, no storage, no tracking.
 */
export const CLIENT_JS = String.raw`
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* slow actions: show progress, refuse a second click */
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
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    $$('form[data-submitting]').forEach(function (f) { f.removeAttribute('data-submitting'); });
    $$('.btn.busy').forEach(function (b) { b.classList.remove('busy'); b.removeAttribute('aria-busy'); });
  });

  /* composer */
  var prompt = $('[data-prompt]');
  if (prompt) {
    var grow = function () {
      prompt.style.height = 'auto';
      prompt.style.height = Math.min(prompt.scrollHeight, 360) + 'px';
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

  /* voice: record, re-encode as 16 kHz mono WAV, send for transcription */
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
    var base = rec.getAttribute('data-base') || '';
    var MAX = 180, mr = null, chunks = [], stream = null, timer = null, started = 0;
    var fmt = function (s) { return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); };
    var setState = function (s, msg) {
      rec.setAttribute('data-state', s);
      status.textContent = msg || '';
      label.textContent = s === 'recording' ? 'Stop' : 'Record';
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
      if (secs < 1) { setState('idle', 'That was too short. Hold on a little longer.'); return; }
      setState('working', 'Transcribing…');
      var blob = new Blob(chunks, { type: (mr && mr.mimeType) || 'audio/webm' });
      toWav(blob).then(function (wav) {
        return fetch(base + '/plan/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav });
      }).then(function (r) {
        return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Transcription failed'); return j; });
      }).then(function (j) {
        if (!j.text) { setState('idle', 'Nothing was heard. Try again a little closer to the microphone.'); return; }
        prompt.value = (prompt.value ? prompt.value.replace(/\s+$/, '') + '\n\n' : '') + j.text;
        prompt.dispatchEvent(new Event('input'));
        prompt.focus();
        setState('idle', 'Added to your request. Read it over, then draft the plan.');
      }).catch(function (err) { setState('error', err.message || 'Something went wrong.'); });
    };
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder)) {
      btn.disabled = true;
      status.textContent = 'Recording needs a recent browser on a secure (https) page.';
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
        setState('error', err && err.name === 'NotAllowedError'
          ? 'The microphone is blocked. Allow it in the address bar, then try again.'
          : 'No microphone was found.');
      });
    });
  }

  /* plan review: add and remove rows */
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
})();
`;
