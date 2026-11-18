import { describe, expect, it } from 'vitest';
import { explainAuthError } from '@/lib/auth/hints';

describe('explainAuthError', () => {
  it('says where to fix errors that come from the app registration or the tenant', () => {
    expect(explainAuthError("AADSTS50011: The redirect URI 'x' specified in the request does not match.")).toBe(
      'The redirect URI is not registered on the app registration. Add it under Mobile and desktop applications. (AADSTS50011)',
    );
    expect(explainAuthError('AADSTS50105: Your administrator has configured the application to block users.')).toBe(
      'Your account is not assigned to this app. Ask an admin to assign you to its enterprise application. (AADSTS50105)',
    );
    expect(explainAuthError("AADSTS50194: Application 'x' is not configured as a multi-tenant application.")).toBe(
      'This app registration is single tenant. Enter your tenant ID or domain under Tenant in Settings. (AADSTS50194)',
    );
    expect(explainAuthError('AADSTS65001: The user or administrator has not consented to use the application.')).toBe(
      'Nobody has consented to the permissions of this app yet. Ask an admin to grant admin consent. (AADSTS65001)',
    );
    expect(explainAuthError("AADSTS700016: Application with identifier 'x' was not found in the directory.")).toBe(
      'This client id is not known in the tenant. Check the client id and the tenant in Settings. (AADSTS700016)',
    );
    expect(explainAuthError("AADSTS7000218: The request body must contain the following parameter: 'client_assertion' or 'client_secret'.")).toBe(
      'The app registration expects a client secret. Register the redirect URI under Mobile and desktop applications, not Web. (AADSTS7000218)',
    );
  });

  it('finds the code anywhere in the text', () => {
    expect(explainAuthError('invalid_request: AADSTS50105: blocked')).toMatch(/\(AADSTS50105\)$/);
  });

  it('does not take a longer code for a known one', () => {
    expect(explainAuthError('AADSTS501050: something else')).toBe('AADSTS501050: something else');
    expect(explainAuthError('AADSTS70001: disabled')).toBe('AADSTS70001: disabled');
  });

  it('keeps other errors as Microsoft wrote them', () => {
    for (const text of ['AADSTS70043: The refresh token has expired.', 'access_denied', '', 'Sign-in was cancelled.']) {
      expect(explainAuthError(text)).toBe(text);
    }
  });
});
