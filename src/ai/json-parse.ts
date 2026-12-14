export class StructuredJsonParseError extends Error {
  constructor(
    message: string,
    readonly rawSample: string,
  ) {
    super(message);
    this.name = 'StructuredJsonParseError';
  }
}

/**
 * Parses model JSON responses cleanly, stripping optional markdown code fences or
 * accidental leading/trailing commentary before falling back to a typed parse error.
 */
export function parseStructuredJson(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new StructuredJsonParseError('Model returned empty JSON text', '');
  }

  const attempts: string[] = [trimmed];

  // Handle ```json ... ``` or ``` ... ``` wrappers some models add even in JSON mode.
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    attempts.push(fenced[1].trim());
  }

  // Handle leading or trailing text outside the outermost JSON object.
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    attempts.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  let lastError: unknown;
  for (const candidate of attempts) {
    try {
      return JSON.parse(candidate);
    } catch (err) {
      lastError = err;
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  throw new StructuredJsonParseError(msg, trimmed.slice(0, 160));
}
