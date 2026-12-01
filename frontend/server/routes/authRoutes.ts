import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import {
  buildGoogleOAuthUrl,
  exchangeGoogleCodeForIdentity,
  resolveRedirectUri,
  verifyGoogleIdToken,
} from '../auth/googleOAuth.ts';
import {
  createOpaqueRefreshToken,
  hashPassword,
  hashToken,
  signAccessToken,
  verifyOAuthState,
  verifyPassword,
} from '../auth/jwt.ts';
import {
  clearAuthCookies,
  createRateLimiter,
  parseCookies,
  REFRESH_COOKIE_NAME,
  setAuthCookies,
} from '../auth/rbac.ts';
import {
  getAdminLoginSecret,
  getGoogleOAuthConfig,
  PRIMARY_ADMIN_EMAIL,
  PRIMARY_ADMIN_NAME,
} from '../config/settings.ts';
import { store } from '../storage/store.ts';
import { emitTelemetry } from '../telemetry/telemetryService.ts';
import type { UserAccount } from '../types.ts';

function issueSessionTokens(user: UserAccount, res: Response) {
  const accessToken = signAccessToken(
    {
      sub: user.user_id,
      email: user.email,
      username: user.username,
      role: user.role,
    },
    900,
  );
  const { raw: refreshRaw, hash: refreshHash } = createOpaqueRefreshToken();
  store.saveRefreshToken({
    token_id: `rt-${crypto.randomUUID().slice(0, 12)}`,
    user_id: user.user_id,
    token_hash: refreshHash,
    expires_at: Date.now() + 7 * 24 * 60 * 60 * 1000,
    revoked: false,
    created_at: new Date().toISOString(),
  });
  setAuthCookies(res, accessToken, refreshRaw);
  return { accessToken, refreshToken: refreshRaw };
}

function getRequestOrigin(req: Request): string {
  const proto =
    (typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim()
      : req.protocol) || 'https';
  const host =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : req.headers.host) || 'localhost:3000';
  return `${proto}://${host}`;
}

