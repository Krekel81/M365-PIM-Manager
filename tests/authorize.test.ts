import { describe, expect, it } from 'vitest';
import { authorizeUrl, isRedirect } from '../src/lib/auth/authorize';

const NATIVE = 'https://login.microsoftonline.com/common/oauth2/nativeclient';

describe('authorize', () => {
  it('builds the authorize URL', () => {
    const url = new URL(
      authorizeUrl(
        {
          tenant: 'contoso.onmicrosoft.com',
          clientId: 'client',
          redirectUri: 'http://localhost',
          scopes: ['openid', 'User.Read'],
          claims: '{"access_token":{}}',
          loginHint: 'a@b.c',
        },
        'challenge',
        'state',
      ),
    );
    expect(url.pathname).toBe('/contoso.onmicrosoft.com/oauth2/v2.0/authorize');
    expect(url.searchParams.get('scope')).toBe('openid User.Read');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('claims')).toBe('{"access_token":{}}');
    expect(url.searchParams.get('login_hint')).toBe('a@b.c');
    expect(url.searchParams.has('prompt')).toBe(false);
  });

  it('recognises the redirect URI', () => {
    expect(isRedirect('http://localhost/?code=1', 'http://localhost')).toBe(true);
    expect(isRedirect('http://localhost?code=1', 'http://localhost/')).toBe(true);
    expect(isRedirect(`${NATIVE}?code=1`, NATIVE)).toBe(true);
    expect(isRedirect('https://login.microsoftonline.com/common/oauth2/v2.0/authorize', NATIVE)).toBe(false);
    expect(isRedirect('http://localhost:8080/?code=1', 'http://localhost')).toBe(false);
  });
});
