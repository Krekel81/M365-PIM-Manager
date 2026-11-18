import { describe, expect, it } from 'vitest';
import { decodeJwt, hasAuthContext, hasMfa } from '../src/lib/auth/jwt';
import { base64Url } from '../src/lib/auth/pkce';

describe('more jwt decoding', () => {
  it('decodes payloads that use the URL safe alphabet and need padding', () => {
    const encoded = base64Url(new TextEncoder().encode(JSON.stringify({ s: '???>>>' })));
    expect(encoded).toMatch(/[-_]/);
    expect(encoded.length % 4).not.toBe(0);
    expect(decodeJwt(`h.${encoded}.s`)).toEqual({ s: '???>>>' });
  });

  it('rejects a payload that is not JSON', () => {
    expect(() => decodeJwt('h.bm90IGpzb24.s')).toThrow();
  });

  it('reads MFA and the authentication context only from arrays', () => {
    expect(hasMfa({ amr: 'mfa' as unknown as string[] })).toBe(false);
    expect(hasAuthContext({}, 'c1')).toBe(false);
    expect(hasAuthContext({ acrs: 'c1' as unknown as string[] }, 'c1')).toBe(false);
  });
});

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