export function createAuthRouter(): Router {
  const router = Router();
  const authRateLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    keyPrefix: 'auth',
  });

  router.get('/api/auth/me', (req: Request, res: Response) => {
    const googleCfg = getGoogleOAuthConfig();
    if (!req.authUser) {
      res.json({
        authenticated: false,
        user: null,
        google_oauth_configured: googleCfg.configured,
        google_callback_url: resolveRedirectUri(getRequestOrigin(req)),
      });
      return;
    }
    res.json({
      authenticated: true,
      user: req.authUser,
      google_oauth_configured: googleCfg.configured,
      google_callback_url: resolveRedirectUri(getRequestOrigin(req)),
    });
  });

  router.get('/api/auth/google/url', authRateLimiter, (req: Request, res: Response) => {
    const origin = getRequestOrigin(req);
    const result = buildGoogleOAuthUrl(origin);
    if (!result.configured || !result.url) {
      res.status(503).json({
        configured: false,
        redirect_uri: result.redirectUri,
        error: {
          kind: 'oauth_not_configured',
          message:
            'Google OAuth 2.0 ще не налаштовано (додайте GOOGLE_CLIENT_ID та GOOGLE_CLIENT_SECRET у налаштуваннях сервера).',
          retryable: false,
          request_id: String(res.locals.requestId || '-'),
        },
      });
      return;
    }
    res.json({
      configured: true,
      url: result.url,
      redirect_uri: result.redirectUri,
    });
  });

  router.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || crypto.randomUUID());
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

    if (oauthError) {
      res.status(400).send(renderOAuthResultPage(false, 'Авторизацію через Google скасовано.'));
      return;
    }

    const stateCheck = verifyOAuthState(state);
    if (!code || !stateCheck.valid) {
      res.status(400).send(renderOAuthResultPage(false, 'Недійсний стан авторизації (OAuth state).'));
      return;
    }

    try {
      const redirectUri = resolveRedirectUri(stateCheck.origin || getRequestOrigin(req));
      const identity = await exchangeGoogleCodeForIdentity(code, redirectUri);
      const user = store.upsertGoogleUser(identity);
      const tokens = issueSessionTokens(user, res);

      store.addAuditLog({
        actor_id: user.user_id,
        actor_email: user.email,
        actor_name: user.username,
        action: 'GOOGLE_LOGIN',
        target_id: user.user_id,
        details: `Verified Google OAuth login (role=${user.role}, email_verified=${identity.email_verified})`,
        request_id: requestId,
      });

      emitTelemetry(
        'INFO',
        `Google OAuth login verified: ${user.email} (role=${user.role})`,
        requestId,
        { component: 'auth' },
      );

      res
        .status(200)
        .send(
          renderOAuthResultPage(
            true,
            'Авторизація успішна. Вікно закриється автоматично.',
            tokens.accessToken,
          ),
        );
    } catch (err) {
      emitTelemetry(
        'ERROR',
        `Google OAuth callback error: ${err instanceof Error ? err.message : 'unknown'}`,
        requestId,
        { component: 'auth' },
      );
      res
        .status(401)
        .send(renderOAuthResultPage(false, 'Не вдалося підтвердити Google-акаунт на сервері.'));
    }
  });

  // Server-side verification of a Google ID token (for Google Identity Services or tests)
  router.post('/api/auth/google/verify', authRateLimiter, async (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || crypto.randomUUID());
    const idToken = typeof req.body?.id_token === 'string' ? req.body.id_token.trim() : '';
    if (!idToken) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Поле id_token є обовʼязковим.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    try {
      const identity = await verifyGoogleIdToken(idToken);
      const user = store.upsertGoogleUser(identity);
      const tokens = issueSessionTokens(user, res);
      store.addAuditLog({
        actor_id: user.user_id,
        actor_email: user.email,
        actor_name: user.username,
        action: 'GOOGLE_ID_TOKEN_LOGIN',
        target_id: user.user_id,
        details: `Verified Google ID token login (role=${user.role})`,
        request_id: requestId,
      });
      res.json({
        authenticated: true,
        user: store.toPublicUser(user),
        access_token: tokens.accessToken,
      });
    } catch (err) {
      res.status(401).json({
        error: {
          kind: 'invalid_google_token',
          message: err instanceof Error ? err.message : 'Недійсний Google ID токен.',
          retryable: false,
          request_id: requestId,
        },
      });
    }
  });

  router.post('/api/auth/admin/login', authRateLimiter, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || crypto.randomUUID());
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';

    if (!username || !email || !secret || secret.length > 256) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Введіть Gmail, імʼя адміністратора та секрет доступу.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const configuredSecret = getAdminLoginSecret();
    if (!configuredSecret) {
      res.status(503).json({
        error: {
          kind: 'admin_login_not_configured',
          message: 'Задайте ADMIN_LOGIN_SECRET у серверному .env (мінімум 32 символи).',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const submittedDigest = crypto.createHash('sha256').update(secret).digest();
    const configuredDigest = crypto.createHash('sha256').update(configuredSecret).digest();
    const secretMatches = crypto.timingSafeEqual(submittedDigest, configuredDigest);
    if (
      email !== PRIMARY_ADMIN_EMAIL ||
      username.toLowerCase() !== PRIMARY_ADMIN_NAME.toLowerCase() ||
      !secretMatches
    ) {
      res.status(401).json({
        error: {
          kind: 'invalid_credentials',
          message: 'Невірний Gmail, імʼя або секрет доступу.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const user = store.upsertConfiguredAdmin();
    const tokens = issueSessionTokens(user, res);
    store.addAuditLog({
      actor_id: user.user_id,
      actor_email: user.email,
      actor_name: user.username,
      action: 'ADMIN_ENV_LOGIN',
      target_id: user.user_id,
      details: 'Admin authenticated using configured environment secret',
      request_id: requestId,
    });
    emitTelemetry('INFO', `Admin signed in using env credentials: ${user.email}`, requestId, {
      component: 'auth',
    });

    res.json({
      authenticated: true,
      user: store.toPublicUser(user),
      access_token: tokens.accessToken,
    });
  });

  // Standard email + password registration (strictly role='player', blocks impersonating admin email)
  router.post('/api/auth/register', authRateLimiter, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || crypto.randomUUID());
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (username.length < 2 || username.length > 40) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Імʼя гравця повинно містити від 2 до 40 символів.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Вкажіть коректну електронну адресу.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Пароль повинен містити щонайменше 8 символів.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (email === PRIMARY_ADMIN_EMAIL) {
      res.status(403).json({
        error: {
          kind: 'admin_google_required',
          message: 'Адміністративний акаунт потребує підтвердженого входу через Google.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }
    if (store.findUserByEmail(email)) {
      res.status(409).json({
        error: {
          kind: 'email_exists',
          message: 'Користувач із такою електронною адресою вже існує.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const user = store.createLocalUser({
      email,
      username,
      passwordHash: hashPassword(password),
    });
    const tokens = issueSessionTokens(user, res);

    emitTelemetry('INFO', `New player registered: ${user.email} (role=${user.role})`, requestId, {
      component: 'auth',
    });

    res.status(201).json({
      authenticated: true,
      user: store.toPublicUser(user),
      access_token: tokens.accessToken,
    });
  });

  // Standard email + password login (strictly refuses admin elevation and Google-only admin account)
  router.post('/api/auth/login', authRateLimiter, (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || crypto.randomUUID());
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      res.status(422).json({
        error: {
          kind: 'validation_error',
          message: 'Введіть електронну адресу та пароль.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    if (email === PRIMARY_ADMIN_EMAIL) {
      res.status(403).json({
        error: {
          kind: 'admin_google_required',
          message: 'Адміністративний вхід дозволений лише через підтверджений Google-акаунт.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const user = store.findUserByEmail(email);
    if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({
        error: {
          kind: 'invalid_credentials',
          message: 'Невірна електронна адреса або пароль.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    store.touchUserLogin(user.user_id);
    const tokens = issueSessionTokens(user, res);

    emitTelemetry('INFO', `Player signed in: ${user.email} (role=${user.role})`, requestId, {
      component: 'auth',
    });

    res.json({
      authenticated: true,
      user: store.toPublicUser(user),
      access_token: tokens.accessToken,
    });
  });

  router.post('/api/auth/refresh', (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || crypto.randomUUID());
    const cookies = parseCookies(req.headers.cookie);
    const rawRefresh =
      (typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : '') ||
      cookies[REFRESH_COOKIE_NAME] ||
      '';

    if (!rawRefresh) {
      res.status(401).json({
        error: {
          kind: 'refresh_missing',
          message: 'Токен оновлення сесії відсутній.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const record = store.findRefreshTokenByHash(hashToken(rawRefresh));
    if (!record || record.revoked || record.expires_at < Date.now()) {
      clearAuthCookies(res);
      res.status(401).json({
        error: {
          kind: 'refresh_invalid',
          message: 'Сесія закінчилась. Будь ласка, увійдіть повторно.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    const user = store.findUserById(record.user_id);
    if (!user) {
      clearAuthCookies(res);
      res.status(401).json({
        error: {
          kind: 'user_not_found',
          message: 'Користувача не знайдено.',
          retryable: false,
          request_id: requestId,
        },
      });
      return;
    }

    // Rotate refresh token
    store.revokeRefreshToken(record.token_id);
    const tokens = issueSessionTokens(user, res);

    res.json({
      authenticated: true,
      user: store.toPublicUser(user),
      access_token: tokens.accessToken,
    });
  });

  router.post('/api/auth/logout', (req: Request, res: Response) => {
    const requestId = String(res.locals.requestId || '-');
    const cookies = parseCookies(req.headers.cookie);
    const rawRefresh = cookies[REFRESH_COOKIE_NAME];
    if (rawRefresh) {
      const record = store.findRefreshTokenByHash(hashToken(rawRefresh));
      if (record) {
        store.revokeRefreshToken(record.token_id);
      }
    }
    if (req.authUser) {
      emitTelemetry('INFO', `User signed out: ${req.authUser.email}`, requestId, {
        component: 'auth',
      });
    }
    clearAuthCookies(res);
    res.json({ authenticated: false, user: null });
  });

  return router;
}

function renderOAuthResultPage(ok: boolean, message: string, accessToken?: string): string {
  const safeMessage = message.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const payload = JSON.stringify({
    type: ok ? 'OAUTH_AUTH_SUCCESS' : 'OAUTH_AUTH_ERROR',
    message,
    accessToken: accessToken || null,
  });
  return `<!doctype html>
<html lang="uk">
  <head>
    <meta charset="utf-8" />
    <title>ChessMind — Авторизація Google</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #0B0E14; color: #E6E9EF; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
      .box { background: #121722; border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; padding: 24px 28px; max-width: 380px; text-align: center; }
      h1 { font-size: 16px; margin: 0 0 8px; color: #D4A359; }
      p { font-size: 13px; margin: 0; color: #cbd5e1; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>ChessMind</h1>
      <p>${safeMessage}</p>
    </div>
    <script>
      (function() {
        var msg = ${payload};
        if (window.opener) {
          window.opener.postMessage(msg, '*');
          setTimeout(function() { window.close(); }, 350);
        } else {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}
