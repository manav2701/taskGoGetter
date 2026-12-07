import net from 'node:net';

export interface MechanicalCheckResult {
  kind: 'github_pr' | 'http_url';
  resolved: boolean;
  autoClose: boolean;
  summary: string;
  reasoning: string;
  extractedText: string | null;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  }
  if (ipVersion === 6) {
    if (lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
  }
  return false;
}

export function parseGitHubPrUrl(
  rawUrl: string,
): { owner: string; repo: string; pullNumber: number } | null {
  try {
    const u = new URL(rawUrl);
    if (u.hostname !== 'github.com' && u.hostname !== 'www.github.com') return null;
    const match = u.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/.*)?$/);
    if (!match) return null;
    return {
      owner: match[1]!,
      repo: match[2]!,
      pullNumber: Number(match[3]!),
    };
  } catch {
    return null;
  }
}

function stripHtmlToText(html: string): string {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
  const bodyText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [title ? `Page title: ${title}` : '', bodyText.slice(0, 6000)]
    .filter(Boolean)
    .join('\n');
}

function looksLikeLoginWall(finalUrl: string, text: string): boolean {
  const lowerUrl = finalUrl.toLowerCase();
  if (
    lowerUrl.includes('accounts.google.com') ||
    lowerUrl.includes('login.microsoftonline.com') ||
    lowerUrl.includes('/login') ||
    lowerUrl.includes('/signin')
  ) {
    return true;
  }
  const head = text.slice(0, 400).toLowerCase();
  return head.includes('sign in') && head.includes('password');
}

export async function runMechanicalLinkCheck(input: {
  url: string;
  githubToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<MechanicalCheckResult> {
  const fetchFn = input.fetchImpl ?? fetch;

  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return {
      kind: 'http_url',
      resolved: false,
      autoClose: false,
      summary: `Submitted string "${input.url}" is not a valid URL.`,
      reasoning: 'Invalid URL syntax.',
      extractedText: null,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      kind: 'http_url',
      resolved: false,
      autoClose: false,
      summary: `Unsupported URL scheme "${parsed.protocol}".`,
      reasoning: 'Only http/https URLs can be checked mechanically.',
      extractedText: null,
    };
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return {
      kind: 'http_url',
      resolved: false,
      autoClose: false,
      summary: `Submitted URL points to an internal host (${parsed.hostname}) and was not fetched.`,
      reasoning: 'Internal/private network addresses are blocked from mechanical fetch.',
      extractedText: null,
    };
  }

  const ghPr = parseGitHubPrUrl(input.url);
  if (ghPr) {
    const apiUrl = `https://api.github.com/repos/${ghPr.owner}/${ghPr.repo}/pulls/${ghPr.pullNumber}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ProjectPulse/1.0',
    };
    if (input.githubToken) {
      headers.Authorization = `Bearer ${input.githubToken}`;
    }

    try {
      const resp = await fetchFn(apiUrl, { headers, signal: AbortSignal.timeout(8000) });
      if (!resp.ok) {
        return {
          kind: 'github_pr',
          resolved: false,
          autoClose: false,
          summary: `GitHub PR #${ghPr.pullNumber} (${ghPr.owner}/${ghPr.repo}) could not be verified via API (HTTP ${resp.status}).`,
          reasoning: `GitHub API returned HTTP ${resp.status}; routed to review.`,
          extractedText: null,
        };
      }

      const prData = (await resp.json()) as {
        title?: string;
        state?: string;
        merged?: boolean;
        merged_at?: string | null;
        body?: string | null;
        user?: { login?: string };
      };

      if (prData.merged === true) {
        return {
          kind: 'github_pr',
          resolved: true,
          autoClose: true,
          summary: `GitHub PR #${ghPr.pullNumber} ("${prData.title ?? 'Untitled'}") in ${ghPr.owner}/${ghPr.repo} is merged (${prData.merged_at ?? 'verified'}).`,
          reasoning: 'Mechanical GitHub PR check confirmed merged=true.',
          extractedText: prData.body ?? null,
        };
      }

      return {
        kind: 'github_pr',
        resolved: true,
        autoClose: false,
        summary: `GitHub PR #${ghPr.pullNumber} ("${prData.title ?? 'Untitled'}") is currently ${prData.state ?? 'open'} and not merged yet.`,
        reasoning: `PR state=${prData.state}, merged=${Boolean(prData.merged)}; routed for review.`,
        extractedText: `PR #${ghPr.pullNumber}: ${prData.title ?? ''}\nState: ${prData.state}\n${prData.body ?? ''}`,
      };
    } catch (error) {
      return {
        kind: 'github_pr',
        resolved: false,
        autoClose: false,
        summary: `GitHub PR #${ghPr.pullNumber} check timed out or errored.`,
        reasoning: error instanceof Error ? error.message : String(error),
        extractedText: null,
      };
    }
  }

  try {
    const resp = await fetchFn(input.url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'ProjectPulse/1.0' },
      signal: AbortSignal.timeout(8000),
    });

    const contentType = resp.headers.get('content-type') ?? '';
    let extractedText: string | null = null;
    if (contentType.includes('text/html')) {
      const html = (await resp.text()).slice(0, 64_000);
      extractedText = stripHtmlToText(html);
    } else if (contentType.startsWith('text/') || contentType.includes('json')) {
      extractedText = (await resp.text()).slice(0, 16_000);
    }

    if (resp.ok && !looksLikeLoginWall(resp.url || input.url, extractedText ?? '')) {
      // A 200 proves a web server answered, not that the work is done, so it never
      // closes a task on its own: the page text goes to the AI to be read against the
      // "done when" line. Only a check of the actual claim (a merged PR) auto-closes.
      return {
        kind: 'http_url',
        resolved: true,
        autoClose: false,
        summary: `Submitted link resolved with HTTP ${resp.status} (${resp.url || input.url}).`,
        reasoning: `Mechanical HTTP GET returned ${resp.status} without an auth gate; page content handed to the AI for assessment against the criteria.`,
        extractedText,
      };
    }

    return {
      kind: 'http_url',
      resolved: resp.ok,
      autoClose: false,
      summary: resp.ok
        ? `Link reached a sign-in or access-gated page (${resp.url || input.url}); cannot verify content automatically.`
        : `Submitted link returned HTTP ${resp.status} (${input.url}).`,
      reasoning: resp.ok
        ? 'Auth wall detected on target URL; routed to manager review.'
        : `HTTP ${resp.status} from target URL; routed to manager review.`,
      extractedText,
    };
  } catch (error) {
    return {
      kind: 'http_url',
      resolved: false,
      autoClose: false,
      summary: `Could not reach ${input.url} mechanically.`,
      reasoning: error instanceof Error ? error.message : String(error),
      extractedText: null,
    };
  }
}
