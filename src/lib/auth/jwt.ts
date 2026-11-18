export interface JwtClaims {
  oid?: string;
  tid?: string;
  upn?: string;
  preferred_username?: string;
  unique_name?: string;
  name?: string;
  exp?: number;
  amr?: string[];
  acrs?: string[];
  [key: string]: unknown;
}

/** Decodes the payload of a JWT without validating it. Only used to read claims of tokens we received ourselves. */
export function decodeJwt(token: string): JwtClaims {
  const part = token.split('.')[1];
  if (!part) throw new Error('Token is not a JWT');
  const padded = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as JwtClaims;
}

/** True when the token proves MFA was performed. */
export function hasMfa(claims: JwtClaims): boolean {
  return Array.isArray(claims.amr) && claims.amr.includes('mfa');
}

/** True when the token carries the given authentication context. */
export function hasAuthContext(claims: JwtClaims, acr: string): boolean {
  return Array.isArray(claims.acrs) && claims.acrs.includes(acr);
}
