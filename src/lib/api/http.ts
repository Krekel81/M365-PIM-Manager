import { getToken, type Resource, type TokenOptions } from '../auth/tokens';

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

export const GRAPH = 'https://graph.microsoft.com/v1.0';
export const ARM = 'https://management.azure.com';

export interface RequestOptions extends TokenOptions {
  method?: string;
  body?: unknown;
}

function resourceOf(url: string): Resource {
  return url.startsWith(ARM) ? 'arm' : 'graph';
}

function absolute(url: string): string {
  return url.startsWith('https://') ? url : `${GRAPH}${url}`;
}

/** Calls Graph or ARM with a bearer token. Retries once with a fresh token on 401. */
export async function api<T = unknown>(url: string, opts: RequestOptions = {}): Promise<T> {
  const full = absolute(url);
  const resource = resourceOf(full);
  for (let attempt = 0; ; attempt++) {
    const token = await getToken(resource, { ...opts, forceRefresh: attempt > 0 || opts.forceRefresh });
    const res = await fetch(full, {
      method: opts.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401 && attempt === 0 && !res.headers.get('www-authenticate')?.includes('claims=')) continue;
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const json = text ? safeJson(text) : undefined;
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new ApiError(res.status, err?.code ?? '', err?.message ?? text.slice(0, 300), res.headers.get('www-authenticate'));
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

/** Follows @odata.nextLink (Graph) or nextLink (ARM) and returns all items. */
export async function listAll<T>(url: string, opts: RequestOptions = {}): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = url;
  for (let page = 0; next && page < 50; page++) {
    const res: { value?: T[]; '@odata.nextLink'?: string; nextLink?: string } = await api(next, opts);
    out.push(...(res.value ?? []));
    next = res['@odata.nextLink'] ?? res.nextLink;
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
