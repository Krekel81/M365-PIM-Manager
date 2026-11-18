/**
 * What to do about sign-in errors that come from how the app registration or the tenant is set up.
 * Microsoft's own text says what went wrong, but not where to fix it.
 */
const HINTS: Record<string, string> = {
  AADSTS50011: 'The redirect URI is not registered on the app registration. Add it under Mobile and desktop applications.',
  AADSTS50105: 'Your account is not assigned to this app. Ask an admin to assign you to its enterprise application.',
  AADSTS50194: 'This app registration is single tenant. Enter your tenant ID or domain under Tenant in Settings.',
  AADSTS65001: 'Nobody has consented to the permissions of this app yet. Ask an admin to grant admin consent.',
  AADSTS700016: 'This client id is not known in the tenant. Check the client id and the tenant in Settings.',
  AADSTS7000218:
    'The app registration expects a client secret. Register the redirect URI under Mobile and desktop applications, not Web.',
};

/** Puts the fix in place of a known AADSTS error, and keeps any other text as it is. */
export function explainAuthError(text: string): string {
  const code = /\bAADSTS\d+/.exec(text)?.[0];
  const hint = code ? HINTS[code] : undefined;
  return hint ? `${hint} (${code})` : text;
}
