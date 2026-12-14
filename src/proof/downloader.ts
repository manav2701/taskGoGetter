import crypto from 'node:crypto';
import type { WebClient } from '@slack/web-api';

export const ALLOWED_PROOF_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'pdf',
  'docx',
  'xlsx',
  'md',
  'txt',
]);

const MAX_FILE_BYTES = 100 * 1024 * 1024; // 100MB Slack file_input limit

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  md: 'text/markdown',
  txt: 'text/plain',
};

export interface SlackUploadedFileMeta {
  id: string;
  name?: string;
  title?: string;
  mimetype?: string;
  filetype?: string;
  size?: number;
  url_private?: string;
  url_private_download?: string;
  permalink?: string;
}

export interface DownloadedProofFile {
  slackFileId: string;
  filename: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  permalink: string | null;
  bytes: Buffer;
}

export function extractFileExtension(filename: string, filetype?: string): string {
  const cleanType = (filetype ?? '').trim().toLowerCase().replace(/^\./, '');
  if (cleanType && ALLOWED_PROOF_EXTENSIONS.has(cleanType)) return cleanType;
  const match = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  return match?.[1] ?? '';
}

/**
 * Downloads private Slack proof bytes using the bot token (never sharedPublicURL / permalink_public),
 * computes a SHA-256 fingerprint, and returns the in-memory Buffer to be passed to Gemini and discarded.
 */
export async function downloadAndHashSlackFile(input: {
  fileMeta: SlackUploadedFileMeta;
  botToken: string;
  web?: WebClient;
  fetchImpl?: typeof fetch;
}): Promise<DownloadedProofFile> {
  const { fileMeta, botToken } = input;
  const fetchFn = input.fetchImpl ?? fetch;

  // Refresh file info if url_private is missing from the modal payload
  let resolvedMeta = fileMeta;
  if (!resolvedMeta.url_private && !resolvedMeta.url_private_download && input.web) {
    const info = await input.web.files.info({ file: fileMeta.id });
    if (info.file) {
      resolvedMeta = {
        id: info.file.id ?? fileMeta.id,
        name: info.file.name,
        title: info.file.title,
        mimetype: info.file.mimetype,
        filetype: info.file.filetype,
        size: info.file.size,
        url_private: info.file.url_private,
        url_private_download: info.file.url_private_download,
        permalink: info.file.permalink,
      };
    }
  }

  const filename = resolvedMeta.name ?? resolvedMeta.title ?? `${resolvedMeta.id}.bin`;
  const extension = extractFileExtension(filename, resolvedMeta.filetype);
  if (!ALLOWED_PROOF_EXTENSIONS.has(extension)) {
    throw new Error(
      `Unsupported proof file extension "${extension || 'unknown'}" for ${filename}. Allowed: ${Array.from(
        ALLOWED_PROOF_EXTENSIONS,
      ).join(', ')}`,
    );
  }

  if (typeof resolvedMeta.size === 'number' && resolvedMeta.size > MAX_FILE_BYTES) {
    throw new Error(`File ${filename} exceeds 100MB limit`);
  }

  const downloadUrl = resolvedMeta.url_private_download ?? resolvedMeta.url_private;
  if (!downloadUrl) {
    throw new Error(`No private download URL available for Slack file ${resolvedMeta.id}`);
  }

  const response = await fetchFn(downloadUrl, {
    headers: {
      Authorization: `Bearer ${botToken}`,
    },
  });

  if (!response.ok) {
    throw new Error(
      `Failed to download Slack file ${resolvedMeta.id}: HTTP ${response.status} ${response.statusText}`,
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  const bytes = Buffer.from(arrayBuffer);
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error(`Downloaded file ${filename} exceeds 100MB limit`);
  }

  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const mimeType =
    resolvedMeta.mimetype || EXT_TO_MIME[extension] || 'application/octet-stream';

  return {
    slackFileId: resolvedMeta.id,
    filename,
    extension,
    mimeType,
    sizeBytes: bytes.byteLength,
    sha256,
    permalink: resolvedMeta.permalink ?? null,
    bytes,
  };
}

/**
 * Fetches private Slack file bytes for authenticated inline dashboard previews & downloads.
 */
export async function fetchSlackFileForPreview(input: {
  fileId: string;
  botToken: string;
  web: WebClient;
  fetchImpl?: typeof fetch;
}): Promise<{ filename: string; mimeType: string; sizeBytes: number; bytes: Buffer }> {
  const fetchFn = input.fetchImpl ?? fetch;
  const info = await input.web.files.info({ file: input.fileId });
  const f = info.file;
  if (!f) {
    throw new Error(`Slack file ${input.fileId} not found`);
  }
  const filename = f.name ?? f.title ?? `${input.fileId}.bin`;
  const downloadUrl = f.url_private_download ?? f.url_private;
  if (!downloadUrl) {
    throw new Error(`No private URL for Slack file ${input.fileId}`);
  }
  const maxPreviewBytes = 35 * 1024 * 1024;
  if (typeof f.size === 'number' && f.size > maxPreviewBytes) {
    throw new Error(`File ${filename} is too large to stream inline`);
  }

  const response = await fetchFn(downloadUrl, {
    headers: { Authorization: `Bearer ${input.botToken}` },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch Slack file ${input.fileId}: HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const extMatch = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch?.[1] ?? '';
  const mimeType = f.mimetype || EXT_TO_MIME[ext] || 'application/octet-stream';

  return { filename, mimeType, sizeBytes: bytes.byteLength, bytes };
}
