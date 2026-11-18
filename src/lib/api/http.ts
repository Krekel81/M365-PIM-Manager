import { getToken, type TokenOptions } from '../auth/tokens';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Raw WWW-Authenticate header, which can carry a claims challenge. */
    public readonly authenticate: string | null = null,
  ) {
    super(message || code || `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

const GRAPH_ORIGIN = 'https://graph.microsoft.com';
export const GRAPH = `${GRAPH_ORIGIN}/v1.0`;

export interface RequestOptions extends TokenOptions {
  method?: string;
  body?: unknown;
}

/** Makes a Graph path absolute. The token only goes to Microsoft Graph, whatever a response links to. */
function absolute(url: string): string {
  const full = url.startsWith('https://') ? url : `${GRAPH}${url}`;
  if (new URL(full).origin !== GRAPH_ORIGIN) throw new Error('Refused to send the Graph token to another host.');
  return full;
}

const THROTTLE_RETRIES = 2;

/** How long to wait before retrying a throttled request: the Retry-After seconds, 2 by default, at most 10. */
export function retryDelayMs(retryAfter: string | null): number {
  const seconds = Number(retryAfter);
  return Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds : 2, 10) * 1000;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calls Microsoft Graph with a bearer token. Retries once with a fresh token on 401, and up to
 * twice when Graph throttles (429, or 503 for reads, which change nothing when repeated).
 */
export async function api<T = unknown>(url: string, opts: RequestOptions = {}): Promise<T> {
  const full = absolute(url);
  const method = opts.method ?? 'GET';
  let renewed = false;
  let forceRefresh = !!opts.forceRefresh;
  for (let throttled = 0; ; ) {
    const token = await getToken({ ...opts, forceRefresh });
    forceRefresh = !!opts.forceRefresh;
    const res = await fetch(full, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'omit',
      // Graph answers these calls directly. A redirect could take the token to another host.
      redirect: 'error',
    });
    if (res.status === 401 && !renewed && !res.headers.get('www-authenticate')?.includes('claims=')) {
      renewed = true;
      forceRefresh = true;
      continue;
    }
    if ((res.status === 429 || (res.status === 503 && method === 'GET')) && throttled < THROTTLE_RETRIES) {
      throttled++;
      await sleep(retryDelayMs(res.headers.get('retry-after')));
      continue;
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const json = text ? safeJson(text) : undefined;
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
      // A Graph error object without a message falls back to its code, not to the raw JSON.
      const detail = err && typeof err === 'object' ? err : undefined;
      const message = detail ? (detail.message ?? '') : text.slice(0, 300);
      throw new ApiError(res.status, detail?.code ?? '', message, res.headers.get('www-authenticate'));
    }
    return json as T;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Follows @odata.nextLink and returns all items. */
export async function listAll<T>(url: string, opts: RequestOptions = {}): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = url;
  for (let page = 0; next && page < 50; page++) {
    const res: { value?: T[]; '@odata.nextLink'?: string } = await api(next, opts);
    out.push(...(res.value ?? []));
    next = res['@odata.nextLink'];
  }
  return out;
}

export interface BatchResult<T> {
  status: number;
  body: T;
}

/** Runs Graph GET requests through $batch, 20 per call. Results keep the input order. */
export async function graphBatch<T>(urls: string[], opts: RequestOptions = {}): Promise<BatchResult<T>[]> {
  const results: BatchResult<T>[] = new Array(urls.length);
  for (let start = 0; start < urls.length; start += 20) {
    const chunk = urls.slice(start, start + 20);
    const res = await api<{ responses: { id: string; status: number; body: T }[] }>('/$batch', {
      ...opts,
      method: 'POST',
      body: { requests: chunk.map((url, i) => ({ id: String(start + i), method: 'GET', url })) },
    });
    for (const r of res.responses) results[Number(r.id)] = { status: r.status, body: r.body };
  }
  return results;
}
