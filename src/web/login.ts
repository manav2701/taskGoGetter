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
.google-btn{
  display:flex;align-items:center;justify-content:center;gap:12px;width:100%;
  padding:14px 20px;border:2px solid #000;border-radius:var(--r-btn);
  background:#000;color:#fff;font:700 15px/1.2 var(--font);
  box-shadow:var(--shadow-8);cursor:pointer;text-decoration:none;
  transition:all .2s var(--ease);
}
.google-btn:hover{transform:translate(4px,4px);box-shadow:var(--shadow-4);color:var(--yellow);opacity:1}
.google-btn[disabled]{opacity:.55;cursor:not-allowed;transform:none;box-shadow:var(--shadow-4)}
</style>
</head>
<body>
<main class="login" id="main">
  <div class="browser-box">
    <div class="browser-bar">
      <div class="browser-dots"><span class="b-dot b-red"></span><span class="b-dot b-yel"></span><span class="b-dot b-grn"></span></div>
      <span class="browser-title">PULSE // WORKSPACE SSO</span>
    </div>
    <div class="login-inner">
      <div class="brand">${BRAND_MARK}<span>Project Pulse</span></div>
      <div>
        <h1 style="font-size:34px">Command <span class="stroke-word">Center</span></h1>
        <p class="muted small" style="margin:8px 0 0">FCB Academy UAE &middot; Esquire &middot; Fracture</p>
      </div>
      ${alertHtml}
      ${
        input.googleConfigured
          ? `<a class="google-btn" href="/auth/google">${GOOGLE_MARK}<span>Continue with Google</span></a>`
          : `<button class="google-btn" type="button" disabled>${GOOGLE_MARK}<span>Google Sign-In not configured</span></button>`
      }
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
<main class="login" id="main">
  <div class="browser-box">
    <div class="browser-bar">
      <div class="browser-dots"><span class="b-dot b-red"></span><span class="b-dot b-yel"></span><span class="b-dot b-grn"></span></div>
      <span class="browser-title">PULSE // SESSION</span>
    </div>
    <div class="login-inner">
      <div class="brand">${BRAND_MARK}<span>Project Pulse</span></div>
      <h1 style="font-size:28px">Sign in to continue</h1>
      <p style="margin:0">${escapeHtml(reason)}. Sign in once with your Google workspace account for a 30-day session.</p>
      <p style="margin:0"><a class="btn big" href="/">Go to Sign in with Google</a></p>
    </div>
  </div>
</main>
</body>
</html>`;
}
