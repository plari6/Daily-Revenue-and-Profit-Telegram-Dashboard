// fetch wrapper: timeout, retries on 429 / 5xx / network errors (honours Retry-After), secret redaction.

export class HttpError extends Error {
  constructor(message, { status, body, retryable = false } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.retryable = retryable;
  }
}

export const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function redactor(secrets = []) {
  const list = secrets.filter((s) => typeof s === 'string' && s.length >= 6);
  return (text) => list.reduce((t, s) => t.split(s).join('<redacted>'), String(text));
}

function retryAfterMs(res) {
  const h = res.headers?.get?.('retry-after');
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return secs * 1000;
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

/**
 * Returns parsed JSON. Throws HttpError with a short, redacted message on failure.
 * `describeError(body, status)` lets each API turn its error payload into a readable message.
 */
export async function fetchJson(
  url,
  { method = 'GET', headers = {}, body, timeoutMs = 20000, retries = 3, fetchImpl = fetch, sleep = defaultSleep, secrets = [], describeError, label = 'HTTP' } = {},
) {
  const redact = redactor(secrets);
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: body && typeof body !== 'string' ? { 'Content-Type': 'application/json', ...headers } : headers,
        body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastErr = new HttpError(`${label} network error: ${redact(err.message)}`, { retryable: true });
      if (attempt < retries) await sleep(Math.min(8000, 500 * 2 ** attempt));
      continue;
    }
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text.slice(0, 300) };
    }
    if (res.ok) return data;

    const detail = describeError?.(data, res.status) || data?.error?.message || data?.error_description || data?.raw || '';
    const msg = redact(`${label} ${res.status}${detail ? ': ' + String(detail).slice(0, 300) : ''}`);
    if (res.status === 429 || res.status >= 500) {
      lastErr = new HttpError(msg, { status: res.status, body: data, retryable: true });
      if (attempt < retries) await sleep(Math.min(30000, retryAfterMs(res) ?? 1000 * 2 ** attempt));
      continue;
    }
    throw new HttpError(msg, { status: res.status, body: data });
  }
  throw lastErr;
}
