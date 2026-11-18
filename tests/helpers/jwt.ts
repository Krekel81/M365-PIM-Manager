/** Unsigned JWTs for tests. Only the payload matters to the code under test. */
export function base64Url(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fakeJwt(claims: Record<string, unknown>): string {
  return `${base64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${base64Url(JSON.stringify(claims))}.signature`;
}

export const USER_CLAIMS = { oid: 'oid-1', tid: 'tenant-1', preferred_username: 'admin@contoso.com', name: 'Admin' };
