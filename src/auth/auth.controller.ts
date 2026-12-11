import { productDiagnosticAllowed } from '../observability/product-diagnostic';
import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Req,
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
  Optional,
  UnauthorizedException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
  Logger,
  UnprocessableEntityException,
  InternalServerErrorException,
} from '@nestjs/common';
import { AuditOutcome, AuditSeverity } from '@prisma/client';
import { JwtAuthGuard } from './jwt-auth.guard';
import { DevSuperAdminGuard } from './dev-super-admin.guard';
import { AuthService } from './auth.service';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { SupabaseResetPasswordDto } from './dto/supabase-reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { PasswordLifecycleService } from './password-lifecycle.service';
import { authProviderMode } from './auth-provider-mode';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { LOCAL_PASSWORD_MIN_LENGTH } from './local-password';
import {
  PublicRateLimitGuard,
  RateLimit,
} from '../security/public-rate-limit.guard';
import { AuthRateLimitGuard } from './auth-rate-limit.guard';
import { CsrfExempt } from '../security/csrf-origin.guard';
import { BillingExempt } from '../billing/billing-exempt.decorator';
import { AuditService } from '../audit/audit.service';
import { SessionsService } from '../sessions/sessions.service';
import {
  AUTH_REFRESH_COOKIE_NAME,
  clearAuthCookies,
  SESSION_COOKIE_NAME,
  setAuthRefreshCookie,
  setSessionCookie,
} from '../sessions/session-cookie';

import type {
  AuthenticatedHttpRequest,
  CompatibleReply,
} from '../common/http-types';
import { GoogleOAuthService } from './google-oauth.service';
import { sessionRefreshTimeoutMs } from './session-refresh-timeout';
import { SupabaseAuthProvider } from './supabase-auth-provider';
import { AuthProviderError, PasswordRecoveryError } from './auth-provider';

class GoogleCallbackFailure extends Error {
  constructor(readonly code: 'oauth_state_invalid' | 'oauth_code_missing') {
    super('Google callback validation failed.');
    this.name = 'GoogleCallbackFailure';
  }
}

const PUBLIC_GOOGLE_AUTH_ERRORS = new Set(['auth_failed']);

