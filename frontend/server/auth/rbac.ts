import type { NextFunction, Request, Response } from 'express';
import { getGoogleOAuthConfig } from '../config/settings.ts';
import { store } from '../storage/store.ts';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import type { PublicUserDTO, UserRole } from '../types.ts';
import { verifyAccessToken } from './jwt.ts';
export const ACCESS_COOKIE_NAME = 'chessmind_access';
export const REFRESH_COOKIE_NAME = 'chessmind_refresh';

declare global {
  namespace Express {
    interface Request {
      authUser?: PublicUserDTO | null;
      authViaCookie?: boolean;
    }
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        map[k] = decodeURIComponent(v);
      } catch {
        map[k] = v;
      }
    }
  }
  return map;
}

function cookieAttributes(res: Response): string {
  const req = res.req;
  const forwardedProto =
    typeof req?.headers?.['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].toLowerCase()
      : '';
  const isHttps = Boolean(req?.secure || forwardedProto.includes('https'));
  return isHttps
    ? 'Path=/; HttpOnly; Secure; SameSite=None; Partitioned'
    : 'Path=/; HttpOnly; SameSite=Lax';
}

export function setAuthCookies(res: Response, accessToken: string, refreshToken: string) {
  const attrs = cookieAttributes(res);
  res.setHeader('Set-Cookie', [
    `${ACCESS_COOKIE_NAME}=${encodeURIComponent(accessToken)}; ${attrs}; Max-Age=900`,
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(refreshToken)}; ${attrs}; Max-Age=604800`,
  ]);
}
export function clearAuthCookies(res: Response) {
  const attrs = `${cookieAttributes(res)}; Max-Age=0`;
  res.setHeader('Set-Cookie', [
    `${ACCESS_COOKIE_NAME}=; ${attrs}`,
    `${REFRESH_COOKIE_NAME}=; ${attrs}`,
  ]);
}

export function authenticateOptional(req: Request, _res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let viaCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (
    req.method === 'GET' &&
    req.path === '/api/telemetry/stream' &&
    typeof req.query.token === 'string' &&
    req.query.token.trim()
  ) {
    token = req.query.token.trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[ACCESS_COOKIE_NAME]) {
      token = cookies[ACCESS_COOKIE_NAME];
      viaCookie = true;
    }
  }

  if (!token) {
    req.authUser = null;
    req.authViaCookie = false;
    next();
    return;
  }

  const payload = verifyAccessToken(token);
  if (!payload) {
    req.authUser = null;
    req.authViaCookie = viaCookie;
    next();
    return;
  }

  const storedUser = store.findUserById(payload.sub);
  if (!storedUser) {
    req.authUser = null;
    req.authViaCookie = viaCookie;
    next();
    return;
  }

  req.authUser = store.toPublicUser(storedUser);
  req.authViaCookie = viaCookie;
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.authUser) {
    res.status(401).json({
      error: {
        kind: 'unauthorized',
        message: 'Потрібна авторизація для виконання цієї дії.',
        retryable: false,
        request_id: String(res.locals.requestId || '-'),
      },
    });
    return;
  }
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const requestId = String(res.locals.requestId || '-');
    if (!req.authUser) {
      res.status(401).json({
        error: {
          kind: 'unauthorized',
          message: 'Потрібна авторизація.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    if (!allowedRoles.includes(req.authUser.role)) {
      emitTelemetry(
        'WARNING',
        `RBAC denied ${req.method} ${req.path} for ${req.authUser.email} (role=${req.authUser.role})`,
        requestId,
        { component: 'rbac' },
      );
      res.status(403).json({
        error: {
          kind: 'forbidden',
          message: 'Недостатньо прав доступу (RBAC). Необхідна роль адміністратора.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    next();
  };
}

/**
 * CSRF protection for cookie-authenticated state-changing requests.
 * Checks Origin / Referer against Host / X-Forwarded-Host / APP_URL or requires X-Requested-With.
 */
export function verifyCsrfOrigin(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  // Bearer token requests are inherently immune to CSRF
  if (req.headers.authorization?.startsWith('Bearer ')) {
    next();
    return;
  }

  const cookies = parseCookies(req.headers.cookie);
  if (!cookies[ACCESS_COOKIE_NAME] && !cookies[REFRESH_COOKIE_NAME]) {
    next();
    return;
  }

  if (req.headers['x-requested-with']) {
    next();
    return;
  }

  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const sourceHeader = origin || referer;
  if (!sourceHeader) {
    // Allow same-origin requests without Origin header only if Sec-Fetch-Site is same-origin
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite === 'same-origin') {
      next();
      return;
    }
    res.status(403).json({
      error: {
        kind: 'csrf_rejected',
        message: 'Перевірка CSRF не пройдена.',
        retryable: false,
        request_id: String(res.locals.requestId || '-'),
      },
    });
    return;
  }

  try {
    const parsedSource = new URL(sourceHeader);
    const allowedHosts = new Set<string>();
    const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
    if (typeof hostHeader === 'string') {
      allowedHosts.add(hostHeader.split(',')[0].trim().toLowerCase());
    }
    const { appUrl } = getGoogleOAuthConfig();
    if (appUrl) {
      allowedHosts.add(new URL(appUrl).host.toLowerCase());
    }

    if (allowedHosts.has(parsedSource.host.toLowerCase())) {
      next();
      return;
    }
  } catch {
    // Fall through to 403
  }

  res.status(403).json({
    error: {
      kind: 'csrf_rejected',
      message: 'Невідповідне джерело запиту (CSRF).',
      retryable: false,
      request_id: String(res.locals.requestId || '-'),
    },
  });
}

export function createRateLimiter(options: { windowMs: number; max: number; keyPrefix: string }) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) || 'unknown';
    const key = `${options.keyPrefix}:${req.authUser?.user_id || ip}`;
    const now = Date.now();
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.max) {
      res.status(429).json({
        error: {
          kind: 'rate_limit',
          message: 'Забагато запитів. Будь ласка, спробуйте трохи пізніше.',
          retryable: true,
          request_id: String(res.locals.requestId || '-'),
        },
      });
      return;
    }

    existing.count += 1;
    next();
  };
}
