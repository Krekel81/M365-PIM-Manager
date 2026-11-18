/** A fetch stub for code that calls Microsoft Graph or the token endpoint. */
import { vi } from 'vitest';

export type FetchMock = ReturnType<typeof installFetch>;

export function installFetch() {
  const mock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', mock);
  return mock;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export function textResponse(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}

export function graphError(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return json({ error: { code, message } }, status, headers);
}

/** The URL of a fetch call, decoded so filters read naturally. */
export function urlOf(mock: FetchMock, index: number): string {
  return decodeURIComponent(String(mock.mock.calls[index][0]));
}

export function bodyOf(mock: FetchMock, index: number): unknown {
  const body = mock.mock.calls[index][1]?.body;
  return typeof body === 'string' ? JSON.parse(body) : body;
}

export function headersOf(mock: FetchMock, index: number): Record<string, string> {
  return (mock.mock.calls[index][1]?.headers ?? {}) as Record<string, string>;
}
