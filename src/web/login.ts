import { BRAND_MARK, CSS, escapeHtml, FONTS_HEAD, icon } from './theme.js';

const GOOGLE_MARK = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.37 24 12 24Z"/><path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.37 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"/></svg>`;

export function renderLoginPage(input: {
  googleConfigured: boolean;
  allowedDomains: string[];
  error?: 'domain' | 'oauth' | 'unconfigured' | 'busy' | undefined;
  attemptedEmail?: string | undefined;
}): string {
  const domainBadges = input.allowedDomains
    .map((d) => `<span class="pill">@${escapeHtml(d)}</span>`)
    .join(' ');

  let alertHtml = '';
  if (input.error === 'domain') {
    alertHtml = `<div class="notice err" role="alert">${icon('alert')}<span>${
      input.attemptedEmail
        ? `<strong>${escapeHtml(input.attemptedEmail)}</strong> is not in an authorized domain.`
        : 'That Google account is not in an authorized domain.'
    }</span></div>`;
  } else if (input.error === 'oauth') {
    alertHtml = `<div class="notice warn" role="alert">${icon('alert')}<span>Google sign-in was cancelled or expired. Try again.</span></div>`;
  } else if (input.error === 'busy') {
    alertHtml = `<div class="notice warn" role="alert">${icon('alert')}<span>Too many sign-in attempts. Wait a few minutes.</span></div>`;
  } else if (!input.googleConfigured || input.error === 'unconfigured') {
    alertHtml = `<div class="notice warn" role="alert">${icon('alert')}<span>Set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> to enable Sign-In.</span></div>`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Sign in · Project Pulse</title>
${FONTS_HEAD}
<style>${CSS}
.login-rf{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 20px;position:relative;z-index:1}
.login-card{
  width:100%;max-width:620px;background:rgba(228,226,221,.88);backdrop-filter:blur(8px);
  border:1px solid rgba(30,30,30,.2);padding:40px 36px;display:flex;flex-direction:column;gap:24px;
}
.login-kicker{font-size:12px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--red)}
.login-h1{
  font-family:var(--font-head);font-weight:700;font-size:clamp(48px,10vw,86px);
  line-height:.94;letter-spacing:.045em;word-spacing:.22em;text-transform:uppercase;margin:6px 0 0;color:var(--ink);
}
.login-h1 .rf-indent{display:block;padding-left:clamp(28px,8vw,90px)}
.google-btn{
  position:relative;isolation:isolate;overflow:hidden;
  display:flex;align-items:center;justify-content:center;gap:12px;width:100%;
  padding:16px 22px;border:1px solid var(--ink);border-radius:0;
  background:var(--ink);color:var(--base);font:700 14px/1.2 var(--font);
  letter-spacing:.1em;text-transform:uppercase;cursor:pointer;text-decoration:none;
  transition:color .3s ease-out;
}
.google-btn::before{
  content:'';position:absolute;inset:0;background:#fff;
  transform:translateX(-100%);transition:transform .3s ease-out;z-index:-1;
}
.google-btn:hover{color:var(--red);opacity:1}
.google-btn:hover::before{transform:translateX(0)}
.google-btn[disabled]{opacity:.55;cursor:not-allowed}
.google-btn[disabled]::before{display:none}
.google-btn svg{position:relative;z-index:1;flex-shrink:0}
</style>
</head>
<body>
<div class="rf-blobs" aria-hidden="true"><div class="rf-blob rf-blob-1"></div><div class="rf-blob rf-blob-2"></div></div>
<main class="login-rf" id="main">
  <div class="login-card rf-rise">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid rgba(30,30,30,.18);padding-bottom:14px">
      <div class="brand">${BRAND_MARK}<span>PROJECT PULSE</span></div>
      <span class="login-kicker">WORKSPACE SSO</span>
    </div>
    <div>
      <h1 class="login-h1">COMMAND<span class="rf-indent">CENTER</span></h1>
      <p class="muted small" style="margin:14px 0 0;letter-spacing:.08em;text-transform:uppercase">FCB Academy UAE &middot; Esqyre &middot; Fractur</p>
    </div>
    ${alertHtml}
    ${
      input.googleConfigured
        ? `<a class="google-btn" href="/auth/google">${GOOGLE_MARK}<span>Continue with Google</span></a>`
        : `<button class="google-btn" type="button" disabled>${GOOGLE_MARK}<span>Google Sign-In not configured</span></button>`
    }
    <div style="border-top:1px solid rgba(30,30,30,.16);padding-top:14px">
      <div class="chips">${domainBadges || '<span class="muted small">No domains set</span>'}</div>
    </div>
  </div>
</main>
</body>
</html>`;
}

