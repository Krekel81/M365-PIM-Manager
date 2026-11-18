import { describe, expect, it } from 'vitest';
import { base64Url, createPkce, randomString } from '../src/lib/auth/pkce';

describe('pkce test vectors', () => {
  it('matches the example in RFC 7636 appendix B', async () => {
    const octets = new Uint8Array([
      116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132,
      141, 121,
    ]);
    const verifier = base64Url(octets);
    expect(verifier).toBe('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    expect(base64Url(new Uint8Array(digest))).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('creates verifiers that meet the RFC length and character rules', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const { verifier, challenge } = await createPkce();
      expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
      expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      seen.add(verifier);
    }
    expect(seen.size).toBe(20);
  });
});

describe('pkce', () => {
  it('encodes base64url without padding', () => {
    expect(base64Url(new Uint8Array([251, 255, 191]))).toBe('-_-_');
    expect(base64Url(new Uint8Array([1]))).toBe('AQ');
  });

  it('creates random strings of the expected length', () => {
    expect(randomString(32)).toHaveLength(43);
    expect(randomString()).not.toBe(randomString());
  });

  it('matches the RFC 7636 S256 challenge', async () => {
    const { verifier, challenge } = await createPkce();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    expect(challenge).toBe(base64Url(new Uint8Array(digest)));
    expect(verifier.length).toBeGreaterThanOrEqual(43);
  });
});
