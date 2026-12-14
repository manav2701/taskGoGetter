/**
 * Neo-Brutalist design system for Project Pulse:
 * - Palette: #ffe17c (Yellow), #171e19 (Charcoal), #b7c6c2 (Sage), #ffffff (White), #000000 (Black)
 * - 2px solid #000000 borders, 0-blur hard offset shadows (4px / 8px / 12px), push-button translate press
 * - Cabinet Grotesk headings + Satoshi body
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

export const FONTS_HEAD = `<link rel="preconnect" href="https://api.fontshare.com">
<link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=cabinet-grotesk@700,800&f[]=satoshi@400,500,700&display=swap">`;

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
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** 10x10 (40px) black square containing a #ffe17c lightning bolt. */
export const BRAND_MARK = `<span class="brand-box" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="#ffe17c" stroke="#ffe17c" stroke-width="1.5" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span>`;

export function avatar(name: string, _id = '', avatarUrl?: string | null): string {
  const safeSrc =
    typeof avatarUrl === 'string' && /^https:\/\//i.test(avatarUrl) ? avatarUrl : null;
  if (safeSrc) {
    return `<img class="avatar-img" src="${escapeHtml(safeSrc)}" alt="${escapeHtml(name)}">`;
  }
  const label = name.trim() || '?';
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
  --yellow:#ffe17c;
  --charcoal:#171e19;
  --sage:#b7c6c2;
  --dark-gray:#272727;
  --surface:#ffffff;
  --muted-surface:#f4f4f5;
  --ink:#000000;
  --muted:#3f4440;
  --star:#ffbc2e;
  --border:2px solid #000000;
  --shadow-4:4px 4px 0px 0px #000000;
  --shadow-8:8px 8px 0px 0px #000000;
  --shadow-12:12px 12px 0px 0px #000000;
  --r:16px;
  --r-btn:12px;
  --r-sm:10px;
  --head:"Cabinet Grotesk","Inter","Segoe UI",system-ui,sans-serif;
  --font:"Satoshi","Inter","Segoe UI",system-ui,sans-serif;
  --mono:ui-monospace,"Cascadia Mono","SF Mono",Consolas,monospace;
  --ease:cubic-bezier(0.175,0.885,0.32,1.275);
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;
  background-color:var(--yellow);
  background-image:radial-gradient(rgba(0,0,0,0.10) 1.5px,transparent 1.5px);
  background-size:32px 32px;
  color:var(--ink);
  font:500 15px/1.5 var(--font);
  -webkit-font-smoothing:antialiased;
}
a{color:var(--ink);text-decoration:underline;text-underline-offset:3px;font-weight:700}
a:hover{opacity:.85}
:focus-visible{outline:2px solid #000;outline-offset:3px}
.skip{position:absolute;left:-999px;top:8px;background:#000;color:#ffe17c;padding:8px 14px;border:2px solid #000;border-radius:10px;z-index:100;text-decoration:none}
.skip:focus{left:8px}
.icon{flex:none;vertical-align:middle}
code{font:12.5px var(--mono);background:var(--muted-surface);border:2px solid #000;padding:1px 6px;border-radius:6px;color:#000}
pre.codebox{font:12.5px/1.5 var(--mono);background:var(--charcoal);color:#ffe17c;padding:14px 16px;border:2px solid #000;border-radius:var(--r-btn);box-shadow:var(--shadow-4);overflow-x:auto;margin:8px 0 0}
h1,h2,h3{margin:0;font-family:var(--head);font-weight:800;letter-spacing:-0.04em;line-height:1.05}
.stroke-word{color:transparent;-webkit-text-stroke:2px #000000}
.muted{color:var(--muted)}
.small{font-size:13px}
.num{font-variant-numeric:tabular-nums}

/* Top fixed Neo-Brutalist header + App Shell */
.topbar{
  position:sticky;top:0;z-index:40;height:80px;
  background:var(--yellow);border-bottom:2px solid #000;
  display:flex;align-items:center;justify-content:space-between;gap:16px;
  padding:0 24px;
}
.brand{display:inline-flex;align-items:center;gap:12px;font-family:var(--head);font-weight:800;font-size:21px;letter-spacing:-0.04em;color:#000;text-decoration:none;flex:none}
.brand-box{display:grid;place-items:center;width:40px;height:40px;background:#000;border:2px solid #000;border-radius:10px;flex:none}
.top-links{display:flex;align-items:center;gap:6px;overflow-x:auto;scrollbar-width:none;padding:4px 2px}
.top-link{
  display:inline-flex;align-items:center;gap:6px;padding:7px 12px;
  border:2px solid transparent;border-radius:var(--r-btn);
  font:700 13.5px/1 var(--font);color:#000;text-decoration:none;white-space:nowrap;
  transition:all .16s var(--ease);
}
.top-link:hover{background:#fff;border-color:#000;box-shadow:4px 4px 0 0 #000;transform:translate(-2px,-2px);opacity:1}
.top-link[aria-current=page]{background:var(--charcoal);color:#ffe17c;border-color:#000;box-shadow:4px 4px 0 0 #000}
.top-link .count{padding:1px 7px;border-radius:8px;background:#ffe17c;color:#000;border:2px solid #000;font-size:11px;font-weight:800}
.top-actions{display:flex;align-items:center;gap:10px;flex:none}

.app{display:grid;grid-template-columns:248px minmax(0,1fr);min-height:calc(100vh - 80px)}
.side{
  position:sticky;top:80px;height:calc(100vh - 80px);
  display:flex;flex-direction:column;gap:14px;padding:18px 14px;
  background:var(--charcoal);color:#fff;border-right:2px solid #000;overflow-y:auto;
}
.side-nav{display:flex;flex-direction:column;gap:16px}
.nav-group{display:flex;flex-direction:column;gap:4px}
.nav-label{padding:0 10px 4px;font-family:var(--head);font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--sage)}
.nav-link{
  display:flex;align-items:center;gap:10px;padding:9px 11px;
  border:2px solid transparent;border-radius:var(--r-btn);
  color:#fff;font-weight:700;font-size:14px;text-decoration:none;
  transition:all .18s var(--ease);
}
.nav-link:hover{background:var(--dark-gray);border-color:#ffe17c;color:#ffe17c;opacity:1}
.nav-link[aria-current=page]{background:var(--yellow);color:#000;border:2px solid #000;box-shadow:4px 4px 0 0 #000}
.nav-link .count{margin-left:auto;min-width:22px;padding:1px 7px;border-radius:8px;background:var(--yellow);color:#000;border:2px solid #000;font-size:11.5px;font-weight:800;text-align:center}
.nav-link[aria-current=page] .count{background:#171e19;color:#ffe17c}
.side-foot{
  margin-top:auto;padding:12px;border-radius:var(--r-btn);
  background:var(--dark-gray);border:2px solid var(--sage);font-size:12.5px;color:#fff;
}
.mode{display:inline-flex;align-items:center;gap:7px;font-family:var(--head);font-weight:800;color:var(--yellow)}
.dot{width:9px;height:9px;border-radius:50%;background:var(--sage);border:2px solid #000}
.mode.dry .dot{background:var(--yellow)}
.user-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;margin-top:8px;border-top:2px solid #000}

.content{min-width:0}
.top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:14px 20px;padding:24px 28px 8px;max-width:1360px;margin:0 auto}
.top h1{font-size:34px;font-weight:800;color:#000}
.top p{margin:4px 0 0;color:var(--charcoal);font-weight:500}
main{display:flex;flex-direction:column;gap:22px;padding:16px 28px 96px;max-width:1360px;margin:0 auto}

/* Neo-Brutalist Push Buttons (<= 12px radius, 2px border, 0-blur hard shadow) */
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  padding:10px 18px;border:2px solid #000;border-radius:var(--r-btn);
  background:#000;color:#fff;font:700 14px/1.2 var(--font);
  box-shadow:var(--shadow-4);cursor:pointer;text-decoration:none;
  transition:all .2s var(--ease);
}
.btn:hover{transform:translate(4px,4px);box-shadow:0 0 0 0 #000;color:#ffe17c;opacity:1}
.btn:active{transform:translate(4px,4px);box-shadow:0 0 0 0 #000}
.btn.big{padding:14px 26px;font-size:15.5px;box-shadow:var(--shadow-8)}
.btn.big:hover{transform:translate(4px,4px);box-shadow:var(--shadow-4)}
.btn.secondary{background:#fff;color:#000}
.btn.secondary:hover{background:var(--sage);color:#000}
.btn.yellow{background:var(--yellow);color:#000}
.btn.yellow:hover{background:#fff;color:#000}
.btn.quiet{background:var(--muted-surface);color:#000}
.btn.quiet:hover{background:var(--yellow)}
.btn.danger{background:var(--charcoal);color:var(--yellow)}
.btn.danger:hover{background:#000;color:#fff}
.btn.small{padding:7px 12px;font-size:13px;border-radius:10px}
.btn[disabled],.btn[aria-disabled=true]{opacity:.55;cursor:not-allowed;transform:none;box-shadow:var(--shadow-4)}
.btn.busy{position:relative;color:transparent!important}
.btn.busy::after{content:"";position:absolute;width:16px;height:16px;border:2px solid rgba(255,255,255,.4);border-top-color:#ffe17c;border-radius:50%;animation:spin .7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}

/* Browser Mockup Container */
.browser-box{background:#fff;border:2px solid #000;border-radius:var(--r);box-shadow:var(--shadow-12);overflow:hidden}
.browser-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 16px;background:#000;color:#fff;border-bottom:2px solid #000}
.browser-dots{display:flex;align-items:center;gap:7px}
.b-dot{width:12px;height:12px;border-radius:50%;display:inline-block}
.b-red{background:#ff5f57}
.b-yel{background:#febc2e}
.b-grn{background:#28c840}
.browser-title{font:700 12px var(--mono);letter-spacing:.05em;color:var(--sage);text-transform:uppercase}

/* Cards, Pills, Bento & How-It-Works Flow */
.card{background:#fff;border:2px solid #000;border-radius:var(--r);padding:20px;box-shadow:var(--shadow-8);min-width:0}
.card-sage{background:var(--sage)}
.card-yellow{background:var(--yellow)}
.card-dark{background:var(--charcoal);color:#fff}
.card-dark .muted{color:var(--sage)}
.card-asym{border-radius:2px 24px 2px 24px}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap}
.card-head h2,.card-head h3{font-size:20px;font-weight:800}
.empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:30px 16px;text-align:center;color:var(--muted)}
.empty strong{color:#000;font-family:var(--head);font-size:18px;font-weight:800}

.pill{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border:2px solid #000;border-radius:10px;font-size:12px;font-weight:700;white-space:nowrap;background:#fff;color:#000}
.pill-green{background:var(--sage);color:#000}
.pill-amber{background:var(--yellow);color:#000}
.pill-red{background:var(--charcoal);color:var(--yellow)}
.pill-blue{background:#fff;color:#000}
.pill-gray{background:var(--muted-surface);color:#000}

.co-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border:2px solid #000;border-radius:8px;font-size:11.5px;font-weight:800;white-space:nowrap}
.co-fcb{background:var(--sage);color:#000}
.co-esqyre,.co-esquire{background:var(--yellow);color:#000}
.co-fractur,.co-fracture{background:var(--dark-gray);color:#fff}
.co-none{background:#fff;color:#000}

/* 3-Column Bento Grid for Companies */
.bento-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}
.bento-card{
  display:flex;flex-direction:column;gap:10px;padding:20px;
  border:2px solid #000;border-radius:var(--r);text-decoration:none;
  transition:all .2s var(--ease);
}
.bento-card.b-sage{background:var(--sage);color:#000;box-shadow:var(--shadow-4)}
.bento-card.b-yellow{background:var(--yellow);color:#000;box-shadow:var(--shadow-8)}
.bento-card.b-dark{background:var(--dark-gray);color:#fff;box-shadow:var(--shadow-4)}
.bento-card:hover{transform:translate(4px,4px);box-shadow:0 0 0 0 #000;opacity:1}
.bento-val{font-family:var(--head);font-size:36px;font-weight:800;line-height:1}

/* Charcoal 4-Step Flow Strip ("How it Works" adapted to live Pulse metrics) */
.flow-bar{
  background:var(--charcoal);color:#fff;border:2px solid #000;border-radius:var(--r);
  padding:20px 24px;box-shadow:var(--shadow-8);
}
.flow-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;position:relative}
.flow-step{
  display:flex;align-items:center;gap:14px;padding:14px;
  background:var(--dark-gray);border:2px solid #000;border-radius:12px;
  color:#fff;text-decoration:none;transition:all .18s var(--ease);
}
.flow-step:hover{transform:translate(3px,3px);border-color:var(--yellow);opacity:1}
.flow-circle{
  width:46px;height:46px;border-radius:50%;display:grid;place-items:center;
  font-family:var(--head);font-size:20px;font-weight:800;flex:none;
  background:var(--charcoal);color:#fff;
}
.fc-sage{border:4px solid var(--sage)}
.fc-yellow{border:4px solid var(--yellow)}
.fc-white{border:4px solid #fff}

/* Marquee Status Bar */
.marquee-bar{
  background:var(--charcoal);color:var(--sage);border-top:2px solid #000;border-bottom:2px solid #000;
  overflow:hidden;white-space:nowrap;padding:10px 0;
}
.marquee-track{
  display:inline-flex;gap:36px;font-family:var(--head);font-size:15px;font-weight:800;
  letter-spacing:.08em;text-transform:uppercase;opacity:.75;
  animation:marquee 28s linear infinite;
}
@keyframes marquee{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}

.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:14px}
.stat{
  display:flex;flex-direction:column;gap:4px;padding:16px 18px;
  background:#fff;border:2px solid #000;border-radius:var(--r);
  box-shadow:var(--shadow-4);color:#000;text-decoration:none;transition:all .2s var(--ease);
}
a.stat:hover{transform:translate(4px,4px);box-shadow:0 0 0 0 #000;background:var(--sage);opacity:1}
.stat .label{font-size:13px;font-weight:700;color:var(--muted)}
.stat .value{font-family:var(--head);font-size:32px;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums}
.stat .sub{font-size:12.5px;color:var(--muted)}
.stat.alert{background:var(--yellow)}
.stat.alert .value{color:#000}

.avatar{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:8px;border:2px solid #000;background:var(--yellow);color:#000;font-size:11px;font-weight:800;flex:none}
.avatar-img{width:34px;height:34px;object-fit:cover;border-radius:8px;border:2px solid #000;flex:none;background:var(--yellow)}
.profile-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px}
.who{display:inline-flex;align-items:center;gap:8px;min-width:0}
.notice{display:flex;align-items:flex-start;gap:10px;padding:13px 16px;border:2px solid #000;border-radius:var(--r-btn);box-shadow:var(--shadow-4);font-weight:700}
.notice.ok{background:var(--sage);color:#000}
.notice.warn{background:var(--yellow);color:#000}
.notice.err{background:var(--charcoal);color:var(--yellow)}
.cols{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:20px}
.chips{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.chip{
  padding:7px 14px;border-radius:var(--r-btn);border:2px solid #000;
  background:#fff;color:#000;font-weight:700;font-size:13px;text-decoration:none;
  box-shadow:3px 3px 0 0 #000;transition:all .16s var(--ease);
}
.chip:hover{transform:translate(2px,2px);box-shadow:1px 1px 0 0 #000;background:var(--sage);opacity:1}
.chip[aria-current=true]{background:var(--charcoal);color:var(--yellow);transform:translate(2px,2px);box-shadow:1px 1px 0 0 #000}
.toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}

/* Tables */
.table-wrap{overflow-x:auto;margin:0 -4px}
table{width:100%;border-collapse:collapse;font-size:14px}
th{padding:10px 12px;text-align:left;font-family:var(--head);font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:#fff;background:var(--charcoal);border-bottom:2px solid #000;white-space:nowrap}
td{padding:12px;border-top:2px solid #000;vertical-align:top}
tbody tr{background:#fff}
tbody tr:hover{background:var(--muted-surface)}
tr.row-overdue td:first-child{background:var(--yellow)}
td .title{font-weight:700;color:#000}
td .sub{color:var(--muted);font-size:12.5px;margin-top:3px}
.tone-overdue{color:#000;background:var(--yellow);padding:1px 6px;border:2px solid #000;border-radius:6px;font-weight:800;display:inline-block}
.tone-soon{font-weight:700;color:#000}
.tone-later,.tone-none{color:var(--muted)}

/* Forms (strict 2px borders) */
label.f{display:flex;flex-direction:column;gap:5px;font-size:13px;font-weight:700;color:#000}
input[type=text],input[type=email],input[type=url],input[type=date],input[type=number],input[type=password],select,textarea{
  width:100%;padding:9px 11px;border:2px solid #000;border-radius:var(--r-sm);
  background:#fff;color:#000;font:500 14.5px/1.4 var(--font);
}
input:focus,select:focus,textarea:focus{outline:none;background:var(--muted-surface);box-shadow:var(--shadow-4)}
textarea{resize:vertical;min-height:74px}
.hint{font-size:12.5px;font-weight:500;color:var(--muted)}
.hint.warn{color:#000;background:var(--yellow);padding:2px 6px;border:2px solid #000;border-radius:6px}
.inline-form{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.inline-form input,.inline-form select{width:auto}
.filter-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;margin-bottom:14px}
.filter-bar label.f{width:auto;min-width:140px}
.checks-row{display:flex;flex-wrap:wrap;gap:10px}
.chk{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:700;cursor:pointer}
.chk input{width:16px;height:16px;accent-color:#000}

/* Composer (Browser Mockup Style) */
.composer-top{padding:20px 24px 8px;display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap}
.composer-top h2{font-size:28px;font-weight:800}
.composer-top p{margin:6px 0 0;color:var(--muted);font-size:14.5px}
.composer textarea{border:2px solid #000;border-radius:var(--r-sm);margin:0 24px 12px;width:calc(100% - 48px);padding:12px 14px;min-height:105px;max-height:300px;font-size:16px}
.composer-opts{display:flex;flex-wrap:wrap;gap:10px;padding:0 24px 12px;align-items:center}
.composer-opts select{width:auto;padding:7px 12px;font-size:13.5px}
.composer-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:14px 24px;border-top:2px solid #000;background:var(--sage)}
.composer-bar .left{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.rec-btn{
  display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:var(--r-btn);
  border:2px solid #000;background:#fff;color:#000;font:700 13.5px/1 var(--font);
  box-shadow:var(--shadow-4);cursor:pointer;transition:all .18s var(--ease);
}
.rec-btn:hover{transform:translate(3px,3px);box-shadow:1px 1px 0 0 #000;background:var(--yellow)}
[data-state=recording] .rec-btn{background:var(--charcoal);color:var(--yellow)}
.rec-status{font-size:13px;font-weight:700;color:#000}
.examples{display:flex;flex-wrap:wrap;gap:8px;padding:0 24px 14px}
.example{padding:6px 12px;border-radius:10px;border:2px solid #000;background:var(--muted-surface);color:#000;font:700 12.5px var(--font);cursor:pointer}
.example:hover{background:var(--yellow)}

/* Plan Review */
.plan-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;align-items:flex-start;margin-bottom:6px}
.plan-list{list-style:none;margin:16px 0 0;padding:0;display:flex;flex-direction:column;gap:16px;counter-reset:row}
.plan-row{position:relative;display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:14px;padding:18px;border:2px solid #000;border-radius:var(--r);background:var(--muted-surface);box-shadow:var(--shadow-4);counter-increment:row}
.plan-row::before{content:counter(row);display:grid;place-items:center;width:32px;height:32px;margin-top:20px;border-radius:10px;border:2px solid #000;background:var(--yellow);color:#000;font-family:var(--head);font-weight:800;font-size:15px}
.plan-row.is-skipped{opacity:.5;counter-increment:none}
.plan-row.is-skipped::before{content:"–";background:#fff}
.plan-fields{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}
.plan-fields .title-f,.plan-fields .wide{grid-column:1/-1}
.plan-fields .col-3{grid-column:span 3}
.plan-fields .col-2{grid-column:span 2}
.plan-row .remove{align-self:start;margin-top:22px}
.plan-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-top:20px;padding-top:18px;border-top:2px solid #000}
.plan-actions .group{display:flex;gap:10px;flex-wrap:wrap}
.request-box{margin:10px 0 0;padding:10px 14px;border-radius:var(--r-sm);background:var(--yellow);border:2px solid #000;color:#000;white-space:pre-wrap;font-size:13.5px;font-weight:500}

/* Calendar UI */
.cal-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.cal-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));border:2px solid #000;border-radius:var(--r);overflow:hidden;background:#fff;box-shadow:var(--shadow-8)}
.cal-dow{padding:10px;font-family:var(--head);font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--yellow);background:var(--charcoal);border-right:2px solid #000;border-bottom:2px solid #000;text-align:center}
.cal-dow:last-child{border-right:none}
.cal-day{min-height:132px;padding:8px;border-right:2px solid #000;border-bottom:2px solid #000;display:flex;flex-direction:column;gap:6px;background:#fff}
.cal-day.is-weekend{background:var(--muted-surface)}
.cal-day.is-out{background:#e4e4e7;opacity:.7}
.cal-day.is-today{background:var(--yellow)}
.cal-day-top{display:flex;align-items:center;justify-content:space-between;gap:4px;font-family:var(--head);font-size:13px;font-weight:800}
.cal-add{font-size:13px;font-weight:800;padding:2px 7px;border-radius:8px;border:2px solid #000;background:#fff;cursor:pointer;color:#000}
.cal-add:hover{background:var(--sage)}
.cal-chip{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-radius:8px;font-size:12px;border:2px solid #000;background:#fff;color:#000;text-align:left;cursor:pointer;text-decoration:none;box-shadow:2px 2px 0 0 #000;transition:all .14s var(--ease)}
.cal-chip:hover{transform:translate(2px,2px);box-shadow:0 0 0 0 #000;opacity:1}
.cal-chip.co-fcb{background:var(--sage)}
.cal-chip.co-esqyre,.cal-chip.co-esquire{background:var(--yellow)}
.cal-chip.co-fractur,.cal-chip.co-fracture{background:var(--dark-gray);color:#fff}
.cal-chip.co-fractur .cal-chip-meta,.cal-chip.co-fracture .cal-chip-meta{color:var(--sage)}
.cal-chip.is-overdue{outline:2px solid #000;border-style:dashed}
.cal-chip.is-done{opacity:.55;text-decoration:line-through}
.cal-chip-title{font-weight:700;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cal-chip-meta{font-size:11px;color:#000;display:flex;justify-content:space-between;gap:4px;font-weight:700}

/* Kanban */
.kanban{display:grid;grid-template-columns:repeat(5,minmax(230px,1fr));gap:14px;overflow-x:auto;padding-bottom:8px}
.kanban-col{background:var(--sage);border:2px solid #000;border-radius:var(--r);padding:12px;box-shadow:var(--shadow-4);display:flex;flex-direction:column;gap:10px;min-height:280px}
.kanban-col-head{display:flex;align-items:center;justify-content:space-between;font-family:var(--head);font-size:14px;font-weight:800;padding:4px;border-bottom:2px solid #000}
.kanban-card{background:#fff;border:2px solid #000;border-radius:12px;padding:11px 12px;display:flex;flex-direction:column;gap:7px;box-shadow:var(--shadow-4);cursor:pointer;text-decoration:none;color:#000;transition:all .16s var(--ease)}
.kanban-card:hover{transform:translate(3px,3px);box-shadow:1px 1px 0 0 #000;opacity:1}
.kanban-card.is-overdue{background:var(--yellow)}
.kanban-card-title{font-weight:700;font-size:13.5px;line-height:1.3}
.kanban-card-meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between;font-size:12px;color:var(--muted);font-weight:700}

/* Dialog */
dialog.task-dialog{border:2px solid #000;border-radius:var(--r);padding:0;width:min(780px,95vw);max-height:90vh;box-shadow:var(--shadow-12);background:#fff;color:#000}
dialog.task-dialog::backdrop{background:rgba(23,30,25,.65)}
.dlg-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;background:#000;color:#fff;border-bottom:2px solid #000;position:sticky;top:0;z-index:2}
.dlg-body{padding:20px 22px;display:flex;flex-direction:column;gap:18px;overflow-y:auto}
.dlg-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.subtask-item{display:flex;align-items:center;gap:9px;padding:7px 10px;border-radius:10px;background:var(--muted-surface);border:2px solid #000}
.subtask-item.done span{text-decoration:line-through;color:var(--muted)}
.comment-item{padding:10px 12px;border-radius:10px;background:var(--muted-surface);border:2px solid #000;font-size:13.5px}

/* Lists & Review */
.rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.rows li{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px;border:2px solid #000;border-radius:12px;background:var(--muted-surface)}
.rows .main{min-width:0;display:flex;flex-direction:column;gap:3px}
.rows .main .title{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rows .meta{flex:none;text-align:right;font-size:13px}
.evidence{display:grid;gap:10px;margin:14px 0}
.evidence dt{font-family:var(--head);font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin-bottom:2px}
.evidence dd{margin:0}
.review-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding-top:14px;border-top:2px solid #000}
.review-actions .inline-form{flex:1;min-width:260px}
.review-actions .inline-form input{flex:1;min-width:180px}
.settings{display:grid;gap:16px;max-width:760px}

/* Voice Agent Dock */
.va-fab{
  position:fixed;right:22px;bottom:22px;z-index:45;
  display:inline-flex;align-items:center;gap:10px;padding:12px 18px;
  border-radius:var(--r-btn);border:2px solid #000;background:var(--charcoal);color:var(--yellow);
  font:800 14px/1 var(--head);box-shadow:var(--shadow-8);cursor:pointer;transition:all .2s var(--ease);
}
.va-fab:hover{transform:translate(4px,4px);box-shadow:var(--shadow-4)}
.va-fab .va-dot{width:10px;height:10px;border-radius:50%;background:var(--yellow);border:2px solid #000}
.va-dock{
  position:fixed;right:20px;bottom:20px;z-index:55;width:min(410px,calc(100vw - 24px));max-height:82vh;
  display:flex;flex-direction:column;background:#fff;border:2px solid #000;border-radius:var(--r);
  box-shadow:var(--shadow-12);overflow:hidden;
}
.va-dock[hidden],.va-fab[hidden]{display:none!important}
.va-head{display:flex;align-items:center;gap:12px;padding:12px 14px;background:var(--charcoal);color:#fff;border-bottom:2px solid #000}
.va-orb{
  width:42px;height:42px;border-radius:12px;border:2px solid #000;background:var(--yellow);color:#000;
  display:grid;place-items:center;cursor:pointer;flex:none;box-shadow:3px 3px 0 0 #000;transition:all .15s var(--ease);
}
.va-orb.live{background:#ff5f57;color:#fff}
.va-orb.speaking{background:var(--sage);color:#000}
.va-head-info{flex:1;min-width:0}
.va-head-info b{display:block;font-family:var(--head);font-size:15px}
.va-head-info span{display:block;font-size:12px;color:var(--sage)}
.va-close{background:none;border:2px solid var(--sage);border-radius:8px;color:#fff;font-size:18px;cursor:pointer;padding:2px 8px}
.va-log{flex:1;min-height:180px;max-height:310px;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:8px;background:var(--muted-surface)}
.va-msg{margin:0;padding:9px 11px;border:2px solid #000;border-radius:10px;font-size:13.5px;line-height:1.4;max-width:92%}
.va-msg.you{align-self:flex-end;background:var(--charcoal);color:#ffe17c}
.va-msg.pulse{align-self:flex-start;background:#fff;color:#000}
.va-msg.tool{align-self:flex-start;background:var(--sage);color:#000;font-size:12px;font-weight:700}
.va-msg.err{align-self:flex-start;background:var(--yellow);color:#000;font-size:12.5px;font-weight:700}
.va-proof{padding:10px 14px;border-top:2px solid #000;background:var(--yellow);display:flex;flex-direction:column;gap:7px}
.va-form{display:flex;gap:8px;padding:10px 12px;border-top:2px solid #000;background:#fff}
.va-form input{flex:1;padding:8px 10px;font-size:13.5px}
.va-meter{height:5px;background:#000;width:100%;overflow:hidden}
.va-meter>div{height:100%;width:0%;background:var(--yellow);transition:width .06s linear}

/* Login */
.login{min-height:100vh;display:grid;place-items:center;padding:24px}
.login .browser-box{width:100%;max-width:480px}
.login-inner{padding:28px;display:flex;flex-direction:column;gap:18px}

@media (max-width:1100px){
  .bento-3{grid-template-columns:1fr}
  .flow-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .cols{grid-template-columns:1fr}
}
@media (max-width:900px){
  .top-links{display:none}
  .app{grid-template-columns:1fr}
  .side{position:static;height:auto;flex-direction:row;flex-wrap:wrap;align-items:center;gap:10px;padding:12px 14px;border-right:none;border-bottom:2px solid #000}
  .side-nav{flex-direction:row;gap:4px;overflow-x:auto;width:100%;scrollbar-width:none}
  .nav-group{flex-direction:row;gap:4px}
  .nav-label,.side-foot{display:none}
  .nav-link{white-space:nowrap;padding:7px 11px}
  .top,main{padding-left:16px;padding-right:16px}
  .cal-grid{grid-template-columns:1fr}
  .cal-dow{display:none}
  .cal-day{min-height:auto}
}
@media (max-width:720px){
  .flow-grid{grid-template-columns:1fr}
  .plan-row{grid-template-columns:1fr}
  .plan-row::before{margin-top:0}
  .plan-row .remove{margin-top:0;justify-self:start}
  .plan-fields .col-3,.plan-fields .col-2{grid-column:1/-1}
  .composer textarea{margin:0 16px 12px;width:calc(100% - 32px)}
  table.stack thead{display:none}
  table.stack tr{display:block;border-top:2px solid #000;padding:10px 4px}
  table.stack td{display:flex;gap:12px;justify-content:space-between;border:none;padding:4px 8px}
  table.stack td::before{content:attr(data-label);font-family:var(--head);color:var(--muted);font-weight:800;font-size:12px;text-transform:uppercase;letter-spacing:.05em;flex:none;padding-top:2px}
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
