import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import * as cookie from 'cookie';
import { prisma } from '../db/client.js';
import { SessionManager, SESSION_TTL_SECONDS } from '../auth/session.js';
import { UnauthorizedError, ValidationError } from '../errors.js';
import { z } from 'zod';
import { EmailPasswordProvider } from '../auth/providers/email-password.js';
import { GitHubProvider } from '../auth/providers/github.js';
import { GoogleProvider } from '../auth/providers/google.js';
import { provisionNewUser } from '../auth/provision.js';
import { EmailService } from '../services/email-service.js';
import { sealedCookie, readSealedCookie, clearedCookie } from '../lib/sealed-cookie.js';
import { runInBackground } from '../lib/background.js';
import { clearAuthAttempts, limitAuthAttempts, networkOf, type AuthLimit } from '../lib/auth-throttle.js';

const sessionManager = new SessionManager(prisma);
const dashboardUrl = process.env['DASHBOARD_URL'] ?? 'http://localhost:3000';

/**
 * Validate and sanitize redirect_uri to prevent open redirect attacks.
 * Only allows relative paths (starting with /) — rejects absolute URLs.
 */
function sanitizeRedirectUri(uri: string | undefined): string {
  const fallback = '/dashboard';
  if (typeof uri !== 'string') return fallback;
  // Strip tab, newline, carriage return — WHATWG URL spec strips these during parsing,
  // so /\t/evil.com would be parsed as //evil.com by browsers
  const cleaned = uri.replace(/[\t\n\r]/g, '');
  // Must start with / and must NOT start with // (protocol-relative URL)
  // Also reject backslashes which some browsers normalize to forward slashes
  if (cleaned.startsWith('/') && !cleaned.startsWith('//') && !cleaned.includes('\\')) return cleaned;
  return fallback;
}

// State between the login redirect and the provider's callback. It lives in an
// encrypted cookie, which also ties the callback to the browser that began it.
const OAUTH_COOKIE = 'oauth_state';
const ONBOARDING_COOKIE = 'onboarding_key';
const PENDING_TTL_SECONDS = 300;

function callbackUrl(configured: string, request: FastifyRequest): URL {
  const callback = new URL(configured);
  callback.search = new URL(request.url, callback).search;
  return callback;
}

interface PendingAuth {
  provider: 'oidc' | 'github' | 'google';
  state: string;
  codeVerifier: string;
  redirectUri: string;
}

function rememberAuth(reply: FastifyReply, pending: PendingAuth) {
  reply.header('set-cookie', sealedCookie(OAUTH_COOKIE, { ...pending }, PENDING_TTL_SECONDS));
}

function takePendingAuth(request: FastifyRequest, reply: FastifyReply, state: string, provider: PendingAuth['provider']): PendingAuth | null {
  const pending = readSealedCookie<PendingAuth>(OAUTH_COOKIE, request.headers.cookie);
  reply.header('set-cookie', clearedCookie(OAUTH_COOKIE));
  return pending?.state === state && pending.provider === provider ? pending : null;
}

function rememberOnboardingKey(reply: FastifyReply, sessionId: string, key: string) {
  reply.header('set-cookie', sealedCookie(ONBOARDING_COOKIE, { sessionId, key }, PENDING_TTL_SECONDS));
}

function setSessionCookies(reply: FastifyReply, sessionId: string, csrfToken: string) {
  const isProduction = process.env['NODE_ENV'] === 'production';
  const cookieDomain = process.env['COOKIE_DOMAIN'] ?? (isProduction ? '.sidclaw.com' : undefined);

  const sessionCookie = cookie.serialize('session', sessionId, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
    domain: cookieDomain,
  });

  const csrfCookie = cookie.serialize('csrf_token', csrfToken, {
    httpOnly: false, // JS must read this
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
    domain: cookieDomain,
  });

  reply.header('set-cookie', [sessionCookie, csrfCookie]);
}

function clearSessionCookies(reply: FastifyReply) {
  const isProduction = process.env['NODE_ENV'] === 'production';
  const cookieDomain = process.env['COOKIE_DOMAIN'] ?? (isProduction ? '.sidclaw.com' : undefined);

  const sessionCookie = cookie.serialize('session', '', {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
    domain: cookieDomain,
  });

  const csrfCookie = cookie.serialize('csrf_token', '', {
    httpOnly: false,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
    domain: cookieDomain,
  });

  reply.header('set-cookie', [sessionCookie, csrfCookie]);
}