@Controller('auth')
@BillingExempt()
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class AuthController {
  private readonly logger = new Logger(AuthController.name);
  constructor(
    private readonly authService: AuthService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly sessions?: SessionsService,
    @Optional() private readonly passwordLifecycle?: PasswordLifecycleService,
    @Optional() private readonly googleOAuth?: GoogleOAuthService,
    @Optional() private readonly supabaseAuth?: SupabaseAuthProvider,
  ) {}

  @Get('google/start')
  @UseGuards(AuthRateLimitGuard)
  @RateLimit({ max: 10, windowMs: 60_000 })
  @CsrfExempt()
  async googleStart(
    @Req() req: AuthenticatedHttpRequest,
    @Res() reply: CompatibleReply,
  ) {
    try {
      const url = await this.googleOAuth!.start('login');
      const destination = new URL(url);
      if (
        destination.protocol !== 'https:' ||
        destination.hostname !== 'accounts.google.com'
      )
        throw new Error('Invalid Google authorization destination.');
      return this.sendRedirect(reply, destination.toString());
    } catch {
      return this.sendRedirect(reply, '/?auth_error=auth_failed');
    }
  }

  @Get('capabilities')
  @CsrfExempt()
  capabilities() {
    return {
      googleOAuthEnabled: process.env.GOOGLE_OAUTH_ENABLED === 'true',
    };
  }

  @Get('access-context')
  @UseGuards(JwtAuthGuard, DevSuperAdminGuard)
  @CsrfExempt()
  accessContext() {
    return { isDevSuperAdmin: true };
  }

  @Get('google/link/start')
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @RateLimit({ max: 5, windowMs: 60_000 })
  async googleLinkStart(
    @Req() req: AuthenticatedHttpRequest,
    @Res() reply: CompatibleReply,
  ) {
    const sessionId = await this.sessions?.findActiveId(
      req.cookies?.[SESSION_COOKIE_NAME],
      req.user!.id,
    );
    if (!sessionId) throw new UnauthorizedException('Active session required.');
    const url = await this.googleOAuth!.start('link', req.user!.id, sessionId);
    return this.sendRedirect(reply, url);
  }

  @Get('google/callback')
  @UseGuards(AuthRateLimitGuard)
  @RateLimit({ max: 10, windowMs: 60_000 })
  @CsrfExempt()
  async googleCallback(
    @Req() req: AuthenticatedHttpRequest,
    @Res() reply: CompatibleReply,
  ) {
    const query = req.query as { code?: string; state?: string };
    try {
      this.logger.log(
        `auth.google.callback_received request=${req.requestId ?? 'unknown'}`,
      );
      if (!query.state) throw new GoogleCallbackFailure('oauth_state_invalid');
      if (!query.code) throw new GoogleCallbackFailure('oauth_code_missing');
      const result = await this.googleOAuth!.callback(
        query.code || '',
        query.state || '',
      );
      this.logger.log(
        `auth.google.identity_verified request=${req.requestId ?? 'unknown'} kind=${result.kind}`,
      );
      if (result.kind === 'session') {
        await this.createSession(req, reply, result.accessToken, result.user);
        this.setJwtCookie(reply, result.accessToken);
        this.logger.log(
          `auth.google.cookie_emitted request=${req.requestId ?? 'unknown'}`,
        );
      }
      const destination = this.safeInternalRedirect(result.redirectTo);
      this.logger.log(
        `auth.google.redirect_sent request=${req.requestId ?? 'unknown'} destination=${destination}`,
      );
      return this.sendRedirect(reply, destination);
    } catch (error) {
      const diagnosticCode = this.publicAuthCode(error);
      const publicCode = this.publicGoogleAuthCode(diagnosticCode);
      await this.recordGoogleCallbackFailure(req, diagnosticCode);
      this.logger.warn(
        `auth.google.callback_failed request=${req.requestId ?? 'unknown'} code=${diagnosticCode}`,
      );
      return this.sendRedirect(reply, `/?auth_error=${publicCode}`);
    }
  }

  @Post('register')
  @UseGuards(AuthRateLimitGuard)
  @RateLimit({ max: 8, windowMs: 60_000, includeEmail: true })
  @CsrfExempt()
  async register(
    @Body() body: RegisterDto,
    @Res({ passthrough: true }) reply: CompatibleReply,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Req() req?: AuthenticatedHttpRequest,
  ) {
    const { accessToken, refreshToken, payload } =
      await this.authService.register({
        ...body,
        idempotencyKey,
      });

    reply.header('Cache-Control', 'no-store');
    await this.createSession(
      req,
      reply,
      accessToken,
      payload.user,
      Boolean(refreshToken),
    );
    this.setJwtCookie(reply, accessToken);
    if (refreshToken) setAuthRefreshCookie(reply, refreshToken);
    void this.audit?.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.register.succeeded',
      action: 'register',
      outcome: AuditOutcome.SUCCESS,
      severity: AuditSeverity.MEDIUM,
      actorProfileId: payload.user?.id,
      tenantId: payload.selectedBranch?.tenantId,
      branchId: payload.selectedBranch?.id,
    });

    return payload;
  }

  @Post('login')
  @UseGuards(AuthRateLimitGuard)
  @RateLimit({ max: 5, windowMs: 60_000, includeEmail: true })
  @CsrfExempt()
  async login(
    @Body() body: LoginDto,
    @Res({ passthrough: true }) reply: CompatibleReply,
    @Req() req?: AuthenticatedHttpRequest,
  ) {
    try {
      const { accessToken, refreshToken, payload } =
        await this.authService.login(body);

      reply.header('Cache-Control', 'no-store');
      await this.createSession(
        req,
        reply,
        accessToken,
        payload.user,
        Boolean(refreshToken),
      );
      this.setJwtCookie(reply, accessToken);
      if (refreshToken) setAuthRefreshCookie(reply, refreshToken);
      void this.audit?.record({
        ...this.audit.fromRequest(req),
        eventType: 'auth.login.succeeded',
        action: 'login',
        outcome: AuditOutcome.SUCCESS,
        severity: AuditSeverity.LOW,
        actorProfileId: payload.user?.id,
        actorRole: payload.user?.role,
        tenantId: payload.selectedBranch?.tenantId,
        branchId: payload.selectedBranch?.id,
      });

      return payload;
    } catch (error) {
      void this.audit?.record({
        ...this.audit.fromRequest(req),
        eventType: 'auth.login.failed',
        action: 'login',
        outcome: AuditOutcome.DENIED,
        severity: AuditSeverity.MEDIUM,
        reasonCode: 'INVALID_CREDENTIALS_OR_PROVIDER_FAILURE',
        metadata: { emailHashOnly: true },
      });
      throw error;
    }
  }

  @Post('forgot-password')
  @UseGuards(AuthRateLimitGuard)
  @RateLimit({ max: 5, windowMs: 3_600_000, includeEmail: true })
  @CsrfExempt()
  async forgotPassword(
    @Body() body: ForgotPasswordDto,
    @Req() req: AuthenticatedHttpRequest,
  ) {
    const result =
      authProviderMode() === 'coexistence' &&
      process.env.LOCAL_PASSWORD_RECOVERY_ENABLED === 'true' &&
      this.passwordLifecycle
        ? await this.passwordLifecycle.request(body.email.trim().toLowerCase())
        : await this.authService.forgotPassword(body);
    void this.audit?.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.password_recovery.requested',
      action: 'forgot_password',
      outcome: AuditOutcome.SUCCESS,
      severity: AuditSeverity.MEDIUM,
    });
    return result;
  }

  @Post('reset-password')
  @UseGuards(AuthRateLimitGuard)
  @RateLimit({ max: 5, windowMs: 3_600_000, includeEmail: false })
  @CsrfExempt()
  async resetPassword(
    @Body() body: ResetPasswordDto,
    @Req() req: AuthenticatedHttpRequest,
    @Res({ passthrough: true }) reply: CompatibleReply,
  ) {
    const result = await this.passwordLifecycle!.reset(
      body.token,
      body.newPassword,
    );
    clearAuthCookies(reply);
    reply.header('Cache-Control', 'no-store');
    void this.audit?.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.password_reset_completed',
      action: 'reset_password',
      outcome: AuditOutcome.SUCCESS,
      severity: AuditSeverity.HIGH,
    });
    return result;
  }

  @Post('reset-password/supabase')
  @UseGuards(AuthRateLimitGuard)
  @RateLimit({ max: 5, windowMs: 3_600_000, includeEmail: false })
  @CsrfExempt()
  async resetSupabasePassword(
    @Body() body: SupabaseResetPasswordDto,
    @Req() req: AuthenticatedHttpRequest,
  ) {
    const mode = authProviderMode();
    if (!['supabase_only', 'coexistence'].includes(mode) || !this.supabaseAuth)
      throw new UnauthorizedException('Supabase recovery is unavailable.');
    if (
      body.newPassword.length < LOCAL_PASSWORD_MIN_LENGTH ||
      [...body.newPassword].some((character) => {
        const code = character.charCodeAt(0);
        return code <= 31 || code === 127;
      })
    ) {
      throw new UnprocessableEntityException({
        code: 'PASSWORD_POLICY_REJECTED',
        message:
          'A senha deve ter entre 6 e 128 caracteres e não conter caracteres de controle.',
      });
    }
    try {
      const identity = await this.supabaseAuth.completePasswordRecovery({
        accessToken: body.accessToken,
        refreshToken: body.refreshToken,
        newPassword: body.newPassword,
      });
      const profileId = await this.authService.resolveInternalProfileId(
        identity.id,
      );
      const revoked = await this.sessions?.revokeAllForProfile(
        profileId,
        'password_recovery',
        this.sessions.metadataFromRequest(req),
      );
      const recoverySessionRevoked = identity.recoverySessionRevoked !== false;
      if (!recoverySessionRevoked) this.logPartialRecovery(req, identity);
      if (this.audit)
        await this.audit.record({
          ...this.audit.fromRequest(req),
          eventType: 'auth.password_recovery.completed',
          action: 'supabase_password_recovery',
          outcome: AuditOutcome.SUCCESS,
          severity: AuditSeverity.HIGH,
          actorProfileId: profileId,
          metadata: {
            revokedCount: revoked ?? 0,
            provider: 'supabase',
            supabaseRecoverySessionRevoked: recoverySessionRevoked,
            recoveryDiagnosticCode: identity.recoveryDiagnosticCode,
          },
        });
      return recoverySessionRevoked
        ? { ok: true }
        : {
            ok: true,
            code: 'RECOVERY_PASSWORD_UPDATED_SESSION_REVOCATION_PENDING',
          };
    } catch (error) {
      this.logRecoveryFailure(req, error);
      const code = this.publicAuthCode(error);
      if (code === 'provider_unavailable')
        throw new ServiceUnavailableException({
          code: 'RECOVERY_PROVIDER_UNAVAILABLE',
          message: 'Serviço temporariamente indisponível.',
        });
      if (code === 'rate_limited')
        throw new HttpException(
          {
            code: 'RECOVERY_RATE_LIMITED',
            message: 'Muitas tentativas. Aguarde e tente novamente.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      if (code === 'invalid_credentials')
        throw new UnauthorizedException({
          code: 'RECOVERY_LINK_INVALID',
          message: 'Link de recuperação inválido ou expirado.',
        });
      if (code === 'password_policy')
        throw new UnprocessableEntityException({
          code: 'PASSWORD_POLICY_REJECTED',
          message: 'A senha não atende à política exigida.',
        });
      throw new InternalServerErrorException({
        code: 'RECOVERY_FAILED',
        message: 'Não foi possível redefinir a senha.',
      });
    }
  }

  private logPartialRecovery(
    req: AuthenticatedHttpRequest,
    result: {
      recoveryDiagnosticCode?: string;
      recoveryProviderStatus?: number;
      recoveryProviderCode?: string;
    },
  ) {
    this.logger.warn(
      `auth.recovery.failed request=${req.requestId ?? 'unknown'} code=${result.recoveryDiagnosticCode ?? 'RECOVERY_GLOBAL_SIGNOUT_FAILED'} status=${result.recoveryProviderStatus ?? 'none'} providerCode=${result.recoveryProviderCode ?? 'none'}`,
    );
  }

  private logRecoveryFailure(req: AuthenticatedHttpRequest, error: unknown) {
    if (!(error instanceof PasswordRecoveryError)) return;
    const status = error.providerStatus ?? 'none';
    const providerCode = error.providerCode ?? 'none';
    this.logger.warn(
      `auth.recovery.failed request=${req.requestId ?? 'unknown'} code=${error.diagnosticCode} status=${status} providerCode=${providerCode}`,
    );
  }

  private publicAuthCode(error: unknown) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    return [
      'invalid_credentials',
      'password_policy',
      'provider_unavailable',
      'rate_limited',
      'oauth_state_invalid',
      'oauth_code_missing',
      'provider_rejected',
      'identity_disabled',
      'link_conflict',
    ].includes(code)
      ? code
      : error instanceof UnauthorizedException
        ? /invalid|expired|already used/i.test(error.message)
          ? 'oauth_state_invalid'
          : /unavailable/i.test(error.message)
            ? 'identity_disabled'
            : 'provider_rejected'
        : error instanceof HttpException && error.getStatus() === 409
          ? 'link_conflict'
          : 'auth_failed';
  }

  private async recordGoogleCallbackFailure(
    req: AuthenticatedHttpRequest,
    reasonCode: string,
  ) {
    if (!this.audit) return;
    await this.audit.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.google.callback.failed',
      action: 'google_callback',
      outcome: AuditOutcome.DENIED,
      severity: AuditSeverity.HIGH,
      reasonCode,
      metadata: { stage: 'callback', publicCode: reasonCode },
    });
  }

  private publicGoogleAuthCode(diagnosticCode: string) {
    return PUBLIC_GOOGLE_AUTH_ERRORS.has(diagnosticCode)
      ? diagnosticCode
      : 'auth_failed';
  }

  private safeInternalRedirect(destination: string) {
    return /^\/(?!\/)[A-Za-z0-9._/?=&%-]*$/.test(destination)
      ? destination
      : '/produtos.html';
  }

  private sendRedirect(
    reply: CompatibleReply,
    destination: string,
    statusCode: 302 | 303 = 302,
  ) {
    return reply.code(statusCode).header('Location', destination).send();
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @RateLimit({ max: 5, windowMs: 3_600_000, includeEmail: false })
  async changePassword(
    @Body() body: ChangePasswordDto,
    @Req() req: AuthenticatedHttpRequest,
    @Res({ passthrough: true }) reply: CompatibleReply,
  ) {
    const result = await this.passwordLifecycle!.change(
      req.user!.id,
      body.currentPassword,
      body.newPassword,
    );
    clearAuthCookies(reply);
    reply.header('Cache-Control', 'no-store');
    void this.audit?.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.password_changed',
      action: 'change_password',
      outcome: AuditOutcome.SUCCESS,
      severity: AuditSeverity.HIGH,
      actorProfileId: req.user!.id,
    });
    return result;
  }

  @Post('session/refresh')
  // Refresh stays independent from the slow distributed rate-limit transaction.
  @UseGuards(PublicRateLimitGuard)
  @RateLimit({ max: 30, windowMs: 60_000 })
  @CsrfExempt()
  async refreshSession(
    @Req() req: AuthenticatedHttpRequest,
    @Res({ passthrough: true }) reply: CompatibleReply,
  ) {
    const sessions = this.sessions;
    if (!sessions)
      throw new UnauthorizedException('Session service unavailable.');

    const sessionToken = req.cookies?.[SESSION_COOKIE_NAME];
    let localClaims: {
      authMethod: 'password' | 'google';
      subject: string;
    } | null = null;

    try {
      localClaims = await this.authService.verifyLocalSessionClaims(
        req.cookies?.jwt,
      );
      const refreshed = await this.withSessionRefreshTimeout(async () => {
        if (localClaims) {
          const renewed = await sessions.renewActive(
            sessionToken,
            localClaims.subject,
            localClaims.subject,
          );
          if (!renewed) {
            this.recordSessionRefreshOutcome(
              req,
              AuditOutcome.DENIED,
              'SESSION_NOT_FOUND',
              localClaims.subject,
            );
            throw new UnauthorizedException('Active session required.');
          }

          const local = await this.authService.refreshLocalSessionForProfile(
            localClaims.subject,
            localClaims.authMethod,
            req.cookies?.jwt,
          );
          return {
            accessToken: local.accessToken,
            refreshToken: undefined,
            profileId: localClaims.subject,
            sessionToken: sessionToken!,
            sessionExpiresAt: sessions.sessionExpiresAt(),
          };
        }

        const refreshToken = req.cookies?.[AUTH_REFRESH_COOKIE_NAME];
        if (!refreshToken || !this.supabaseAuth) {
          this.recordSessionRefreshOutcome(
            req,
            AuditOutcome.DENIED,
            'SESSION_CLAIMS_INVALID',
          );
          throw new UnauthorizedException(
            'Session refresh credentials unavailable.',
          );
        }
        if (!sessionToken) {
          this.recordSessionRefreshOutcome(
            req,
            AuditOutcome.DENIED,
            'SESSION_NOT_FOUND',
          );
          throw new UnauthorizedException({
            code: 'SESSION_NOT_FOUND',
            message: 'Sessão revogável ausente. Faça login novamente.',
          });
        }

        const existingSession = await sessions.findByToken(sessionToken);
        if (!existingSession) {
          this.recordSessionRefreshOutcome(
            req,
            AuditOutcome.DENIED,
            'SESSION_NOT_FOUND',
          );
          throw new UnauthorizedException({
            code: 'SESSION_NOT_FOUND',
            message: 'Sessão desconhecida. Faça login novamente.',
          });
        }
        if (existingSession.revokedAt) {
          this.recordSessionRefreshOutcome(
            req,
            AuditOutcome.DENIED,
            'SESSION_REVOKED',
            existingSession.profileId,
          );
          throw new UnauthorizedException({
            code: 'SESSION_REVOKED',
            message: 'Sessão revogada. Faça login novamente.',
          });
        }

        const providerSession = await this.supabaseAuth.refresh(refreshToken);
        const profileId = await this.authService.resolveInternalProfileId(
          providerSession.identity.id,
        );
        if (
          existingSession.profileId !== profileId ||
          !existingSession.tenantId
        ) {
          this.recordSessionRefreshOutcome(
            req,
            AuditOutcome.DENIED,
            'SESSION_NOT_FOUND',
            profileId,
          );
          throw new UnauthorizedException({
            code: 'SESSION_NOT_FOUND',
            message:
              'Sessão não corresponde a uma empresa válida. Faça login novamente.',
          });
        }

        const sessionExpiresAt = sessions.sessionExpiresAt();
        const sessionStillActive = existingSession.expiresAt > new Date();
        const renewed = sessionStillActive
          ? await sessions.renewActive(
              sessionToken,
              profileId,
              providerSession.identity.id,
            )
          : false;
        const activeSession = renewed
          ? { token: sessionToken, expiresAt: sessionExpiresAt }
          : sessionStillActive
            ? null
            : await sessions.create({
                profileId,
                tenantId: existingSession.tenantId,
                jwtSubject: providerSession.identity.id,
                expiresAt: sessionExpiresAt,
                metadata: sessions.metadataFromRequest(req),
              });
        if (!activeSession) {
          this.recordSessionRefreshOutcome(
            req,
            AuditOutcome.DENIED,
            'SESSION_NOT_FOUND',
            profileId,
          );
          throw new UnauthorizedException('Active session required.');
        }

        return {
          accessToken: providerSession.accessToken,
          refreshToken: providerSession.refreshToken,
          profileId,
          sessionToken: activeSession.token,
          sessionExpiresAt: activeSession.expiresAt,
        };
      });

      setSessionCookie(
        reply,
        refreshed.sessionToken,
        refreshed.sessionExpiresAt,
      );
      this.setJwtCookie(reply, refreshed.accessToken);
      if (refreshed.refreshToken) {
        setAuthRefreshCookie(reply, refreshed.refreshToken);
      }
      reply.header('Cache-Control', 'no-store');
      this.recordSessionRefreshOutcome(
        req,
        AuditOutcome.SUCCESS,
        'SESSION_REFRESHED',
        refreshed.profileId,
      );
      return { ok: true };
    } catch (error) {
      this.recordSessionRefreshOutcome(
        req,
        AuditOutcome.DENIED,
        'SESSION_REFRESH_FAILED',
        localClaims?.subject,
      );
      this.logger.warn(
        'auth.session.refresh_failed request=' +
          (req.requestId ?? 'unknown') +
          ' diagnostic=' +
          this.sessionRefreshDiagnostic(error),
      );
      if (error instanceof UnauthorizedException) throw error;
      if (
        error instanceof AuthProviderError &&
        [
          'invalid_credentials',
          'identity_not_found',
          'email_not_verified',
        ].includes(error.code)
      ) {
        throw new UnauthorizedException({
          code: 'SESSION_REFRESH_REQUIRED',
          message: 'Sessão expirada. Faça login novamente.',
        });
      }
      throw new ServiceUnavailableException({
        code: 'SESSION_REFRESH_TEMPORARILY_UNAVAILABLE',
        message: 'Sessão temporariamente indisponível. Tente novamente.',
      });
    }
  }

  @Post('logout')
  async logout(
    @Res({ passthrough: true }) reply: CompatibleReply,
    @Req() req: AuthenticatedHttpRequest,
  ) {
    await this.sessions?.revokeCurrent(
      req.cookies?.[SESSION_COOKIE_NAME],
      'logout',
      this.sessions.metadataFromRequest(req),
    );
    clearAuthCookies(reply);
    reply.header('Cache-Control', 'no-store');
    void this.audit?.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.logout',
      action: 'logout',
      outcome: AuditOutcome.SUCCESS,
      severity: AuditSeverity.LOW,
    });
    return { ok: true };
  }

  @Post('logout-all')
  @UseGuards(JwtAuthGuard)
  async logoutAll(
    @Res({ passthrough: true }) reply: CompatibleReply,
    @Req() req: AuthenticatedHttpRequest,
  ) {
    const revoked = await this.sessions?.revokeAllForProfile(
      req.user!.id,
      'logout_all',
      this.sessions.metadataFromRequest(req),
    );
    clearAuthCookies(reply);
    reply.header('Cache-Control', 'no-store');
    void this.audit?.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.logout_all',
      action: 'logout_all',
      outcome: AuditOutcome.SUCCESS,
      severity: AuditSeverity.MEDIUM,
      actorProfileId: req.user!.id,
      metadata: { revokedCount: revoked ?? 0 },
    });
    return { ok: true, revoked: revoked ?? 0 };
  }

  @UseGuards(JwtAuthGuard)
  @Get('profile')
  profile(
    @Req() req: AuthenticatedHttpRequest,
    @Res({ passthrough: true }) reply?: CompatibleReply,
  ) {
    reply?.header('Cache-Control', 'no-store');
    reply?.header(
      'X-Product-Diagnostic',
      productDiagnosticAllowed(req.user) ? 'enabled' : 'disabled',
    );
    return this.authService.getProfile(req.user);
  }

  private setJwtCookie(reply: CompatibleReply, accessToken: string) {
    const isProd = process.env.NODE_ENV === 'production';
    const maxAge = this.getJwtMaxAgeMs(accessToken);

    reply.setCookie('jwt', accessToken, {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      path: '/',
      ...(maxAge ? { maxAge } : {}),
    });
  }

  private sessionRefreshDiagnostic(error: unknown) {
    if (error instanceof AuthProviderError) return 'provider=' + error.code;
    if (error instanceof HttpException) {
      const response = error.getResponse();
      if (response && typeof response === 'object' && 'code' in response) {
        const code = (response as { code?: unknown }).code;
        if (typeof code === 'string') return 'code=' + code.slice(0, 80);
      }
      return 'http_status=' + error.getStatus();
    }
    return error instanceof Error ? 'error=' + error.name : 'error=unknown';
  }
  private async withSessionRefreshTimeout<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(
              new ServiceUnavailableException({
                code: 'SESSION_REFRESH_TIMEOUT',
                message:
                  'Sessão temporariamente indisponível. Tente novamente.',
              }),
            );
          }, sessionRefreshTimeoutMs());
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private recordSessionRefreshOutcome(
    req: AuthenticatedHttpRequest,
    outcome: AuditOutcome,
    reasonCode: string,
    actorProfileId?: string,
  ) {
    void this.audit?.record({
      ...this.audit.fromRequest(req),
      eventType: 'auth.session.refresh',
      action: 'refresh_session',
      outcome,
      severity:
        outcome === AuditOutcome.SUCCESS
          ? AuditSeverity.LOW
          : AuditSeverity.MEDIUM,
      reasonCode,
      actorProfileId,
      metadata: { stage: 'session_refresh' },
    });
  }

  private async createSession(
    req: AuthenticatedHttpRequest | undefined,
    reply: CompatibleReply,
    accessToken: string,
    user: { id: string; tenantId?: string | null },
    providerSessionRenewable = false,
  ) {
    if (!this.sessions) return;
    const token = this.sessions.expiresAtFromJwt(accessToken);
    const isRenewableLocalJwt = Boolean(
      this.localAuthClaimsFromToken(accessToken),
    );
    const sessionExpiresAt =
      isRenewableLocalJwt || providerSessionRenewable
        ? (this.sessions.sessionExpiresAt?.() ?? token.expiresAt)
        : token.expiresAt;
    const session = await this.sessions.create({
      profileId: user.id,
      tenantId: user.tenantId,
      jwtSubject: token.subject,
      expiresAt: sessionExpiresAt,
      metadata: this.sessions.metadataFromRequest(req),
    });
    setSessionCookie(reply, session.token, session.expiresAt);
    reply.header('Cache-Control', 'no-store');
  }

  private localAuthClaimsFromToken(
    token?: string,
  ): { authMethod: 'password' | 'google'; subject: string } | null {
    if (!token) return null;
    try {
      const payload = token.split('.')[1];
      if (!payload) return null;
      const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(
        normalized.length + ((4 - (normalized.length % 4)) % 4),
        '=',
      );
      const claims = JSON.parse(
        Buffer.from(padded, 'base64').toString('utf8'),
      ) as {
        authMethod?: unknown;
        sub?: unknown;
      };
      if (
        (claims.authMethod !== 'password' && claims.authMethod !== 'google') ||
        typeof claims.sub !== 'string' ||
        !claims.sub
      )
        return null;
      return { authMethod: claims.authMethod, subject: claims.sub };
    } catch {
      return null;
    }
  }

  private getJwtMaxAgeMs(accessToken: string) {
    try {
      const [, payload] = accessToken.split('.');

      if (!payload) {
        return undefined;
      }

      const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(
        normalized.length + ((4 - (normalized.length % 4)) % 4),
        '=',
      );
      const decoded = JSON.parse(
        Buffer.from(padded, 'base64').toString('utf8'),
      ) as {
        exp?: number;
      };

      if (!decoded.exp) {
        return undefined;
      }

      const maxAge = decoded.exp * 1000 - Date.now();

      return maxAge > 0 ? maxAge : undefined;
    } catch {
      return undefined;
    }
  }
}
