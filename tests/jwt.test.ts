import { describe, expect, it } from 'vitest';
import { decodeJwt, hasAuthContext, hasMfa } from '../src/lib/auth/jwt';
import { base64Url } from '../src/lib/auth/pkce';

function fakeJwt(payload: object): string {
  const enc = (o: object) => base64Url(new TextEncoder().encode(JSON.stringify(o)));
  return `${enc({ alg: 'none' })}.${enc(payload)}.sig`;
}

describe('jwt', () => {
  it('decodes claims including non-ASCII names', () => {
    const claims = decodeJwt(fakeJwt({ oid: 'abc', name: 'Zoë Müller', amr: ['pwd', 'mfa'], acrs: ['c1'] }));
    expect(claims.oid).toBe('abc');
    expect(claims.name).toBe('Zoë Müller');
    expect(hasMfa(claims)).toBe(true);
    expect(hasAuthContext(claims, 'c1')).toBe(true);
    expect(hasAuthContext(claims, 'c2')).toBe(false);
  });

  it('reports missing MFA', () => {
    expect(hasMfa(decodeJwt(fakeJwt({ amr: ['pwd'] })))).toBe(false);
    expect(hasMfa(decodeJwt(fakeJwt({})))).toBe(false);
  });

  it('rejects tokens that are not JWTs', () => {
    expect(() => decodeJwt('opaque')).toThrow();
  });
});
