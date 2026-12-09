import { BRAND_MARK, CSS, escapeHtml, icon } from './theme.js';

/**
 * The page at "/". It only ever offers a way in; it shows no data. When an access code
 * is configured a manager can sign in directly, otherwise the page says how to get a
 * link from Slack.
 */
export function renderLoginPage(input: {
  accessCodeEnabled: boolean;
  error?: 'wrong' | 'busy' | undefined;
}): string {
  const form = input.accessCodeEnabled
    ? `
      <form method="post" action="/login" style="display:flex;flex-direction:column;gap:14px">
        <label class="f">Access code
          <input type="password" name="code" autocomplete="current-password" autofocus required maxlength="200">
        </label>
        ${
          input.error === 'wrong'
            ? `<div class="notice err" role="alert">${icon('alert')}<span>That code is not right.</span></div>`
            : ''
        }
        ${
          input.error === 'busy'
            ? `<div class="notice warn" role="alert">${icon('alert')}<span>Too many attempts. Wait a few minutes and try again.</span></div>`
            : ''
        }
        <button class="btn big" type="submit">Sign in</button>
      </form>
      <p class="muted small" style="margin:0">You can also open the link from <code>/pulse dashboard</code> in Slack.</p>`
    : `
      <p style="margin:0">Type <code>/pulse dashboard</code> in Slack to get a private link that works for 24 hours.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Sign in · Project Pulse</title>
<style>${CSS}</style>
</head>
<body>
<main class="login" id="main">
  <div class="card">
    <div class="brand">${BRAND_MARK}<span>Pulse</span></div>
    <h1 style="font-size:24px">${input.accessCodeEnabled ? 'Sign in to the dashboard' : 'Open your dashboard'}</h1>
    ${form}
  </div>
</main>
</body>
</html>`;
}

export function renderLinkProblemPage(reason: string, accessCodeEnabled: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Link expired · Project Pulse</title>
<style>${CSS}</style>
</head>
<body>
<main class="login" id="main">
  <div class="card">
    <div class="brand">${BRAND_MARK}<span>Pulse</span></div>
    <h1 style="font-size:24px">This link has expired</h1>
    <p style="margin:0">${escapeHtml(reason)}. Dashboard links last 24 hours.</p>
    <p style="margin:0">${
      accessCodeEnabled
        ? '<a class="btn" href="/">Sign in again</a>'
        : 'Type <code>/pulse dashboard</code> in Slack to get a new one.'
    }</p>
  </div>
</main>
</body>
</html>`;
}