export async function authRoutes(app: FastifyInstance) {
  // ── GET /auth/login ──────────────────────────────────────────────────────
  app.get('/auth/login', async (request: FastifyRequest<{
    Querystring: { provider?: string; redirect_uri?: string };
  }>, reply: FastifyReply) => {
    const redirectUri = sanitizeRedirectUri((request.query as { redirect_uri?: string }).redirect_uri);

    // Development/test fallback: if OIDC is not configured and we're not in production
    if (!process.env['OIDC_ISSUER'] && process.env['NODE_ENV'] !== 'production') {
      return reply.redirect(`/api/v1/auth/dev-login?redirect_uri=${encodeURIComponent(redirectUri)}`);
    }

    if (!process.env['OIDC_ISSUER']) {
      throw new UnauthorizedError('OIDC provider not configured');
    }

    // Dynamic import to avoid loading openid-client when not configured
    const { getOIDCConfig, generateAuthParams } = await import('../auth/oidc.js');
    const config = await getOIDCConfig();
    const { state, codeVerifier, codeChallenge } = await generateAuthParams();

    // Store state for callback validation (5 minutes TTL)
    rememberAuth(reply, { provider: 'oidc', state, codeVerifier, redirectUri });

    const oidcRedirectUri = process.env['OIDC_REDIRECT_URI']!;

    const { buildAuthorizationUrl } = await import('openid-client');
    const authorizationUrl = buildAuthorizationUrl(config, {
      redirect_uri: oidcRedirectUri,
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    return reply.redirect(authorizationUrl.href);
  });

  // ── GET /auth/callback ─────────────────────────────────────────────────
  app.get('/auth/callback', async (request: FastifyRequest<{
    Querystring: { code?: string; state?: string; error?: string };
  }>, reply: FastifyReply) => {
    const query = request.query as { code?: string; state?: string; error?: string };

    if (query.error) {
      request.log.warn('OIDC callback error');
      return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);
    }

    if (!query.state || !query.code) {
      return reply.redirect(`${dashboardUrl}/login?error=invalid_callback`);
    }

    const pending = takePendingAuth(request, reply, query.state, 'oidc');
    if (!pending) {
      return reply.redirect(`${dashboardUrl}/login?error=invalid_state`);
    }

    try {
      const { getOIDCConfig } = await import('../auth/oidc.js');
      const oidcClient = await import('openid-client');
      const config = await getOIDCConfig();
      const url = callbackUrl(process.env['OIDC_REDIRECT_URI']!, request);
      const tokens = await oidcClient.authorizationCodeGrant(config, url, {
        pkceCodeVerifier: pending.codeVerifier,
        expectedState: query.state,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims || claims.email_verified !== true || typeof claims.email !== 'string' ||
          !claims.email.trim() || typeof claims.sub !== 'string' || !claims.sub.trim() ||
          !claims.iss || claims.iss !== config.serverMetadata().issuer) {
        return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);
      }

      // Only pre-provisioned memberships can use SSO. Subjects are issuer-local.
      const user = await prisma.user.findUnique({
        where: {
          email: claims.email.trim().toLowerCase(),
          auth_provider: 'oidc',
          auth_provider_id: JSON.stringify([claims.iss, claims.sub]),
        },
        select: { id: true, tenant_id: true },
      });
      if (!user) return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);

      await prisma.user.update({
        where: { id: user.id, tenant_id: user.tenant_id },
        data: { last_login_at: new Date() },
      });
      const sessionId = await sessionManager.create(user.id, user.tenant_id);
      setSessionCookies(reply, sessionId, randomUUID());
      return reply.redirect(`${dashboardUrl}${pending.redirectUri}`);
    } catch {
      request.log.warn('OIDC sign-in failed');
      return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);
    }
  });

  // ── POST /auth/signup ────────────────────────────────────────────────────
  const SignupSchema = z.object({
    email: z.string().trim().toLowerCase(),
    password: z.string(),
    name: z.string().trim().min(1).max(200),
  }).strict();

  app.post('/auth/signup', async (request, reply) => {
    const body = SignupSchema.parse(request.body);
    const emailPassword = new EmailPasswordProvider();

    await limitAuthAttempts([
      { name: 'signup-ip', subject: networkOf(request.ip), limit: 10, windowSeconds: 3600 },
    ]);

    if (!emailPassword.validateEmail(body.email)) {
      throw new ValidationError('Invalid email format');
    }

    const passwordCheck = emailPassword.validatePassword(body.password);
    if (!passwordCheck.valid) {
      throw new ValidationError(passwordCheck.message!);
    }

    const passwordHash = await emailPassword.hashPassword(body.password);

    const result = await provisionNewUser(prisma, {
      email: body.email,
      name: body.name,
      authProvider: 'email',
      authProviderId: null,
      passwordHash,
    });

    const sessionId = await sessionManager.create(result.user.id, result.tenant.id);
    const csrfToken = randomUUID();
    setSessionCookies(reply, sessionId, csrfToken);

    return reply.status(201).send({
      data: {
        user: result.user,
        tenant: result.tenant,
        api_key: result.apiKey,
      },
    });
  });

  // ── POST /auth/login/email ──────────────────────────────────────────────
  const EmailLoginSchema = z.object({
    email: z.string().trim().toLowerCase(),
    password: z.string(),
  }).strict();

  app.post('/auth/login/email', async (request, reply) => {
    const body = EmailLoginSchema.parse(request.body);
    const emailPassword = new EmailPasswordProvider();

    // The account-wide limit is generous, so that a stranger cannot easily
    // lock the owner out, and still far too low for guessing a password.
    const network = networkOf(request.ip);
    const account: AuthLimit[] = [
      { name: 'login-account-ip', subject: `${body.email}\0${network}`, limit: 10, windowSeconds: 900 },
      { name: 'login-account', subject: body.email, limit: 100, windowSeconds: 3600 },
    ];
    await limitAuthAttempts([
      { name: 'login-ip', subject: network, limit: 30, windowSeconds: 900 },
      ...account,
    ]);

    const user = await prisma.user.findUnique({
      where: { email: body.email },
      include: { tenant: true },
    });

    if (!user || !user.password_hash || user.auth_provider !== 'email') {
      throw new UnauthorizedError('Invalid email or password');
    }

    const valid = await emailPassword.verifyPassword(body.password, user.password_hash);
    if (!valid) {
      throw new UnauthorizedError('Invalid email or password');
    }
    await clearAuthAttempts(account);

    await prisma.user.update({
      where: { id: user.id },
      data: { last_login_at: new Date() },
    });

    const sessionId = await sessionManager.create(user.id, user.tenant_id);
    const csrfToken = randomUUID();
    setSessionCookies(reply, sessionId, csrfToken);

    return reply.send({
      data: {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          tenant_id: user.tenant_id,
        },
        tenant: {
          id: user.tenant.id,
          name: user.tenant.name,
          slug: user.tenant.slug,
          plan: user.tenant.plan,
        },
      },
    });
  });

  // ── GET /auth/login/github ──────────────────────────────────────────────
  app.get('/auth/login/github', async (request: FastifyRequest<{
    Querystring: { redirect_uri?: string };
  }>, reply: FastifyReply) => {
    const githubClientId = process.env['GITHUB_CLIENT_ID'];
    const githubClientSecret = process.env['GITHUB_CLIENT_SECRET'];
    const githubRedirectUri = process.env['GITHUB_REDIRECT_URI'] ?? 'http://localhost:4000/api/v1/auth/callback/github';

    if (!githubClientId || !githubClientSecret) {
      throw new ValidationError('GitHub OAuth is not configured');
    }

    const redirectUri = sanitizeRedirectUri((request.query as { redirect_uri?: string }).redirect_uri);
    const state = randomUUID();
    const github = new GitHubProvider(githubClientId, githubClientSecret, githubRedirectUri);

    rememberAuth(reply, { provider: 'github', state, codeVerifier: redirectUri, redirectUri });

    return reply.redirect(github.getAuthorizationUrl(state));
  });

  // ── GET /auth/callback/github ───────────────────────────────────────────
  app.get('/auth/callback/github', async (request: FastifyRequest<{
    Querystring: { code?: string; state?: string; error?: string };
  }>, reply: FastifyReply) => {
    const query = request.query as { code?: string; state?: string; error?: string };

    if (query.error) {
      request.log.warn('GitHub callback error');
      return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);
    }

    if (!query.state || !query.code) {
      return reply.redirect(`${dashboardUrl}/login?error=invalid_callback`);
    }

    const pending = takePendingAuth(request, reply, query.state, 'github');
    if (!pending) {
      return reply.redirect(`${dashboardUrl}/login?error=invalid_state`);
    }

    const githubClientId = process.env['GITHUB_CLIENT_ID']!;
    const githubClientSecret = process.env['GITHUB_CLIENT_SECRET']!;
    const githubRedirectUri = process.env['GITHUB_REDIRECT_URI'] ?? 'http://localhost:4000/api/v1/auth/callback/github';

    const github = new GitHubProvider(githubClientId, githubClientSecret, githubRedirectUri);

    try {
      const accessToken = await github.exchangeCode(query.code);
      const githubUser = await github.getUser(accessToken);

      const existingUser = await prisma.user.findUnique({
        where: { email: githubUser.email },
        include: { tenant: true },
      });

      if (existingUser) {
        if (existingUser.auth_provider !== 'github' || existingUser.auth_provider_id !== githubUser.id) {
          return reply.redirect(`${dashboardUrl}/login?error=provider_mismatch`);
        }

        await prisma.user.update({
          where: { id: existingUser.id },
          data: { last_login_at: new Date() },
        });

        const sessionId = await sessionManager.create(existingUser.id, existingUser.tenant_id);
        const csrfToken = randomUUID();
        setSessionCookies(reply, sessionId, csrfToken);
        return reply.redirect(`${dashboardUrl}${pending.redirectUri}`);
      }

      const result = await provisionNewUser(prisma, {
        email: githubUser.email,
        name: githubUser.name,
        authProvider: 'github',
        authProviderId: githubUser.id,
        passwordHash: null,
      });

      const sessionId = await sessionManager.create(result.user.id, result.tenant.id);
      const csrfToken = randomUUID();
      setSessionCookies(reply, sessionId, csrfToken);

      rememberOnboardingKey(reply, sessionId, result.apiKey);

      return reply.redirect(`${dashboardUrl}/dashboard?onboarding=true`);
    } catch {
      request.log.error('GitHub OAuth error');
      return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);
    }
  });

  // ── GET /auth/login/google ──────────────────────────────────────────────
  app.get('/auth/login/google', async (request: FastifyRequest<{
    Querystring: { redirect_uri?: string };
  }>, reply: FastifyReply) => {
    const googleClientId = process.env['GOOGLE_CLIENT_ID'];
    const googleClientSecret = process.env['GOOGLE_CLIENT_SECRET'];
    const googleRedirectUri = process.env['GOOGLE_REDIRECT_URI'] ?? 'http://localhost:4000/api/v1/auth/callback/google';

    if (!googleClientId || !googleClientSecret) {
      throw new ValidationError('Google OAuth is not configured');
    }

    const redirectUri = sanitizeRedirectUri((request.query as { redirect_uri?: string }).redirect_uri);
    const google = new GoogleProvider(googleClientId, googleClientSecret, googleRedirectUri);

    const { randomPKCECodeVerifier } = await import('openid-client');
    const state = randomUUID();
    const codeVerifier = randomPKCECodeVerifier();

    rememberAuth(reply, { provider: 'google', state, codeVerifier, redirectUri });

    const authUrl = await google.getAuthorizationUrl(state, codeVerifier);
    return reply.redirect(authUrl);
  });

  // ── GET /auth/callback/google ───────────────────────────────────────────
  app.get('/auth/callback/google', async (request: FastifyRequest<{
    Querystring: { code?: string; state?: string; error?: string };
  }>, reply: FastifyReply) => {
    const query = request.query as { code?: string; state?: string; error?: string };

    if (query.error) {
      request.log.warn('Google callback error');
      return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);
    }

    if (!query.state || !query.code) {
      return reply.redirect(`${dashboardUrl}/login?error=invalid_callback`);
    }

    const pending = takePendingAuth(request, reply, query.state, 'google');
    if (!pending) {
      return reply.redirect(`${dashboardUrl}/login?error=invalid_state`);
    }

    const googleClientId = process.env['GOOGLE_CLIENT_ID']!;
    const googleClientSecret = process.env['GOOGLE_CLIENT_SECRET']!;
    const googleRedirectUri = process.env['GOOGLE_REDIRECT_URI'] ?? 'http://localhost:4000/api/v1/auth/callback/google';

    const google = new GoogleProvider(googleClientId, googleClientSecret, googleRedirectUri);

    try {
      const requestUrl = callbackUrl(googleRedirectUri, request);
      const googleUser = await google.exchangeCode(
        query.code,
        query.state,
        pending.codeVerifier,
        requestUrl
      );

      const existingUser = await prisma.user.findUnique({
        where: { email: googleUser.email },
        include: { tenant: true },
      });

      if (existingUser) {
        if (existingUser.auth_provider !== 'google' || existingUser.auth_provider_id !== googleUser.sub) {
          return reply.redirect(`${dashboardUrl}/login?error=provider_mismatch`);
        }

        await prisma.user.update({
          where: { id: existingUser.id },
          data: { last_login_at: new Date() },
        });

        const sessionId = await sessionManager.create(existingUser.id, existingUser.tenant_id);
        const csrfToken = randomUUID();
        setSessionCookies(reply, sessionId, csrfToken);
        return reply.redirect(`${dashboardUrl}${pending.redirectUri}`);
      }

      const result = await provisionNewUser(prisma, {
        email: googleUser.email,
        name: googleUser.name,
        authProvider: 'google',
        authProviderId: googleUser.sub,
        passwordHash: null,
      });

      const sessionId = await sessionManager.create(result.user.id, result.tenant.id);
      const csrfToken = randomUUID();
      setSessionCookies(reply, sessionId, csrfToken);

      rememberOnboardingKey(reply, sessionId, result.apiKey);

      return reply.redirect(`${dashboardUrl}/dashboard?onboarding=true`);
    } catch {
      request.log.error('Google OAuth error');
      return reply.redirect(`${dashboardUrl}/login?error=auth_failed`);
    }
  });

  // ── GET /auth/onboarding-key ────────────────────────────────────────────
  app.get('/auth/onboarding-key', async (request, reply) => {
    const cookies = cookie.parse(request.headers.cookie ?? '');
    const sessionId = cookies['session'];
    if (!sessionId || !(await sessionManager.validate(sessionId))) {
      throw new UnauthorizedError('No session');
    }

    const entry = readSealedCookie<{ sessionId: string; key: string }>(ONBOARDING_COOKIE, request.headers.cookie);
    if (entry) reply.header('set-cookie', clearedCookie(ONBOARDING_COOKIE));
    return reply.send({ data: { api_key: entry?.sessionId === sessionId ? entry.key : null } });
  });

  // ── Development/test login fallback ─────────────────────────────────────
  if (process.env['NODE_ENV'] !== 'production') {
    app.get('/auth/dev-login', async (request: FastifyRequest<{
      Querystring: { redirect_uri?: string };
    }>, reply: FastifyReply) => {
      const redirectUri = sanitizeRedirectUri((request.query as { redirect_uri?: string }).redirect_uri);

      request.log.warn('⚠ Using development auth bypass — OIDC not configured');

      // Use the seed admin user
      const user = await prisma.user.findFirst({
        where: { role: 'admin' },
        include: { tenant: true },
      });

      if (!user) {
        throw new UnauthorizedError('No admin user found — run prisma db seed first');
      }

      // Update last login
      await prisma.user.update({
        where: { id: user.id },
        data: { last_login_at: new Date() },
      });

      const sessionId = await sessionManager.create(user.id, user.tenant_id);
      const csrfToken = randomUUID();

      setSessionCookies(reply, sessionId, csrfToken);
      return reply.redirect(`${dashboardUrl}${redirectUri}`);
    });
  }

  // ── POST /auth/logout ──────────────────────────────────────────────────
  app.post('/auth/logout', async (request: FastifyRequest, reply: FastifyReply) => {
    const cookies = cookie.parse(request.headers.cookie ?? '');
    const sessionId = cookies['session'];

    if (sessionId) {
      await sessionManager.destroy(sessionId);
    }

    clearSessionCookies(reply);
    return reply.status(200).send({ message: 'Logged out' });
  });

  // ── GET /auth/me ────────────────────────────────────────────────────────
  app.get('/auth/me', async (request: FastifyRequest, reply: FastifyReply) => {
    const cookies = cookie.parse(request.headers.cookie ?? '');
    const sessionId = cookies['session'];

    if (!sessionId) {
      throw new UnauthorizedError('No session');
    }

    const session = await sessionManager.validate(sessionId);
    if (!session) {
      throw new UnauthorizedError('Session expired');
    }

    const user = await prisma.user.findUnique({
      where: { id: session.userId, tenant_id: session.tenantId },
      include: { tenant: { select: { name: true } } },
    });

    if (!user) {
      throw new UnauthorizedError('User not found');
    }

    return reply.send({
      data: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        tenant_id: user.tenant_id,
        tenant_name: user.tenant.name,
      },
    });
  });

  // ── POST /auth/password-reset/request ────────────────────────────────────
  //
  // Always answers 200 with the same body so responses cannot be used to
  // enumerate accounts. The auth prefix is excluded from the global rate
  // limiter, so this endpoint throttles itself per-IP.
  const PasswordResetRequestSchema = z.object({
    email: z.string().trim().toLowerCase(),
  }).strict();

  const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

  app.post('/auth/password-reset/request', async (request, reply) => {
    await limitAuthAttempts([
      { name: 'reset-ip', subject: networkOf(request.ip), limit: 5, windowSeconds: 900 },
    ]);

    const body = PasswordResetRequestSchema.parse(request.body);
    const genericResponse = {
      data: { message: 'If an account exists for that address, a reset link has been sent.' },
    };

    const user = await prisma.user.findUnique({ where: { email: body.email } });
    // Only email-provider accounts with a password can be reset this way.
    if (!user || !user.password_hash || user.auth_provider !== 'email') {
      return reply.send(genericResponse);
    }

    // One outstanding token per user — a new request invalidates older links.
    await prisma.passwordResetToken.deleteMany({ where: { user_id: user.id, used_at: null } });

    const rawToken = randomBytes(32).toString('hex');
    await prisma.passwordResetToken.create({
      data: {
        user_id: user.id,
        tenant_id: user.tenant_id,
        token_hash: createHash('sha256').update(rawToken).digest('hex'),
        expires_at: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });

    const resetUrl = `${dashboardUrl}/reset-password?token=${rawToken}`;
    // Fire-and-forget: email failures must not change the response shape.
    runInBackground(new EmailService()
      .send({
        to: [user.email],
        subject: 'Reset your SidClaw password',
        text: `Someone requested a password reset for this SidClaw account. If it was you, open this link within 1 hour:\n\n${resetUrl}\n\nIf it was not you, ignore this email — the link expires and nothing changes.`,
        html: `<p>Someone requested a password reset for this SidClaw account.</p><p>If it was you, <a href="${resetUrl}">reset your password</a> within 1 hour.</p><p>If it was not you, ignore this email — the link expires and nothing changes.</p>`,
      })
      .catch(() => {
        request.log.error('Password reset email failed');
      }));

    return reply.send(genericResponse);
  });

  // ── POST /auth/password-reset/confirm ────────────────────────────────────
  const PasswordResetConfirmSchema = z.object({
    token: z.string().min(32).max(128),
    password: z.string(),
  }).strict();

  app.post('/auth/password-reset/confirm', async (request, reply) => {
    const body = PasswordResetConfirmSchema.parse(request.body);
    await limitAuthAttempts([
      { name: 'reset-confirm-ip', subject: networkOf(request.ip), limit: 20, windowSeconds: 900 },
    ]);
    const emailPassword = new EmailPasswordProvider();

    const passwordCheck = emailPassword.validatePassword(body.password);
    if (!passwordCheck.valid) {
      throw new ValidationError(passwordCheck.message!);
    }

    const tokenHash = createHash('sha256').update(body.token).digest('hex');
    const resetToken = await prisma.passwordResetToken.findUnique({
      where: { token_hash: tokenHash },
    });

    if (!resetToken || resetToken.used_at !== null || resetToken.expires_at <= new Date()) {
      throw new UnauthorizedError('Reset link is invalid or has expired');
    }

    const passwordHash = await emailPassword.hashPassword(body.password);
    await prisma.$transaction([
      prisma.passwordResetToken.update({
        where: { id: resetToken.id },
        data: { used_at: new Date() },
      }),
      prisma.user.update({
        where: { id: resetToken.user_id },
        data: { password_hash: passwordHash },
      }),
    ]);

    // A reset proves control of the mailbox, not of existing sessions —
    // revoke them all so a session thief is logged out by the reset.
    await sessionManager.destroyAllForUser(resetToken.user_id);

    return reply.send({ data: { message: 'Password updated. You can now log in.' } });
  });
}
