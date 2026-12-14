/**
 * Design system for Project Pulse: tokens, components, icons, Calendar/Kanban styles,
 * Task Detail & Proof modal, and the Two-Way Gemini Live Voice Agent client.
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

const ICON_PATHS: Record<string, string> = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  calendar:
    '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  tasks:
    '<path d="m3.5 6 1.5 1.5L8 4.5M3.5 12.5 5 14l3-3M3.5 19 5 20.5l3-3M11.5 6h9M11.5 12.5h9M11.5 19h9"/>',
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
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export const BRAND_MARK = `<svg class="brand-mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="8" fill="#16181d"/><path d="M4.5 14.5h4.2l2.6-6.5 3.6 12 2.6-5.5h5" fill="none" stroke="#5eead4" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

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

export function companySlug(company: string | null | undefined): string {
  const s = (company ?? '').toLowerCase();
  if (s.includes('fcb')) return 'fcb';
  if (s.includes('esquire')) return 'esquire';
  if (s.includes('fracture')) return 'fracture';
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
  --ground:#f6f5f2; --surface:#fff; --surface-2:#faf9f7;
  --ink:#16181d; --ink-2:#3d424b; --muted:#666b74;
  --line:#e7e5e0; --line-strong:#d3d0c8;
  --accent:#0f766e; --accent-ink:#0b5a54; --accent-soft:#e2f3f0;
  --green:#17703a; --green-soft:#e4f3e9;
  --amber:#8f5400; --amber-soft:#fcf0d6;
  --red:#b42318; --red-soft:#fdeceb;
  --blue:#1d5a9e; --blue-soft:#e5eefa;
  --fcb:#9f1239; --fcb-soft:#ffe4e6;
  --esq:#1e3a8a; --esq-soft:#e0e7ff;
  --frac:#065f46; --frac-soft:#d1fae5;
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
pre.codebox{font:12.5px/1.5 var(--mono);background:#16181d;color:#f3f4f6;padding:12px 14px;border-radius:var(--r-sm);overflow-x:auto;margin:8px 0 0}
h1,h2,h3{margin:0;letter-spacing:-.02em;line-height:1.2}
.muted{color:var(--muted)}
.small{font-size:13px}
.num{font-variant-numeric:tabular-nums}

/* shell */
.app{display:grid;grid-template-columns:256px minmax(0,1fr);min-height:100vh}
.side{position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:16px;padding:18px 14px;background:var(--surface);border-right:1px solid var(--line);overflow-y:auto}
.brand{display:flex;align-items:center;gap:10px;padding:2px 8px;font-weight:650;font-size:17px;letter-spacing:-.02em;color:var(--ink);background:none}
.side .btn{width:100%}
.side-nav{display:flex;flex-direction:column;gap:16px}
.nav-group{display:flex;flex-direction:column;gap:2px}
.nav-label{padding:0 10px 4px;font-size:11px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--muted)}
.nav-link{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:var(--r-sm);color:var(--ink-2);font-weight:500;font-size:14.5px;background:none;transition:background .14s,color .14s}
.nav-link:hover{background:var(--surface-2);color:var(--ink)}
.nav-link[aria-current=page]{background:var(--ink);color:#fff}
.nav-link .count{margin-left:auto;min-width:22px;padding:1px 7px;border-radius:999px;background:var(--red);color:#fff;font-size:12px;font-weight:600;text-align:center}
.nav-link[aria-current=page] .count{background:#fff;color:var(--ink)}
.side-foot{margin-top:auto;padding:12px;border-radius:var(--r-sm);background:var(--surface-2);border:1px solid var(--line);font-size:12.5px;color:var(--muted)}
.mode{display:inline-flex;align-items:center;gap:7px;font-weight:600;color:var(--ink)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--green)}
.mode.dry .dot{background:#d99a14}
.user-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;margin-top:8px;border-top:1px solid var(--line)}
.content{min-width:0}
.top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 20px;padding:28px 32px 6px;max-width:1320px;margin:0 auto}
.top h1{font-size:27px;font-weight:650}
.top p{margin:4px 0 0;color:var(--muted)}
main{display:flex;flex-direction:column;gap:20px;padding:18px 32px 90px;max-width:1320px;margin:0 auto}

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

/* cards, chips, pills, stats */
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);padding:20px;box-shadow:var(--shadow);min-width:0}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap}
.card-head h2,.card-head h3{font-size:16px;font-weight:650}
.empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:34px 16px;text-align:center;color:var(--muted)}
.empty strong{color:var(--ink);font-weight:600}
.pill{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.pill-green{background:var(--green-soft);color:var(--green)}
.pill-amber{background:var(--amber-soft);color:var(--amber)}
.pill-red{background:var(--red-soft);color:var(--red)}
.pill-blue{background:var(--blue-soft);color:var(--blue)}
.pill-gray{background:#eceae5;color:#4a4f58}
.co-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:6px;font-size:11.5px;font-weight:650;white-space:nowrap}
.co-fcb{background:var(--fcb-soft);color:var(--fcb)}
.co-esquire{background:var(--esq-soft);color:var(--esq)}
.co-fracture{background:var(--frac-soft);color:var(--frac)}
.co-none{background:#eceae5;color:#4a4f58}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:14px}
.stat{display:flex;flex-direction:column;gap:2px;padding:16px 18px;background:var(--surface);border:1px solid var(--line);border-radius:var(--r);color:var(--ink);transition:transform .16s,box-shadow .16s;background-image:none}
a.stat:hover{transform:translateY(-2px);box-shadow:var(--shadow)}
.stat .label{font-size:13px;color:var(--muted);font-weight:500}
.stat .value{font-size:28px;font-weight:650;letter-spacing:-.03em;line-height:1.15;font-variant-numeric:tabular-nums}
.stat .sub{font-size:12.5px;color:var(--muted)}
.stat.alert .value{color:var(--red)}
.avatar{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;background:hsl(var(--h) 45% 90%);color:hsl(var(--h) 55% 26%);font-size:11px;font-weight:650;flex:none}
.who{display:inline-flex;align-items:center;gap:8px;min-width:0}
.notice{display:flex;align-items:flex-start;gap:10px;padding:13px 16px;border-radius:var(--r-sm);font-weight:500}
.notice.ok{background:var(--green-soft);color:var(--green)}
.notice.warn{background:var(--amber-soft);color:var(--amber)}
.notice.err{background:var(--red-soft);color:var(--red)}
.cols{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:20px}
.chips{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.chip{padding:6px 13px;border-radius:999px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink-2);font-weight:550;font-size:13px;background-image:none;transition:background .14s,border-color .14s}
.chip:hover{background-color:var(--surface-2)}
.chip[aria-current=true]{background:var(--ink);border-color:var(--ink);color:#fff}
.toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}

/* tables */
.table-wrap{overflow-x:auto;margin:0 -6px}
table{width:100%;border-collapse:collapse;font-size:14px}
th{padding:8px 12px;text-align:left;font-size:11.5px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);white-space:nowrap}
td{padding:12px;border-top:1px solid var(--line);vertical-align:top}
tbody tr{transition:background .12s}
tbody tr:hover{background:var(--surface-2)}
tr.row-overdue td:first-child{box-shadow:inset 3px 0 0 var(--red)}
td .title{font-weight:600;color:var(--ink)}
td .sub{color:var(--muted);font-size:12.5px;margin-top:2px}
.tone-overdue{color:var(--red);font-weight:600}
.tone-soon{color:var(--amber);font-weight:600}
.tone-later,.tone-none{color:var(--ink-2)}

/* forms */
label.f{display:flex;flex-direction:column;gap:5px;font-size:13px;font-weight:600;color:var(--ink-2)}
input[type=text],input[type=email],input[type=url],input[type=date],input[type=number],input[type=password],select,textarea{width:100%;padding:9px 11px;border:1px solid var(--line-strong);border-radius:var(--r-sm);background:var(--surface);color:var(--ink);font:400 14.5px/1.4 var(--font);transition:border-color .14s,box-shadow .14s}
input:hover,select:hover,textarea:hover{border-color:#b9b5aa}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(15,118,110,.18)}
textarea{resize:vertical;min-height:74px}
.hint{font-size:12.5px;font-weight:400;color:var(--muted)}
.hint.warn{color:var(--amber);font-weight:550}
.inline-form{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.inline-form input,.inline-form select{width:auto}
.filter-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;margin-bottom:14px}
.filter-bar label.f{width:auto;min-width:140px}
.checks-row{display:flex;flex-wrap:wrap;gap:10px}
.chk{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:500;cursor:pointer}

/* composer */
.composer{padding:0;overflow:hidden;transition:box-shadow .16s,border-color .16s}
.composer:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px rgba(15,118,110,.14),var(--shadow)}
.composer-top{padding:20px 24px 6px;display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap}
.composer-top h2{font-size:20px;font-weight:650}
.composer-top p{margin:4px 0 0;color:var(--muted);font-size:14px}
.composer textarea{border:none;border-radius:0;box-shadow:none!important;padding:12px 24px 8px;min-height:110px;max-height:320px;font-size:16.5px;line-height:1.55;resize:none}
.composer-opts{display:flex;flex-wrap:wrap;gap:10px;padding:0 24px 12px;align-items:center}
.composer-opts select{width:auto;padding:6px 10px;font-size:13.5px}
.composer-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;border-top:1px solid var(--line);background:var(--surface-2)}
.composer-bar .left{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.rec-btn{display:inline-flex;align-items:center;gap:8px;padding:8px 14px 8px 11px;border-radius:999px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);font:600 13.5px/1 var(--font);cursor:pointer;transition:background .14s,transform .14s,border-color .14s}
.rec-btn:hover{background:var(--surface-2);transform:translateY(-1px)}
[data-state=recording] .rec-btn{background:var(--red-soft);border-color:#efc4c0;color:var(--red)}
[data-state=recording] .rec-btn .icon{animation:pulse 1.2s ease-in-out infinite}
[data-state=working] .rec-btn{opacity:.6;pointer-events:none}
@keyframes pulse{50%{opacity:.35}}
.rec-status{font-size:13px;color:var(--muted);min-width:0}
[data-state=error] .rec-status{color:var(--red);font-weight:550}
.examples{display:flex;flex-wrap:wrap;gap:8px;padding:0 24px 12px}
.example{padding:5px 11px;border-radius:999px;border:1px dashed var(--line-strong);background:none;color:var(--ink-2);font:500 12.5px var(--font);cursor:pointer;text-align:left}
.example:hover{background:var(--surface-2)}

/* plan review */
.plan-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;align-items:flex-start;margin-bottom:6px}
.plan-list{list-style:none;margin:16px 0 0;padding:0;display:flex;flex-direction:column;gap:14px;counter-reset:row}
.plan-row{position:relative;display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:14px;padding:18px;border:1px solid var(--line);border-radius:var(--r);background:var(--surface-2);counter-increment:row}
.plan-row::before{content:counter(row);display:grid;place-items:center;width:30px;height:30px;margin-top:20px;border-radius:50%;background:var(--ink);color:#fff;font-weight:650;font-size:13.5px}
.plan-row.is-skipped{opacity:.5;counter-increment:none}
.plan-row.is-skipped::before{content:"–";background:var(--muted)}
.plan-fields{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}
.plan-fields .title-f,.plan-fields .wide{grid-column:1/-1}
.plan-fields .col-3{grid-column:span 3}
.plan-fields .col-2{grid-column:span 2}
.plan-row .remove{align-self:start;margin-top:22px}
.plan-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-top:20px;padding-top:18px;border-top:1px solid var(--line)}
.plan-actions .group{display:flex;gap:10px;flex-wrap:wrap}
.request-box{margin:10px 0 0;padding:10px 14px;border-radius:var(--r-sm);background:var(--surface-2);border:1px solid var(--line);color:var(--ink-2);white-space:pre-wrap;font-size:13.5px}