export function renderLinkProblemPage(reason: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Session required · Project Pulse</title>
${FONTS_HEAD}
<style>${CSS}</style>
</head>
<body>
<div class="rf-blobs" aria-hidden="true"><div class="rf-blob rf-blob-1"></div><div class="rf-blob rf-blob-2"></div></div>
<main class="login-rf" id="main">
  <div class="login-card rf-rise" style="max-width:520px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid rgba(30,30,30,.18);padding-bottom:14px">
      <div class="brand">${BRAND_MARK}<span>PROJECT PULSE</span></div>
      <span class="login-kicker">SESSION REQUIRED</span>
    </div>
    <h1 class="login-h1" style="font-size:clamp(36px,7vw,56px)">SIGN IN<span class="rf-indent">TO CONTINUE</span></h1>
    <p style="margin:0;color:var(--muted)">${escapeHtml(reason)}. Sign in once with your Google workspace account for a 30-day session.</p>
    <p style="margin:0"><a class="btn big" href="/">Go to Sign in with Google</a></p>
  </div>
</main>
</body>
</html>`;
}

export function renderManagerAccessDeniedPage(input: {
  name: string;
  email: string;
  matchedPersonName?: string | null;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Manager Access Required &middot; Project Pulse</title>
${FONTS_HEAD}
<style>${CSS}
.login-rf{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 20px;position:relative;z-index:1}
.login-card{width:100%;max-width:560px;background:rgba(228,226,221,.92);border:1px solid rgba(30,30,30,.24);padding:38px 34px;display:flex;flex-direction:column;gap:20px}
.login-kicker{font-size:12px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--red)}
</style>
</head>
<body>
<div class="rf-blobs" aria-hidden="true"><div class="rf-blob rf-blob-1"></div><div class="rf-blob rf-blob-2"></div></div>
<main class="login-rf" id="main">
  <div class="login-card rf-rise">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid rgba(30,30,30,.18);padding-bottom:14px">
      <div class="brand">${BRAND_MARK}<span>PROJECT PULSE</span></div>
      <span class="login-kicker">403 // MANAGER ACCESS ONLY</span>
    </div>
    <h1 style="font-size:clamp(30px,5vw,48px);line-height:.95">MANAGER ACCESS REQUIRED</h1>
    <p style="margin:0;color:var(--muted)">
      Signed in as <strong>${escapeHtml(input.name)}</strong> (${escapeHtml(input.email)})${
        input.matchedPersonName ? ` &mdash; matched to Slack profile <strong>${escapeHtml(input.matchedPersonName)}</strong>` : ''
      }. Your workspace role is currently <strong>Member</strong>, so the web management dashboard is restricted.
    </p>
    <p style="margin:0" class="small muted">
      Team members receive tasks, reminders, and submit proof of work directly inside Slack (with <strong>@pulse</strong>). Ask an AH Holdings manager to grant you Dashboard Manager access under <strong>People &amp; Contacts</strong> if you need to manage tasks or leaves here.
    </p>
    <form method="post" action="/logout" style="margin:0">
      <button type="submit" class="btn secondary">Sign out and switch Google account</button>
    </form>
  </div>
</main>
</body>
</html>`;
}
