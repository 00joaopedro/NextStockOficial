import {
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import {
  AuditContextKind,
  AuditOutcome,
  AuditSeverity,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { AuthService } from './auth.service';
import { LocalJwtService } from './local-jwt.service';
import { assertLocalJwtConfigured } from './local-jwt-config';
import { canonicalizeEmail } from '../common/canonical-email';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const TTL = 5 * 60_000;

type GoogleOAuthSessionUser = { id: string; tenantId?: string | null };
export type GoogleOAuthCallbackResult =
  | {
      kind: 'session';
      redirectTo: string;
      accessToken: string;
      user: GoogleOAuthSessionUser;
    }
  | { kind: 'linked'; redirectTo: string; profileId: string };

type LinkTransactionResult = { userProfileId: string };

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
function challenge(value: string) {
  return createHash('sha256').update(value).digest('base64url');
}
function config() {
  const enabled = process.env.GOOGLE_OAUTH_ENABLED === 'true';
  if (!enabled)
    throw new ServiceUnavailableException('Google login is disabled.');
  const id = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  const callback = process.env.GOOGLE_OAUTH_CALLBACK_URL?.trim();
  if (!id || !secret || !callback)
    throw new ServiceUnavailableException('Google login is not configured.');
  try {
    assertLocalJwtConfigured();
  } catch {
    throw new ServiceUnavailableException(
      'Google login requires local session signing configuration.',
    );
  }
  return { id, secret, callback };
}

@Injectable()
export class GoogleOAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly jwt: LocalJwtService,
    private readonly auditOutbox: AuditOutboxService,
  ) {}

  async start(
    purpose: 'login' | 'link',
    profileId?: string,
    sessionId?: string,
  ) {
    const c = config();
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    await this.prisma.oAuthIntent.create({
      data: {
        provider: 'google',
        stateHash: hash(state),
        nonceHash: hash(nonce),
        purpose,
        userProfileId: profileId,
        sessionId,
        redirectTo: '/perfil.html',
        expiresAt: new Date(Date.now() + TTL),
      },
    });
    const url = new URL(GOOGLE_AUTH);
    url.search = new URLSearchParams({
      client_id: c.id,
      redirect_uri: c.callback,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: challenge(state),
      code_challenge_method: 'S256',
      access_type: 'online',
      prompt: 'select_account',
    }).toString();
    return url.toString();
  }

  async callback(
    code: string,
    state: string,
  ): Promise<GoogleOAuthCallbackResult> {
    const c = config();
    if (!code || !state)
      throw new UnauthorizedException('Invalid Google OAuth callback.');
    const intent = await this.prisma.oAuthIntent.findFirst({
      where: {
        provider: 'google',
        stateHash: hash(state),
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (!intent)
      throw new UnauthorizedException(
        'Invalid or expired Google OAuth request.',
      );
    const consumed = await this.prisma.oAuthIntent.updateMany({
      where: { id: intent.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1)
      throw new UnauthorizedException('Google OAuth request already used.');
    const tokenResponse = await fetch(GOOGLE_TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: c.id,
        client_secret: c.secret,
        redirect_uri: c.callback,
        grant_type: 'authorization_code',
        code_verifier: state,
      }),
    });
    if (!tokenResponse.ok)
      throw new UnauthorizedException('Google authentication failed.');
    const tokens = (await tokenResponse.json()) as { id_token?: string };
    if (!tokens.id_token)
      throw new UnauthorizedException('Google authentication failed.');
    const infoResponse = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokens.id_token)}`,
    );
    if (!infoResponse.ok)
      throw new UnauthorizedException('Google authentication failed.');
    const claims = (await infoResponse.json()) as {
      sub?: string;
      email?: string;
      email_verified?: string | boolean;
      aud?: string;
      iss?: string;
      nonce?: string;
    };
    if (
      claims.aud !== c.id ||
      !['accounts.google.com', 'https://accounts.google.com'].includes(
        claims.iss || '',
      ) ||
      !claims.nonce ||
      !timingSafeEqual(
        Buffer.from(hash(claims.nonce)),
        Buffer.from(intent.nonceHash),
      ) ||
      !['true', true].includes(claims.email_verified ?? false) ||
      !claims.sub ||
      !claims.email
    )
      throw new UnauthorizedException('Google identity could not be verified.');
    const providerSubject = claims.sub;
    if (!providerSubject)
      throw new UnauthorizedException('Google identity could not be verified.');
    if (intent.purpose === 'link') {
      if (!intent.userProfileId)
        throw new ConflictException('Google identity cannot be linked.');
      let linkResult: LinkTransactionResult;
      try {
        linkResult = await this.prisma.$transaction(async (tx) => {
          const activeSession =
            intent.sessionId &&
            (await tx.userSession.findFirst({
              where: {
                id: intent.sessionId,
                profileId: intent.userProfileId!,
                revokedAt: null,
                expiresAt: { gt: new Date() },
              },
              select: { id: true, tenantId: true },
            }));
          if (!activeSession)
            throw new UnauthorizedException('Linking session expired.');
          const membership = activeSession.tenantId
            ? await tx.tenantMember.findFirst({
                where: {
                  userProfileId: intent.userProfileId!,
                  tenantId: activeSession.tenantId,
                  branch: { isActive: true },
                },
                select: { tenantId: true, branchId: true },
              })
            : null;
          if (!membership)
            throw new ConflictException('Google identity cannot be linked.');
          const authorizedTenantId = membership.tenantId;
          const authorizedBranchId = membership.branchId;
          const identity = await tx.authIdentity.findUnique({
            where: {
              provider_providerSubject: {
                provider: 'GOOGLE',
                providerSubject,
              },
            },
            select: {
              id: true,
              userProfileId: true,
              status: true,
              disabledAt: true,
            },
          });
          if (
            identity &&
            (identity.status !== 'active' || identity.disabledAt !== null)
          )
            throw new UnauthorizedException('Google identity is unavailable.');
          if (identity) {
            if (identity.userProfileId !== intent.userProfileId)
              throw new ConflictException('Google identity cannot be linked.');
            return { userProfileId: identity.userProfileId };
          }
          const created = await tx.authIdentity.create({
            data: {
              userProfileId: intent.userProfileId!,
              provider: 'GOOGLE',
              providerSubject,
              canonicalEmail: claims.email!.toLowerCase(),
              emailVerifiedAt: new Date(),
            },
            select: { id: true, userProfileId: true },
          });
          await this.auditOutbox.enqueue(tx, {
            tenantId: authorizedTenantId,
            branchId: authorizedBranchId,
            operationId: `google_identity_link:${created.id}`,
            eventType: 'auth.google_identity.linked',
            action: 'google_identity_link',
            outcome: AuditOutcome.SUCCESS,
            severity: AuditSeverity.MEDIUM,
            contextKind: AuditContextKind.NORMAL,
            actorProfileId: intent.userProfileId!,
            metadata: { provider: 'google' },
          });
          return { userProfileId: created.userProfileId };
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          const concurrent = await this.prisma.authIdentity.findUnique({
            where: {
              provider_providerSubject: {
                provider: 'GOOGLE',
                providerSubject,
              },
            },
            select: { userProfileId: true, status: true, disabledAt: true },
          });
          if (
            concurrent?.userProfileId === intent.userProfileId &&
            concurrent.status === 'active' &&
            !concurrent.disabledAt
          )
            return {
              kind: 'linked',
              redirectTo: '/perfil.html',
              profileId: intent.userProfileId,
            };
        }
        throw error;
      }
      return {
        kind: 'linked',
        redirectTo: '/perfil.html',
        profileId: linkResult.userProfileId,
      };
    }
    const canonicalEmail = canonicalizeEmail(claims.email);
    let identity = await this.prisma.authIdentity.findUnique({
      where: {
        provider_providerSubject: {
          provider: 'GOOGLE',
          providerSubject,
        },
      },
      select: { userProfileId: true, status: true, disabledAt: true },
    });
    if (
      identity &&
      (identity.status !== 'active' || identity.disabledAt !== null)
    )
      throw new UnauthorizedException('Google identity is unavailable.');
    if (!identity) {
      const claim = await this.prisma.authEmailClaim.findUnique({
        where: { canonicalEmail },
        select: { profileId: true, profile: { select: { id: true, email: true } } },
      });
      let profileId = claim?.profileId;
      if (claim && (!claim.profile || canonicalizeEmail(claim.profile.email) !== canonicalEmail))
        throw new ConflictException('Google email claim is stale or conflicting.');
      if (!profileId) {
        const candidates = await this.prisma.userProfile.findMany({
          where: { email: { equals: canonicalEmail, mode: 'insensitive' } },
          select: { id: true, email: true },
        });
        const matches = candidates.filter(
          (candidate) => canonicalizeEmail(candidate.email) === canonicalEmail,
        );
        if (matches.length > 1)
          throw new ConflictException('Google email claim is ambiguous.');
        profileId = matches[0]?.id;
      }
      if (!profileId)
        throw new ConflictException(
          'Google account requires an invitation or explicit linking.',
        );
      const eligible = await this.auth.assertGoogleLoginEligibility(profileId);
      try {
        await this.prisma.$transaction(async (tx) => {
          const current = await tx.userProfile.findUnique({
            where: { id: eligible.profileId },
            select: {
              id: true,
              employee: {
                select: {
                  status: true,
                  dismissalDate: true,
                  deletedAt: true,
                },
              },
              memberships: {
                where: { branch: { isActive: true } },
                select: {
                  tenantId: true,
                  branchId: true,
                  tenant: { select: { id: true } },
                  branch: { select: { id: true, isActive: true } },
                },
              },
            },
          });
          if (
            !current ||
            current.employee?.deletedAt ||
            current.employee?.status !== 'active' && current.employee
          )
            throw new ConflictException('Google profile is not eligible.');
          const membership = current.memberships.find(
            (item) =>
              item.tenant.id === eligible.tenantId &&
              item.branch?.id === eligible.branchId &&
              item.branch?.isActive === true,
          );
          if (!membership)
            throw new ConflictException('Google profile is not eligible.');
          const branch = membership.branch;
          if (!branch || !branch.isActive)
            throw new ConflictException('Google profile is not eligible.');
          const tenantId = membership.tenant.id;
          const branchId = branch.id;
          const created = await tx.authIdentity.create({
            data: {
              userProfileId: eligible.profileId,
              provider: 'GOOGLE',
              providerSubject,
              canonicalEmail,
              emailVerifiedAt: new Date(),
            },
            select: { id: true },
          });
          await this.auditOutbox.enqueue(tx, {
            tenantId,
            branchId,
            actorProfileId: eligible.profileId,
            operationId: `google_identity_link:${created.id}`,
            eventType: 'auth.google_identity.linked',
            action: 'google_identity_link',
            outcome: AuditOutcome.SUCCESS,
            severity: AuditSeverity.MEDIUM,
            contextKind: AuditContextKind.NORMAL,
            metadata: { provider: 'google', source: 'automatic_google_login' },
          });
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          identity = await this.prisma.authIdentity.findUnique({
            where: {
              provider_providerSubject: {
                provider: 'GOOGLE',
                providerSubject,
              },
            },
            select: { userProfileId: true, status: true, disabledAt: true },
          });
          if (identity?.userProfileId !== eligible.profileId)
            throw new ConflictException('Google identity is already linked.');
        }
        if (!identity) throw error;
        if (identity.userProfileId !== eligible.profileId)
          throw new ConflictException('Google identity is already linked.');
      }
      if (!identity) {
        identity = {
          userProfileId: eligible.profileId,
          status: 'active',
          disabledAt: null,
        };
      }
    }
    if (!identity) throw new ConflictException('Google identity unavailable.');
    if (
      identity.status !== 'active' ||
      identity.disabledAt !== null
    )
      throw new UnauthorizedException('Google identity is unavailable.');
    await this.prisma.authIdentity.update({
      where: {
        provider_providerSubject: {
          provider: 'GOOGLE',
          providerSubject,
        },
      },
      data: { lastUsedAt: new Date() },
      select: { id: true },
    });
    const session = await this.auth.issueSessionForProfile(
      identity.userProfileId,
    );
    return {
      kind: 'session',
      accessToken: session.accessToken,
      user: session.user,
      redirectTo: `/${session.redirectTo}`,
    };
  }
}
