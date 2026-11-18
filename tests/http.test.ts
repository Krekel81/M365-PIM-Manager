import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getToken } from '@/lib/auth/tokens';
import { ApiError, api, GRAPH, graphBatch, listAll, retryDelayMs } from '@/lib/api/http';
import { bodyOf, graphError, headersOf, installFetch, json, noContent, textResponse, urlOf, type FetchMock } from './helpers/fetch';

vi.mock('@/lib/auth/tokens', () => ({ getToken: vi.fn(async () => 'token-1') }));

const tokenMock = vi.mocked(getToken);
let fetchMock: FetchMock;

/** Settles a promise into a value so a rejection while timers advance is not reported as unhandled. */
function settle<T>(p: Promise<T>) {
  return p.then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error }),
  );
}

beforeEach(() => {
  tokenMock.mockReset();
  tokenMock.mockResolvedValue('token-1');
  fetchMock = installFetch();
});

describe('api', () => {
  it('calls Graph with a bearer token and returns the JSON', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'me' }));
    expect(await api('/me')).toEqual({ id: 'me' });
    expect(urlOf(fetchMock, 0)).toBe(`${GRAPH}/me`);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer token-1' } });
    expect(headersOf(fetchMock, 0)).not.toHaveProperty('Content-Type');
  });

  it('keeps absolute URLs such as next links', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await api('https://graph.microsoft.com/v1.0/next?$skiptoken=1');
    expect(urlOf(fetchMock, 0)).toBe('https://graph.microsoft.com/v1.0/next?$skiptoken=1');
  });

  it('sends no cookies and refuses redirects, so the token stays with Graph', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await api('/me');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
  });

  it('never sends the token to another host, whatever a response links to', async () => {
    for (const url of [
      'https://evil.example/v1.0/me',
      'https://graph.microsoft.com.evil.example/v1.0/me',
      'https://graph.microsoft.com@evil.example/v1.0/me',
      'https://graph.microsoft.com:8443/v1.0/me',
      'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    ]) {
      await expect(api(url)).rejects.toThrow('Refused to send the Graph token to another host.');
    }
    expect(tokenMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a relative path as a Graph path', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await api('/roleManagement/directory/roleEligibilityScheduleInstances?$filter=principalId eq \'x\'');
    expect(urlOf(fetchMock, 0).startsWith(`${GRAPH}/roleManagement/`)).toBe(true);
  });

  it('sends a JSON body', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'r1', status: 'Provisioned' }, 201));
    const out = await api('/requests', { method: 'POST', body: { action: 'selfActivate' } });
    expect(out).toEqual({ id: 'r1', status: 'Provisioned' });
    expect(headersOf(fetchMock, 0)['Content-Type']).toBe('application/json');
    expect(bodyOf(fetchMock, 0)).toEqual({ action: 'selfActivate' });
  });

  it('passes the token options on', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await api('/me', { claims: '{"x":1}', interactive: false });
    expect(tokenMock).toHaveBeenCalledWith({ claims: '{"x":1}', interactive: false, forceRefresh: false });
  });

  it('returns undefined for 204 and for an empty body', async () => {
    fetchMock.mockResolvedValueOnce(noContent());
    expect(await api('/x', { method: 'POST' })).toBeUndefined();
    fetchMock.mockResolvedValueOnce(textResponse('', 200));
    expect(await api('/x')).toBeUndefined();
  });

  it('returns text that is not JSON as it is', async () => {
    fetchMock.mockResolvedValueOnce(textResponse('plain', 200));
    expect(await api('/x')).toBe('plain');
  });

  it('throws an ApiError with the Graph error code and message', async () => {
    fetchMock.mockResolvedValueOnce(graphError(400, 'RoleAssignmentRequestPolicyValidationFailed', 'JustificationRule failed'));
    const error = (await settle(api('/x'))).error as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'RoleAssignmentRequestPolicyValidationFailed', message: 'JustificationRule failed' });
    expect(error.name).toBe('ApiError');
  });

  it('uses the response text, or the status, when there is no Graph error', async () => {
    fetchMock.mockResolvedValueOnce(textResponse('x'.repeat(400), 500));
    const long = (await settle(api('/x'))).error as ApiError;
    expect(long.message).toHaveLength(300);
    fetchMock.mockResolvedValueOnce(textResponse('', 502));
    expect(((await settle(api('/x', { method: 'POST' }))).error as ApiError).message).toBe('HTTP 502');
    fetchMock.mockResolvedValueOnce(json({ error: { code: 'OnlyCode' } }, 400));
    expect(((await settle(api('/x'))).error as ApiError).message).toBe('OnlyCode');
    fetchMock.mockResolvedValueOnce(json({ error: 'invalid_request' }, 400));
    expect(((await settle(api('/x'))).error as ApiError).message).toBe('{"error":"invalid_request"}');
  });

  it('retries once with a fresh token on 401', async () => {
    fetchMock.mockResolvedValueOnce(textResponse('', 401)).mockResolvedValueOnce(json({ ok: 1 }));
    tokenMock.mockResolvedValueOnce('old').mockResolvedValueOnce('new');
    expect(await api('/me')).toEqual({ ok: 1 });
    expect(tokenMock.mock.calls.map((c) => c[0]?.forceRefresh)).toEqual([false, true]);
    expect(headersOf(fetchMock, 1).Authorization).toBe('Bearer new');
  });

  it('gives up after the second 401', async () => {
    fetchMock.mockResolvedValue(graphError(401, 'InvalidAuthenticationToken', 'Expired'));
    const { error } = await settle(api('/me'));
    expect(error).toMatchObject({ status: 401, code: 'InvalidAuthenticationToken' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a claims challenge and passes the header on', async () => {
    const header = 'Bearer error="insufficient_claims", claims="eyJ9"';
    fetchMock.mockResolvedValueOnce(graphError(401, 'AcrsRequired', 'Needs more', { 'www-authenticate': header }));
    const { error } = await settle(api('/x', { method: 'POST' }));
    expect(error).toMatchObject({ status: 401, authenticate: header });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('only forces a token refresh for the retry after a 401', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(textResponse('', 401))
      .mockResolvedValueOnce(textResponse('', 429, { 'retry-after': '1' }))
      .mockResolvedValueOnce(json({ ok: 1 }));
    const run = settle(api('/me'));
    await vi.advanceTimersByTimeAsync(1000);
    expect((await run).value).toEqual({ ok: 1 });
    expect(tokenMock.mock.calls.map((c) => c[0]?.forceRefresh)).toEqual([false, true, false]);
  });

  it('keeps forcing a refresh when the caller asked for it', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await api('/me', { forceRefresh: true });
    expect(tokenMock).toHaveBeenCalledWith(expect.objectContaining({ forceRefresh: true }));
  });

  it('waits for Retry-After and retries a throttled request', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(textResponse('', 429, { 'retry-after': '3' })).mockResolvedValueOnce(json({ ok: 1 }));
    const run = settle(api('/x', { method: 'POST', body: {} }));
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await run).value).toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops retrying after two throttled attempts', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(graphError(429, 'TooManyRequests', 'Slow down'));
    const run = settle(api('/x'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await run).error).toMatchObject({ status: 429, code: 'TooManyRequests' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries 503 for reads but not for writes', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(textResponse('', 503)).mockResolvedValueOnce(json({ ok: 1 }));
    const read = settle(api('/x'));
    await vi.advanceTimersByTimeAsync(2000);
    expect((await read).value).toEqual({ ok: 1 });

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(graphError(503, 'ServiceUnavailable', 'Busy'));
    const write = await settle(api('/x', { method: 'POST', body: {} }));
    expect(write.error).toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes token errors on without calling Graph', async () => {
    tokenMock.mockRejectedValueOnce(new Error('Sign in first.'));
    await expect(api('/me')).rejects.toThrow('Sign in first.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('retryDelayMs', () => {
  it('uses Retry-After seconds between a default of 2 and a cap of 10', () => {
    expect(retryDelayMs(null)).toBe(2000);
    expect(retryDelayMs('5')).toBe(5000);
    expect(retryDelayMs('1.5')).toBe(1500);
    expect(retryDelayMs('120')).toBe(10_000);
    expect(retryDelayMs('0')).toBe(2000);
    expect(retryDelayMs('-3')).toBe(2000);
    expect(retryDelayMs('Wed, 21 Oct 2026 07:28:00 GMT')).toBe(2000);
  });
});

describe('listAll', () => {
  it('follows next links and collects every page', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ value: [1, 2], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/p2' }))
      .mockResolvedValueOnce(json({ value: [3], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/p3' }))
      .mockResolvedValueOnce(json({}));
    expect(await listAll('/items', { interactive: false })).toEqual([1, 2, 3]);
    expect([0, 1, 2].map((i) => urlOf(fetchMock, i))).toEqual([
      `${GRAPH}/items`,
      'https://graph.microsoft.com/v1.0/p2',
      'https://graph.microsoft.com/v1.0/p3',
    ]);
    expect(tokenMock).toHaveBeenCalledWith(expect.objectContaining({ interactive: false }));
  });

  it('refuses a next link that leads away from Graph', async () => {
    fetchMock.mockResolvedValueOnce(json({ value: [1], '@odata.nextLink': 'https://evil.example/v1.0/p2' }));
    await expect(listAll('/items')).rejects.toThrow('Refused to send the Graph token to another host.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tokenMock).toHaveBeenCalledTimes(1);
  });

  it('stops after 50 pages', async () => {
    fetchMock.mockImplementation(async () => json({ value: [1], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/again' }));
    expect(await listAll('/loop')).toHaveLength(50);
    expect(fetchMock).toHaveBeenCalledTimes(50);
  });
});

describe('graphBatch', () => {
  it('sends GET requests in chunks of 20 and keeps the input order', async () => {
    const urls = Array.from({ length: 45 }, (_, i) => `/groups/${i}`);
    fetchMock.mockImplementation(async (_url, init) => {
      const { requests } = JSON.parse(String(init?.body)) as { requests: { id: string; url: string }[] };
      // Graph answers in any order.
      const responses = [...requests].reverse().map((r) => ({ id: r.id, status: 200, body: { url: r.url } }));
      return json({ responses });
    });
    const results = await graphBatch<{ url: string }>(urls);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(urlOf(fetchMock, 0)).toBe(`${GRAPH}/$batch`);
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    const second = bodyOf(fetchMock, 1) as { requests: { id: string; method: string; url: string }[] };
    expect(second.requests).toHaveLength(20);
    expect(second.requests[0]).toEqual({ id: '20', method: 'GET', url: '/groups/20' });
    expect((bodyOf(fetchMock, 2) as { requests: unknown[] }).requests).toHaveLength(5);
    expect(results.map((r) => r.body.url)).toEqual(urls);
  });

  it('keeps failed responses so callers can skip them', async () => {
    fetchMock.mockResolvedValueOnce(json({ responses: [{ id: '0', status: 403, body: { error: { code: 'Forbidden' } } }] }));
    expect(await graphBatch(['/x'])).toEqual([{ status: 403, body: { error: { code: 'Forbidden' } } }]);
  });

  it('makes no call for an empty list', async () => {
    expect(await graphBatch([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