/* Calendar UI */
.cal-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.cal-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));border-top:1px solid var(--line);border-left:1px solid var(--line);border-radius:var(--r);overflow:hidden;background:var(--surface)}
.cal-dow{padding:9px 10px;font-size:11.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);background:var(--surface-2);border-right:1px solid var(--line);border-bottom:1px solid var(--line);text-align:center}
.cal-day{min-height:132px;padding:8px;border-right:1px solid var(--line);border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:6px;background:var(--surface);position:relative}
.cal-day.is-weekend{background:#faf8f5}
.cal-day.is-out{background:#f3f1ec;color:var(--muted)}
.cal-day.is-today{box-shadow:inset 0 2px 0 var(--accent);background:#f4fbf9}
.cal-day-top{display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:12.5px;font-weight:650}
.cal-add{opacity:.45;font-size:12px;padding:1px 6px;border-radius:6px;border:1px solid transparent;background:none;cursor:pointer;color:var(--ink-2)}
.cal-day:hover .cal-add{opacity:1;border-color:var(--line-strong);background:var(--surface)}
.cal-chip{display:flex;flex-direction:column;gap:2px;padding:5px 7px;border-radius:7px;font-size:12px;border:1px solid var(--line);background:var(--surface-2);color:var(--ink);text-align:left;cursor:pointer;transition:transform .12s,box-shadow .12s;text-decoration:none;background-image:none}
.cal-chip:hover{transform:translateY(-1px);box-shadow:0 2px 6px rgba(0,0,0,.08)}
.cal-chip.co-fcb{border-left:3px solid var(--fcb);background:#fff5f6}
.cal-chip.co-esquire{border-left:3px solid var(--esq);background:#f5f7ff}
.cal-chip.co-fracture{border-left:3px solid var(--frac);background:#f2fbf7}
.cal-chip.is-overdue{border-color:#efc4c0;background:var(--red-soft)}
.cal-chip.is-done{opacity:.6;text-decoration:line-through}
.cal-chip-title{font-weight:600;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cal-chip-meta{font-size:11px;color:var(--muted);display:flex;justify-content:space-between;gap:4px}

/* Kanban */
.kanban{display:grid;grid-template-columns:repeat(5,minmax(230px,1fr));gap:14px;overflow-x:auto;padding-bottom:8px}
.kanban-col{background:var(--surface-2);border:1px solid var(--line);border-radius:var(--r);padding:12px;display:flex;flex-direction:column;gap:10px;min-height:280px}
.kanban-col-head{display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:700;padding:2px 4px}
.kanban-card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-sm);padding:11px 12px;display:flex;flex-direction:column;gap:7px;box-shadow:0 1px 2px rgba(22,24,29,.04);cursor:pointer;text-decoration:none;color:var(--ink);background-image:none}
.kanban-card:hover{border-color:var(--accent);transform:translateY(-1px)}
.kanban-card.is-overdue{border-left:3px solid var(--red)}
.kanban-card-title{font-weight:600;font-size:13.5px;line-height:1.3}
.kanban-card-meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between;font-size:12px;color:var(--muted)}

/* Task Detail Drawer/Modal */
dialog.task-dialog{border:none;border-radius:var(--r);padding:0;width:min(760px,95vw);max-height:90vh;box-shadow:0 24px 60px rgba(0,0,0,.22);background:var(--surface);color:var(--ink)}
dialog.task-dialog::backdrop{background:rgba(22,24,29,.45);backdrop-filter:blur(2px)}
.dlg-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 22px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--surface);z-index:2}
.dlg-body{padding:20px 22px;display:flex;flex-direction:column;gap:18px;overflow-y:auto}
.dlg-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.subtask-item{display:flex;align-items:center;gap:9px;padding:6px 10px;border-radius:8px;background:var(--surface-2);border:1px solid var(--line)}
.subtask-item.done span{text-decoration:line-through;color:var(--muted)}
.comment-item{padding:10px 12px;border-radius:8px;background:var(--surface-2);border:1px solid var(--line);font-size:13.5px}

/* lists & review */
.rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.rows li{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:11px 0;border-top:1px solid var(--line)}
.rows li:first-child{border-top:none;padding-top:2px}
.rows .main{min-width:0;display:flex;flex-direction:column;gap:2px}
.rows .main .title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rows .meta{flex:none;text-align:right;font-size:13px}
.evidence{display:grid;gap:10px;margin:14px 0}
.evidence dt{font-size:12px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin-bottom:2px}
.evidence dd{margin:0}
.review-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding-top:14px;border-top:1px solid var(--line)}
.review-actions .inline-form{flex:1;min-width:260px}
.review-actions .inline-form input{flex:1;min-width:180px}
.settings{display:grid;gap:16px;max-width:760px}

/* Voice Agent Floating Dock */
.va-fab{position:fixed;right:22px;bottom:22px;z-index:40;display:inline-flex;align-items:center;gap:9px;padding:12px 18px;border-radius:999px;border:1px solid var(--ink);background:var(--ink);color:#fff;font:600 14px/1 var(--font);box-shadow:0 10px 28px rgba(22,24,29,.25);cursor:pointer;transition:transform .15s}
.va-fab:hover{transform:translateY(-2px)}
.va-fab .va-dot{width:9px;height:9px;border-radius:50%;background:#5eead4}
.va-dock{position:fixed;right:20px;bottom:20px;z-index:50;width:min(400px,calc(100vw - 24px));max-height:82vh;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--line-strong);border-radius:18px;box-shadow:0 20px 50px rgba(22,24,29,.24);overflow:hidden}
.va-dock[hidden],.va-fab[hidden]{display:none!important}
.va-head{display:flex;align-items:center;gap:12px;padding:14px 16px;background:#16181d;color:#fff}
.va-orb{width:42px;height:42px;border-radius:50%;border:2px solid #5eead4;background:#0f766e;color:#fff;display:grid;place-items:center;cursor:pointer;flex:none;transition:transform .15s,box-shadow .15s}
.va-orb.live{background:#dc2626;border-color:#fca5a5;box-shadow:0 0 0 6px rgba(220,38,38,.25)}
.va-orb.speaking{background:#0f766e;border-color:#5eead4;box-shadow:0 0 0 8px rgba(94,234,212,.28)}
.va-head-info{flex:1;min-width:0}
.va-head-info b{display:block;font-size:14.5px}
.va-head-info span{display:block;font-size:12px;color:#cbd5e1}
.va-close{background:none;border:none;color:#cbd5e1;font-size:20px;cursor:pointer;padding:4px 8px}
.va-log{flex:1;min-height:180px;max-height:310px;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:8px;background:var(--surface-2)}
.va-msg{margin:0;padding:8px 11px;border-radius:10px;font-size:13.5px;line-height:1.4;max-width:92%}
.va-msg.you{align-self:flex-end;background:var(--ink);color:#fff}
.va-msg.pulse{align-self:flex-start;background:var(--surface);border:1px solid var(--line);color:var(--ink)}
.va-msg.tool{align-self:flex-start;background:var(--accent-soft);color:var(--accent-ink);font-size:12px;font-weight:600}
.va-msg.err{align-self:flex-start;background:var(--red-soft);color:var(--red);font-size:12.5px}
.va-proof{padding:10px 14px;border-top:1px solid var(--line);background:#faf9f7;display:flex;flex-direction:column;gap:7px}
.va-form{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--line);background:var(--surface)}
.va-form input{flex:1;padding:8px 10px;font-size:13.5px}
.va-meter{height:3px;background:#e5e7eb;width:100%;overflow:hidden}
.va-meter>div{height:100%;width:0%;background:#0f766e;transition:width .06s linear}

/* sign-in */
.login{min-height:100vh;display:grid;place-items:center;padding:24px}
.login .card{width:100%;max-width:430px;padding:32px;display:flex;flex-direction:column;gap:18px}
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
  .nav-link{white-space:nowrap;padding:8px 11px}
  .top,main{padding-left:16px;padding-right:16px}
  .cal-grid{grid-template-columns:1fr}
  .cal-dow{display:none}
  .cal-day{min-height:auto}
}
@media (max-width:720px){
  .plan-row{grid-template-columns:1fr}
  .plan-row::before{margin-top:0}
  .plan-row .remove{margin-top:0;justify-self:start}
  .plan-fields .col-3,.plan-fields .col-2{grid-column:1/-1}
  table.stack thead{display:none}
  table.stack tr{display:block;border-top:1px solid var(--line);padding:10px 4px}
  table.stack td{display:flex;gap:12px;justify-content:space-between;border:none;padding:4px 8px}
  table.stack td::before{content:attr(data-label);color:var(--muted);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.05em;flex:none;padding-top:2px}
  table.stack td>*{text-align:right}
}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation:none!important;transition:none!important}
}
`;

export const CLIENT_JS = String.raw`
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* busy submit buttons */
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

  /* copy buttons */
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

  /* composer */
  var prompt = $('[data-prompt]');
  if (prompt) {
    var grow = function () {
      prompt.style.height = 'auto';
      prompt.style.height = Math.min(prompt.scrollHeight, 320) + 'px';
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

  /* push-to-record dictation in composer */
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

  /* plan review add/remove rows */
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

  /* Task detail & Quick-add dialogs */
  var taskDlg = $('#task-dialog');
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

  /* Two-Way Gemini Live Voice Agent Dock */
  var fab = $('#va-fab');
  var dock = $('#va-dock');
  if (fab && dock) {
    var closeDock = $('#va-close', dock);
    var orb = $('#va-orb', dock);
    var stateEl = $('#va-state', dock);
    var logEl = $('#va-log', dock);
    var meterEl = $('#va-meter-bar', dock);
    var form = $('#va-form', dock);
    var input = $('#va-input', dock);
    var proofToggle = $('#va-proof-toggle', dock);
    var proofPanel = $('#va-proof-panel', dock);
    var proofForm = $('#va-proof-form', dock);
    var openVoiceBtns = $$('[data-open-voice]');

    var ws = null, mic = null, capCtx = null, outCtx = null, workletNode = null;
    var pending = [], held = 0, nextAt = 0, playing = [], liveOn = false, liveTextNode = null;
    var CAPTURE_HZ = 16000, PLAYBACK_HZ = 24000, FRAME = 640;

    function addLine(cls, txt) {
      var p = document.createElement('p');
      p.className = 'va-msg ' + cls;
      p.textContent = txt;
      logEl.appendChild(p);
      logEl.scrollTop = logEl.scrollHeight;
      return p;
    }

    function setOrb(mode, label) {
      orb.className = 'va-orb' + (mode ? ' ' + mode : '');
      stateEl.textContent = label;
    }

    function flushPlayback() {
      for (var i = 0; i < playing.length; i++) { try { playing[i].stop(); } catch (e) {} }
      playing = [];
      nextAt = outCtx ? outCtx.currentTime : 0;
    }

    function playPcm(buf) {
      if (!outCtx) return;
      var pcm = new Int16Array(buf);
      if (!pcm.length) return;
      var audio = outCtx.createBuffer(1, pcm.length, PLAYBACK_HZ);
      var ch = audio.getChannelData(0);
      for (var i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
      var src = outCtx.createBufferSource();
      src.buffer = audio;
      src.connect(outCtx.destination);
      var at = Math.max(outCtx.currentTime + 0.06, nextAt);
      src.start(at);
      nextAt = at + audio.duration;
      playing.push(src);
      src.onended = function () { playing = playing.filter(function (s) { return s !== src; }); };
      setOrb('speaking', 'Pulse is speaking…');
    }

    function stopLive() {
      liveOn = false;
      liveTextNode = null;
      flushPlayback();
      if (workletNode) { try { workletNode.port.close(); workletNode.disconnect(); } catch (e) {} }
      if (mic) mic.getTracks().forEach(function (t) { t.stop(); });
      if (capCtx) capCtx.close().catch(function () {});
      if (outCtx) outCtx.close().catch(function () {});
      if (ws) { try { ws.close(); } catch (e) {} }
      ws = null; mic = null; capCtx = null; outCtx = null; workletNode = null;
      if (meterEl) meterEl.style.width = '0%';
      setOrb('', 'Tap mic to talk live, or type below');
    }

    function startLive() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof AudioContext === 'undefined') {
        addLine('err', 'Live audio requires Chrome, Edge, or Safari over HTTPS/localhost.');
        return;
      }
      setOrb('live', 'Connecting live voice…');
      var proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(proto + '://' + location.host + '/v1/voice');
      ws.binaryType = 'arraybuffer';

      ws.onmessage = function (e) {
        if (e.data instanceof ArrayBuffer) { playPcm(e.data); return; }
        var v; try { v = JSON.parse(e.data); } catch (err) { return; }
        if (v.type === 'ready') {
          liveOn = true;
          setOrb('live', 'Listening — speak naturally');
        } else if (v.type === 'heard' && v.text) {
          if (input) input.value = v.text;
        } else if (v.type === 'said' && v.text) {
          if (!liveTextNode) liveTextNode = addLine('pulse', '');
          liveTextNode.textContent += v.text;
          logEl.scrollTop = logEl.scrollHeight;
        } else if (v.type === 'tool') {
          liveTextNode = null;
          addLine('tool', (v.ok ? '✓ ' : '✗ ') + v.name + (v.summary ? ': ' + v.summary : ''));
        } else if (v.type === 'interrupted') {
          liveTextNode = null;
          flushPlayback();
        } else if (v.type === 'turn_end') {
          liveTextNode = null;
          if (liveOn) setOrb('live', 'Listening — speak naturally');
        } else if (v.type === 'error') {
          addLine('err', v.message || 'Live voice failed.');
          stopLive();
        }
      };

      ws.onerror = function () { addLine('err', 'Voice socket connection failed.'); stopLive(); };
      ws.onclose = function () { if (liveOn) stopLive(); };

      ws.onopen = function () {
        navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true }
        }).then(function (stream) {
          mic = stream;
          capCtx = new AudioContext({ sampleRate: CAPTURE_HZ });
          return capCtx.audioWorklet.addModule('/assets/worklet.js').then(function () {
            var src = capCtx.createMediaStreamSource(stream);
            workletNode = new AudioWorkletNode(capCtx, 'pulse-cap');
            workletNode.port.onmessage = function (ev) {
              var d = ev.data;
              if (meterEl) meterEl.style.width = Math.min(100, Math.round(d.peak * 220)) + '%';
              pending.push(d.pcm);
              held += d.pcm.length;
              if (held < FRAME) return;
              var out = new Int16Array(held), at = 0;
              for (var i = 0; i < pending.length; i++) { out.set(pending[i], at); at += pending[i].length; }
              pending = []; held = 0;
              if (ws && ws.readyState === WebSocket.OPEN) ws.send(out.buffer);
            };
            src.connect(workletNode);
            var mute = capCtx.createGain(); mute.gain.value = 0;
            workletNode.connect(mute).connect(capCtx.destination);
            outCtx = new AudioContext({ sampleRate: PLAYBACK_HZ });
            return outCtx.resume();
          });
        }).catch(function () {
          addLine('err', 'Microphone permission denied or unavailable.');
          stopLive();
        });
      };
    }

    function openDock(autoStart) {
      dock.hidden = false;
      fab.hidden = true;
      if (autoStart && !ws) startLive();
    }
    fab.addEventListener('click', function () { openDock(false); });
    openVoiceBtns.forEach(function (b) { b.addEventListener('click', function () { openDock(true); }); });
    closeDock.addEventListener('click', function () { stopLive(); dock.hidden = true; fab.hidden = false; });
    orb.addEventListener('click', function () { if (ws) stopLive(); else startLive(); });

    if (form && input) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var msg = input.value.trim();
        if (!msg) return;
        input.value = '';
        addLine('you', msg);
        if (ws && ws.readyState === WebSocket.OPEN && liveOn) {
          ws.send(JSON.stringify({ type: 'text', text: msg }));
          return;
        }
        setOrb('', 'Thinking…');
        fetch('/app/assistant/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: msg })
        }).then(function (r) { return r.json(); })
          .then(function (j) {
            if (Array.isArray(j.toolsUsed)) {
              j.toolsUsed.forEach(function (t) {
                addLine('tool', (t.ok ? '✓ ' : '✗ ') + t.name + ': ' + t.summary);
              });
            }
            addLine('pulse', j.reply || j.error || 'Done.');
            setOrb('', 'Tap mic to talk live, or type below');
          })
          .catch(function () {
            addLine('err', 'Assistant request failed.');
            setOrb('', 'Tap mic to talk live, or type below');
          });
      });
    }

    if (proofToggle && proofPanel) {
      proofToggle.addEventListener('click', function () {
        proofPanel.hidden = !proofPanel.hidden;
      });
    }

    if (proofForm) {
      proofForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var fd = new FormData(proofForm);
        var taskId = String(fd.get('taskId') || '');
        if (!taskId) { addLine('err', 'Choose a task first.'); return; }
        addLine('you', 'Uploading proof for selected task…');
        fetch('/app/tasks/proof-json', { method: 'POST', body: fd })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!j.ok) { addLine('err', j.error || 'Proof upload failed.'); return; }
            var msg = 'Proof verdict (' + j.outcome + '): ' + j.summary;
            addLine('tool', msg);
            proofPanel.hidden = true;
            proofForm.reset();
            if (ws && ws.readyState === WebSocket.OPEN && liveOn) {
              ws.send(JSON.stringify({ type: 'text', text: 'I just uploaded proof of work. Result: ' + msg + '. Confirm this briefly.' }));
            }
          })
          .catch(function () { addLine('err', 'Could not upload proof.'); });
      });
    }
  }
})();
`;
