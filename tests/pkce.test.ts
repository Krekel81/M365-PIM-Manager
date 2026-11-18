import { describe, expect, it } from 'vitest';
import { base64Url, createPkce, randomString } from '../src/lib/auth/pkce';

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
