import crypto from 'node:crypto';
import { getJwtSecret } from '../config/settings.ts';
import type { UserRole } from '../types.ts';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  username: string;
  role: UserRole;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf-8');
}

export function signAccessToken(
  claims: Omit<AccessTokenPayload, 'iat' | 'exp'>,
  ttlSeconds = 900,
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: AccessTokenPayload = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds,
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', getJwtSecret()).update(data).digest();
  return `${data}.${base64UrlEncode(sig)}`;
}

export function verifyAccessToken(token: string): AccessTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const data = `${headerB64}.${payloadB64}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', getJwtSecret()).update(data).digest(),
    );
    const a = Buffer.from(sigB64, 'utf-8');
    const b = Buffer.from(expectedSig, 'utf-8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    const payload = JSON.parse(base64UrlDecode(payloadB64)) as AccessTokenPayload;
    if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function createOpaqueRefreshToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString('base64url');
  const hash = hashToken(raw);
  return { raw, hash };
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) return false;
    const actual = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function signOAuthState(redirectOrigin?: string): string {
  const payload = {
    nonce: crypto.randomBytes(16).toString('hex'),
    iat: Date.now(),
    origin: redirectOrigin || '',
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', getJwtSecret()).update(encoded).digest(),
  );
  return `${encoded}.${sig}`;
}

export function verifyOAuthState(state: string): { valid: boolean; origin?: string } {
  try {
    const [encoded, sig] = state.split('.');
    if (!encoded || !sig) return { valid: false };
    const expected = base64UrlEncode(
      crypto.createHmac('sha256', getJwtSecret()).update(encoded).digest(),
    );
    const a = Buffer.from(sig, 'utf-8');
    const b = Buffer.from(expected, 'utf-8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false };
    }
    const parsed = JSON.parse(base64UrlDecode(encoded)) as { iat?: number; origin?: string };
    if (!parsed.iat || Date.now() - parsed.iat > 10 * 60 * 1000) {
      return { valid: false };
    }
    return { valid: true, origin: parsed.origin };
  } catch {
    return { valid: false };
  }
}
