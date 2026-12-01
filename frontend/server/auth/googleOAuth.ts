import { getGoogleOAuthConfig } from '../config/settings.ts';
import { signOAuthState } from './jwt.ts';

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

export function resolveRedirectUri(requestOrigin?: string): string {
  const { appUrl } = getGoogleOAuthConfig();
  const base = appUrl || (requestOrigin || '').replace(/\/+$/, '');
  return `${base}/auth/callback`;
}

export function buildGoogleOAuthUrl(requestOrigin?: string): {
  configured: boolean;
  url: string | null;
  redirectUri: string;
} {
  const cfg = getGoogleOAuthConfig();
  const redirectUri = resolveRedirectUri(requestOrigin);
  if (!cfg.configured) {
    return { configured: false, url: null, redirectUri };
  }

  const state = signOAuthState(requestOrigin);
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'offline',
    prompt: 'select_account',
    state,
  });

  return {
    configured: true,
    url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    redirectUri,
  };
}

export async function verifyGoogleIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
  const cfg = getGoogleOAuthConfig();
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
    { signal: AbortSignal.timeout(8000) },
  );

  if (!res.ok) {
    throw new Error('Google ID token verification failed');
  }

  const info = (await res.json()) as {
    sub?: string;
    email?: string;
    email_verified?: string | boolean;
    name?: string;
    picture?: string;
    aud?: string;
    iss?: string;
    exp?: string;
  };

  if (cfg.clientId && info.aud !== cfg.clientId) {
    throw new Error('Google token audience mismatch');
  }

  const validIssuer =
    info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  if (!validIssuer) {
    throw new Error('Google token issuer mismatch');
  }

  const emailVerified = info.email_verified === true || info.email_verified === 'true';
  if (!emailVerified || !info.email || !info.sub) {
    throw new Error('Google account email is not verified');
  }

  if (info.exp && Number(info.exp) * 1000 < Date.now()) {
    throw new Error('Google ID token expired');
  }

  return {
    sub: info.sub,
    email: info.email.trim().toLowerCase(),
    email_verified: true,
    name: info.name,
    picture: info.picture,
  };
}

export async function exchangeGoogleCodeForIdentity(
  code: string,
  redirectUri: string,
): Promise<VerifiedGoogleIdentity> {
  const cfg = getGoogleOAuthConfig();
  if (!cfg.configured) {
    throw new Error('Google OAuth is not configured on the server');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
    signal: AbortSignal.timeout(8000),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Google token exchange failed (${tokenRes.status}): ${errText.slice(0, 120)}`);
  }

  const tokenData = (await tokenRes.json()) as { id_token?: string; access_token?: string };
  if (!tokenData.id_token) {
    throw new Error('Google token response did not include an id_token');
  }

  return verifyGoogleIdToken(tokenData.id_token);
}
