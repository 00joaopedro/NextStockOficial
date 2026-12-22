import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  Optional,
  RequestTimeoutException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import {
  EmployeeStatus,
  Prisma,
  Role,
  SystemMode,
  SystemType,
  UserProvisioningState,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuthIdentityProvider,
  AuthProviderError,
  InjectAuthIdentityProvider,
} from './auth-provider';
import { canonicalizeEmail } from '../common/canonical-email';
import {
  generateUniqueTenantSlug,
  toTenantSummary,
} from '../tenancy/tenant.utils';
import { UsageService } from '../usage/usage.service';
import { canAccessDev, isSuperAdmin } from './super-admin.util';
import { isInternalMembership } from './internal-membership.util';
import { DevWorkspaceService } from '../tenancy/dev-workspace.service';
import { BillingEntitlementService } from '../billing/billing-entitlement.service';
import { SubscriptionsService } from '../billing/subscriptions.service';
import {
  ReferralRegistrationService,
  ValidReferral,
} from '../partners/referral-registration.service';
import { LocalJwtService } from './local-jwt.service';
import { LOCAL_PASSWORD_MAX_LENGTH, LOCAL_PASSWORD_MIN_LENGTH } from './local-password';
import { AuthMigrationService } from './auth-migration.service';
import { getPasswordRecoveryRedirectUrl } from './password-recovery-url';

type RegisterInput = {
  email?: string;
  name?: string;
  companyName?: string;
  password?: string;
  systemType?: string;
  referralCode?: string;
  idempotencyKey?: string;
};

type LoginInput = {
  email?: string;
  password?: string;
};

type ForgotPasswordInput = {
  email?: string;
};

const DEFAULT_BRANCH_NAME = 'Matriz';
const DEFAULT_BRANCH_SLUG = 'matriz';
const SUPABASE_AUTH_TIMEOUT_MS = 15000;

function normalizeAccessName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isConflictError(message: string): boolean {
  const normalizedMessage = message.toLowerCase();

  return (
    normalizedMessage.includes('already registered') ||
    normalizedMessage.includes('already exists') ||
    normalizedMessage.includes('duplicate') ||
    normalizedMessage.includes('unique')
  );
}

type SupabaseAuthError = {
  message?: string;
  name?: string;
  status?: number;
  code?: string;
};

type AuthProfileRecord = NonNullable<
  Awaited<ReturnType<AuthService['findProfileRecordOrNull']>>
>;

type AuthMembershipRecord = AuthProfileRecord['memberships'][number];

const SUPABASE_SUBJECT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new RequestTimeoutException(message));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectAuthIdentityProvider()
    private readonly authProvider: AuthIdentityProvider,
    private readonly prisma: PrismaService,
    private readonly devWorkspaces: DevWorkspaceService,
    @Optional() private readonly usageService?: UsageService,
    @Optional() private readonly referrals?: ReferralRegistrationService,
    @Optional() private readonly subscriptions?: SubscriptionsService,
    @Optional() private readonly billingEntitlement?: BillingEntitlementService,
    @Optional() private readonly localJwt?: LocalJwtService,
    @Optional() private readonly authMigration?: AuthMigrationService,
  ) {}

  async register(input: RegisterInput) {
    const email = this.normalizeEmail(input.email);
    const name = this.normalizeName(input.name);
    const companyName = this.normalizeCompanyName(input.companyName);
    const password = this.normalizePassword(input.password);
    if (
      this.authProvider.name === 'local' ||
      this.authProvider.name === 'coexistence'
    ) {
      this.localJwt?.assertSigningConfigured();
    }
    const requestedSystemType = this.normalizeSystemType(input.systemType);
    const tenantName = companyName;
    const idempotencyKey = this.registrationIdempotencyKey(
      email,
      input.idempotencyKey,
    );
    const payloadHash = this.registrationPayloadHash({
      email,
      name,
      companyName,
      requestedSystemType,
      referralCode: input.referralCode ?? null,
    });
    const intent = await this.claimRegistrationIntent({
      email,
      idempotencyKey,
      payloadHash,
      name,
      companyName,
      systemType: requestedSystemType,
      referralPartnerId: null,
    });
    if (intent.state === UserProvisioningState.COMPLETED) {
      return this.login({ email, password });
    }

    let referral: ValidReferral | null = intent.referralPartnerId
      ? {
          partnerId: intent.referralPartnerId,
          systemType: intent.systemType,
        }
      : null;
    if (!referral && input.referralCode) {
      referral =
        (await this.referrals?.resolveActive(
          input.referralCode,
          input.systemType,
        )) ?? null;
      if (!referral) {
        await this.markRegistrationIntentFinal(
          intent.id,
          'REFERRAL_UNAVAILABLE',
          intent.claimToken,
        );
        await this.referrals?.recordRejected(input.referralCode);
        throw new BadRequestException(
          'Link de indicacao invalido ou indisponivel.',
        );
      }
      const referralClaim = await this.prisma.registrationIntent.updateMany({
        where: {
          id: intent.id,
          claimToken: intent.claimToken,
          state: UserProvisioningState.CLAIMED,
        },
        data: {
          systemType: referral.systemType,
          referralPartnerId: referral.partnerId,
        },
      });
      if (referralClaim.count !== 1) {
        throw new ConflictException(
          'Registration ownership changed; retry the registration.',
        );
      }
    }
    const systemType = referral?.systemType ?? intent.systemType;

    const tenantSlug = await this.buildUniqueTenantSlug(tenantName).catch(
      (error) => this.handleKnownPrismaAuthError(error, 'register.slug_lookup'),
    );
    const accessNameNormalized = normalizeAccessName(name);

    const existingProfile = await this.prisma.userProfile
      .findFirst({
        where: { email },
        select: { id: true },
      })
      .catch((error) =>
        this.handleKnownPrismaAuthError(error, 'register.lookup'),
      );

    if (existingProfile) {
      throw new ConflictException('email is already registered');
    }

    let authUser;
    let authIdentityOwned = false;
    let authCreationStarted = false;
    try {
      const existingAuth = await this.authProvider.findByEmail(email);
      if (existingAuth) {
        if (
          existingAuth.metadata?.registration_intent_id !== intent.id
        ) {
          throw new AuthProviderError('email_already_exists');
        }
        authUser = existingAuth;
        authIdentityOwned = true;
      } else {
        authCreationStarted = true;
        authUser = await this.authProvider.createUser({
          email,
          password,
          metadata: {
            name,
            full_name: name,
            companyName,
            systemType,
            registration_intent_id: intent.id,
            role: Role.Admin,
            access_name_normalized: accessNameNormalized,
            allowed_system_types: [systemType],
            is_super_admin: false,
            isSuperAdmin: false,
          },
        });
        authIdentityOwned = true;
      }
      const authClaim = await this.prisma.registrationIntent.updateMany({
        where: {
          id: intent.id,
          claimToken: intent.claimToken,
          state: UserProvisioningState.CLAIMED,
        },
        data: {
          state: UserProvisioningState.AUTH_CREATED,
          authUserId: authUser.id,
          leaseExpiresAt: new Date(Date.now() + 60_000),
          lastErrorCode: null,
        },
      });
      if (authClaim.count !== 1) {
        throw new ConflictException(
          'Registration ownership changed; retry the registration.',
        );
      }
    } catch (error) {
      if (
        error instanceof AuthProviderError &&
        error.code === 'email_already_exists'
      ) {
        const existingAuth = await this.authProvider.findByEmail(email);
        if (
          existingAuth?.metadata?.registration_intent_id === intent.id
        ) {
          authUser = existingAuth;
          authIdentityOwned = true;
          const authClaim = await this.prisma.registrationIntent.updateMany({
            where: {
              id: intent.id,
              claimToken: intent.claimToken,
              state: UserProvisioningState.CLAIMED,
            },
            data: {
              state: UserProvisioningState.AUTH_CREATED,
              authUserId: existingAuth.id,
              leaseExpiresAt: new Date(Date.now() + 60_000),
              lastErrorCode: null,
            },
          });
          if (authClaim.count !== 1) {
            throw new ConflictException(
              'Registration ownership changed; retry the registration.',
            );
          }
        } else {
          await this.markRegistrationIntentFinal(
            intent.id,
            'AUTH_EMAIL_EXISTS',
            intent.claimToken,
          );
          throw new ConflictException('E-mail ja cadastrado.');
        }
      } else {
        await this.markRegistrationIntentRetryable(
          intent.id,
          !authCreationStarted ? 'AUTH_LOOKUP_FAILED_BEFORE_CREATE' : error instanceof AuthProviderError
            ? error.code
            : 'AUTH_CREATE_FAILED',
          intent.claimToken,
        );
        throw this.buildSupabaseAuthException(error as SupabaseAuthError);
      }
    }

    let result!: {
      tenant: {
        id: string;
        name: string;
        slug: string;
        systemType: SystemType;
        createdAt: Date;
      };
      branch: {
        id: string;
        name: string;
        slug: string;
      };
      profile: {
        id: string;
        email: string;
        name: string;
        createdAt: Date;
      };
    };

    try {
      result = await this.prisma.$transaction(async (tx) => {
        const ownershipFence = await tx.registrationIntent.updateMany({
          where: {
            id: intent.id,
            claimToken: intent.claimToken,
            state: UserProvisioningState.AUTH_CREATED,
          },
          data: {
            updatedAt: new Date(),
          },
        });
        if (ownershipFence.count !== 1) {
          throw new ConflictException(
            'Registration ownership changed; retry the registration.',
          );
        }

        const tenant = await tx.tenant.create({
          data: {
            name: tenantName,
            slug: tenantSlug,
            systemType,
            mode:
              systemType === SystemType.petshop
                ? SystemMode.petshop
                : SystemMode.padrao,
          },
          select: {
            id: true,
            name: true,
            slug: true,
            systemType: true,
            createdAt: true,
          },
        });

        const branch = await tx.branch.create({
          data: {
            tenantId: tenant.id,
            name: DEFAULT_BRANCH_NAME,
            slug: DEFAULT_BRANCH_SLUG,
            isDefault: true,
            isActive: true,
          },
          select: {
            id: true,
            name: true,
            slug: true,
          },
        });

        const profile = await tx.userProfile.upsert({
          where: { id: authUser.id },
          create: {
            id: authUser.id,
            ...(this.authProvider.name === 'supabase'
              ? { supabaseUserId: authUser.id }
              : {}),
            email: authUser.email ?? email,
            name,
            fullName: name,
            tenantId: tenant.id,
            role: Role.Admin,
            systemType,
            allowedSystemTypes: [systemType],
            isSuperAdmin: false,
            accessNameNormalized,
            primaryTenantId: tenant.id,
          },
          update: {
            ...(this.authProvider.name === 'supabase'
              ? { supabaseUserId: authUser.id }
              : {}),
            email: authUser.email ?? email,
            name,
            fullName: name,
            tenantId: tenant.id,
            role: Role.Admin,
            systemType,
            allowedSystemTypes: [systemType],
            isSuperAdmin: false,
            accessNameNormalized,
            primaryTenantId: tenant.id,
          },
          select: {
            id: true,
            email: true,
            name: true,
            createdAt: true,
          },
        });

        if (
          this.authProvider.name === 'local' ||
          this.authProvider.name === 'coexistence'
        ) {
          const passwordHash = authUser.metadata?.passwordHash;
          if (typeof passwordHash !== 'string') {
            throw new Error('LOCAL_CREDENTIAL_HASH_MISSING');
          }
          await tx.localCredential.create({
            data: {
              profileId: profile.id,
              passwordHash,
              algorithm: 'bcryptjs',
              parameters: {
                rounds: Number(process.env.LOCAL_BCRYPT_ROUNDS || 12),
              },
              credentialVersion: 1,
              status: 'active',
            },
          });
        }

        await tx.tenantMember.upsert({
          where: {
            tenantId_userProfileId: {
              tenantId: tenant.id,
              userProfileId: profile.id,
            },
          },
          update: {
            branchId: branch.id,
            role: Role.Admin,
          },
          create: {
            tenantId: tenant.id,
            userProfileId: profile.id,
            branchId: branch.id,
            role: Role.Admin,
          },
        });

        if (referral && this.referrals) {
          await this.referrals.createReferral(tx, referral, {
            profileId: profile.id,
            tenantId: tenant.id,
            branchId: branch.id,
          });
        }

        if (this.subscriptions) {
          await this.subscriptions.createTrial(tx, tenant.id);
        }

        const completion = await tx.registrationIntent.updateMany({
          where: {
            id: intent.id,
            claimToken: intent.claimToken,
            state: UserProvisioningState.AUTH_CREATED,
          },
          data: {
            state: UserProvisioningState.COMPLETED,
            authUserId: authUser.id,
            tenantId: tenant.id,
            branchId: branch.id,
            completedAt: new Date(),
            claimToken: null,
            leaseExpiresAt: null,
            lastErrorCode: null,
          },
        });
        if (completion.count !== 1) {
          throw new ConflictException(
            'Registration ownership changed; retry the registration.',
          );
        }

        return { tenant, branch, profile };
      });
    } catch (error) {
      const compensationClaimed = authIdentityOwned
        ? await this.claimRegistrationCompensation(
            intent.id,
            intent.claimToken,
            'REGISTER_TRANSACTION_FAILED',
          )
        : false;
      const rollbackCompleted =
        compensationClaimed && authIdentityOwned
          ? await this.rollbackAuthenticationUser(authUser.id)
          : true;
      if (compensationClaimed && rollbackCompleted) {
        await this.markRegistrationIntentRetryable(
          intent.id,
          'REGISTER_TRANSACTION_ROLLED_BACK',
          intent.claimToken,
        );
      } else if (compensationClaimed && !rollbackCompleted) {
        await this.markRegistrationIntentCompensationRequired(
          intent.id,
          'AUTH_ROLLBACK_FAILED',
          intent.claimToken,
        );
      }
      this.handleKnownPrismaAuthError(error, 'register.transaction');
      throw new InternalServerErrorException(
        'Nao foi possivel concluir o cadastro.',
      );
    }

    const authSession: {
      accessToken: string;
      refreshToken?: string;
    } =
      this.authProvider.name === 'local' ||
      this.authProvider.name === 'coexistence'
        ? {
            accessToken: await this.localJwt!.sign({
              sub: result.profile.id,
              jti: randomUUID(),
              authMethod: 'password',
              credentialVersion: 1,
            }),
          }
        : await this.signInAfterRegister(email, password);
    const accessToken = authSession.accessToken;
    const user = this.formatAuthUser({
      ...result.profile,
      role: Role.Admin,
      tenant: result.tenant,
      branch: result.branch,
    });
    const selectedBranch = this.formatSelectedBranch(
      result.branch,
      result.tenant.id,
      result.tenant.systemType,
    );
    await this.usageService?.record({
      userId: user.id,
      tenantId: selectedBranch.tenantId,
      branchId: selectedBranch.id,
      email: user.email,
      name: user.name,
      systemType: selectedBranch.systemType,
      branchName: selectedBranch.name,
      eventType: 'register',
      weight: 2,
      dbWriteCount: 1,
    });

    const initialAccess = await this.resolveInitialAccess(user);
    return {
      accessToken,
      refreshToken: authSession.refreshToken,
      payload: {
        message: 'Cadastro realizado com sucesso.',
        user,
        tenant: {
          id: result.tenant.id,
          name: result.tenant.name,
          systemType: result.tenant.systemType,
        },
        selectedBranch,
        ...initialAccess,
      },
    };
  }

  private registrationIdempotencyKey(email: string, provided?: string) {
    const normalized = provided?.trim();
    if (normalized) {
      if (normalized.length > 255) {
        throw new BadRequestException('idempotency key is too long');
      }
      return normalized;
    }

    return `email:${createHash('sha256').update(email).digest('hex')}`;
  }

  private registrationPayloadHash(input: Record<string, unknown>) {
    return createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');
  }

  private async claimRegistrationIntent(input: {
    email: string;
    idempotencyKey: string;
    payloadHash: string;
    name: string;
    companyName: string;
    systemType: SystemType;
    referralPartnerId: string | null;
  }) {
    const leaseExpiresAt = new Date(Date.now() + 60_000);

    try {
      return await this.prisma.registrationIntent.create({
        data: {
          canonicalEmail: input.email,
          idempotencyKey: input.idempotencyKey,
          payloadHash: input.payloadHash,
          state: UserProvisioningState.CLAIMED,
          claimToken: randomUUID(),
          leaseExpiresAt,
          requestedName: input.name,
          companyName: input.companyName,
          systemType: input.systemType,
          referralPartnerId: input.referralPartnerId,
        },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
        throw error;
      }
    }

    const existing = await this.prisma.registrationIntent.findFirst({
      where: {
        OR: [
          { idempotencyKey: input.idempotencyKey },
          { canonicalEmail: input.email },
        ],
      },
    });

    if (!existing) {
      throw new ServiceUnavailableException(
        { code: 'REGISTRATION_TEMPORARILY_UNAVAILABLE', message: 'Não foi possível iniciar o cadastro. Aguarde e tente novamente.' },
      );
    }
    if (existing.canonicalEmail !== input.email) {
      throw new ConflictException(
        { code: 'REGISTRATION_KEY_CONFLICT', message: 'Esta tentativa pertence a outro cadastro. Reabra o formulário para iniciar uma nova tentativa.' },
      );
    }
    if (existing.payloadHash !== input.payloadHash) {
      if (existing.state === UserProvisioningState.COMPLETED) {
        throw new ConflictException({ code: 'REGISTRATION_ALREADY_COMPLETED', message: 'O cadastro já foi concluído. Entre com seu e-mail e senha; se necessário, use a recuperação de senha.' });
      }
      // Never replace data while remote creation or compensation may be pending.
      // Only a failed, released attempt with no persisted account can be edited.
      const knownSafeFailure = ['AUTH_LOOKUP_FAILED_BEFORE_CREATE', 'REGISTER_TRANSACTION_ROLLED_BACK', 'password_policy', 'rate_limited'].includes(existing.lastErrorCode || '');
      if (!knownSafeFailure || existing.state !== UserProvisioningState.FAILED_RETRYABLE || existing.claimToken || existing.tenantId || existing.branchId || existing.completedAt || (existing.leaseExpiresAt && existing.leaseExpiresAt.getTime() > Date.now())) {
        throw new ConflictException({ code: 'REGISTRATION_DATA_CONFLICT', message: 'Há uma tentativa anterior com dados diferentes. Não foi possível substituí-la com segurança. Aguarde ou solicite suporte.' });
      }
      let persistedAccount: unknown;
      let identity: unknown;
      let previousIdentity: unknown;
      try {
        [persistedAccount, identity, previousIdentity] = await Promise.all([
          this.prisma.userProfile.findFirst({ where: { OR: [
            { email: input.email },
            ...(existing.authUserId ? [{ id: existing.authUserId }, { supabaseUserId: existing.authUserId }] : []),
          ] }, select: { id: true } }),
          this.authProvider.findByEmail(input.email),
          existing.authUserId ? this.authProvider.findById(existing.authUserId) : Promise.resolve(null),
        ]);
      } catch {
        throw new ServiceUnavailableException({ code: 'REGISTRATION_RECOVERY_UNAVAILABLE', message: 'Não foi possível verificar a tentativa anterior. Aguarde e tente novamente com os mesmos dados.' });
      }
      if (persistedAccount || identity || previousIdentity) {
        throw new ConflictException({ code: 'REGISTRATION_ACCOUNT_REQUIRES_RECONCILIATION', message: 'A tentativa anterior pode já ter criado sua conta. Tente entrar ou recuperar a senha; se não conseguir, solicite suporte.' });
      }
      const recovered = await this.prisma.registrationIntent.updateMany({
        where: { id: existing.id, canonicalEmail: input.email, payloadHash: existing.payloadHash, updatedAt: existing.updatedAt, authUserId: existing.authUserId, referralPartnerId: existing.referralPartnerId, lastErrorCode: existing.lastErrorCode, state: UserProvisioningState.FAILED_RETRYABLE, claimToken: null, tenantId: null, branchId: null, completedAt: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: new Date() } }] },
        data: { payloadHash: input.payloadHash, requestedName: input.name, companyName: input.companyName, systemType: input.systemType, referralPartnerId: null, authUserId: null, state: UserProvisioningState.CLAIMED, claimToken: randomUUID(), leaseExpiresAt, attempts: { increment: 1 }, lastErrorCode: null },
      });
      if (recovered.count !== 1) throw new ConflictException({ code: 'REGISTRATION_IN_PROGRESS', message: 'O cadastro foi atualizado por outra tentativa. Aguarde e tente novamente.' });
      return this.prisma.registrationIntent.findUniqueOrThrow({ where: { id: existing.id } });
    }
    if (existing.state === UserProvisioningState.COMPLETED) {
      return existing;
    }
    if (existing.state === UserProvisioningState.FAILED_FINAL) {
      throw new ConflictException({ code: 'REGISTRATION_REQUIRES_SUPPORT', message: 'Não foi possível retomar esse cadastro com segurança. Solicite suporte.' });
    }

    const leaseActive =
      existing.leaseExpiresAt && existing.leaseExpiresAt.getTime() > Date.now();
    if (leaseActive) {
      throw new ConflictException(
        { code: 'REGISTRATION_IN_PROGRESS', message: 'Seu cadastro já está em andamento. Aguarde antes de tentar novamente.' },
      );
    }

    const claim = await this.prisma.registrationIntent.updateMany({
      where: {
        id: existing.id,
        state: {
          in: [
            UserProvisioningState.CLAIMED,
            UserProvisioningState.AUTH_CREATED,
            UserProvisioningState.UNKNOWN,
            UserProvisioningState.COMPENSATION_REQUIRED,
            UserProvisioningState.FAILED_RETRYABLE,
          ],
        },
        OR: [
          { leaseExpiresAt: null },
          { leaseExpiresAt: { lte: new Date() } },
        ],
      },
      data: {
        state: UserProvisioningState.CLAIMED,
        claimToken: randomUUID(),
        leaseExpiresAt,
        attempts: { increment: 1 },
        lastErrorCode: null,
      },
    });

    if (claim.count !== 1) {
      throw new ConflictException(
        { code: 'REGISTRATION_IN_PROGRESS', message: 'Seu cadastro já está em andamento. Aguarde antes de tentar novamente.' },
      );
    }

    return this.prisma.registrationIntent.findUniqueOrThrow({
      where: { id: existing.id },
    });
  }

  private async claimRegistrationCompensation(
    id: string,
    claimToken: string | null,
    errorCode: string,
  ) {
    if (!claimToken) return false;
    const claim = await this.prisma.registrationIntent.updateMany({
      where: {
        id,
        claimToken,
        state: UserProvisioningState.AUTH_CREATED,
      },
      data: {
        state: UserProvisioningState.COMPENSATION_REQUIRED,
        lastErrorCode: errorCode,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    return claim.count === 1;
  }

  private async markRegistrationIntentRetryable(
    id: string,
    errorCode: string,
    claimToken?: string | null,
  ) {
    await this.prisma.registrationIntent.updateMany({
      where: {
        id,
        ...(claimToken ? { claimToken } : {}),
        state: {
          not: UserProvisioningState.COMPLETED,
        },
      },
      data: {
        state: UserProvisioningState.FAILED_RETRYABLE,
        lastErrorCode: errorCode.slice(0, 120),
        claimToken: null,
        leaseExpiresAt: null,
      },
    });
  }

  private async markRegistrationIntentCompensationRequired(
    id: string,
    errorCode: string,
    claimToken?: string | null,
  ) {
    await this.prisma.registrationIntent.updateMany({
      where: {
        id,
        ...(claimToken ? { claimToken } : {}),
        state: { not: UserProvisioningState.COMPLETED },
      },
      data: {
        state: UserProvisioningState.COMPENSATION_REQUIRED,
        lastErrorCode: errorCode.slice(0, 120),
        claimToken: null,
        leaseExpiresAt: null,
      },
    });
  }

  private async markRegistrationIntentFinal(
    id: string,
    errorCode: string,
    claimToken?: string | null,
  ) {
    await this.prisma.registrationIntent.updateMany({
      where: {
        id,
        ...(claimToken ? { claimToken } : {}),
        state: { not: UserProvisioningState.COMPLETED },
      },
      data: {
        state: UserProvisioningState.FAILED_FINAL,
        lastErrorCode: errorCode.slice(0, 120),
        claimToken: null,
        leaseExpiresAt: null,
      },
    });
  }

  async login(input: LoginInput) {
    const email = this.normalizeEmail(input.email);
    // Existing credentials must be forwarded byte-for-byte. New-password
    // composition rules belong to registration/change/reset boundaries.
    if (typeof input.password !== 'string' || input.password.length > 512) {
      throw new BadRequestException('password is required');
    }
    const password = input.password;

    const session = await withTimeout(
      this.authProvider.login({
        email,
        password,
      }),
      SUPABASE_AUTH_TIMEOUT_MS,
      'Supabase Auth did not respond in time.',
    ).catch((error) => {
      if (error instanceof RequestTimeoutException) {
        throw error;
      }
      if (
        error instanceof AuthProviderError &&
        ['invalid_credentials', 'email_not_verified'].includes(error.code)
      ) {
        throw new UnauthorizedException('Invalid email or password.');
      }

      throw new ServiceUnavailableException(
        'Supabase Auth is temporarily unavailable.',
      );
    });

    const accessToken = session.accessToken;

    const profile = await this.findOrCreateProfileForLogin({
      supabaseUserId: session.identity.id,
      email,
      metadata: session.identity.metadata,
      provider: session.provider,
    }).catch((error) =>
      this.handleKnownPrismaAuthError(error, 'login.profile'),
    );
    this.assertEmployeeCanAuthenticate(profile);
    const { user, selectedBranch } = await this.prepareLoginContext(
      profile,
    ).catch((error) => this.handleKnownPrismaAuthError(error, 'login.context'));
    if (session.provider === 'supabase' && this.authMigration) {
      try {
        await this.authMigration.migrateAfterLegacyAuthentication({
          sourceProvider: 'supabase',
          sourceSubject: session.identity.id,
          profileId: profile.id,
          email,
          password,
        });
      } catch (error) {
        this.logger.warn(
          `AUTH_MIGRATION_JIT_FAILED code=${error instanceof ConflictException ? 'CONFLICT' : 'TRANSIENT_FAILURE'}`,
        );
      }
    }
    const initialAccess = await this.resolveInitialAccess(user);
    await this.usageService?.record({
      userId: user.id,
      tenantId: selectedBranch?.tenantId ?? user.tenantId,
      branchId: selectedBranch?.id ?? user.branchId,
      email: user.email,
      name: user.name,
      systemType: selectedBranch?.systemType ?? user.systemType,
      branchName: selectedBranch?.name ?? user.branch?.name,
      eventType: 'login',
      weight: 1,
    });

    return {
      accessToken,
      refreshToken: session.refreshToken,
      payload: {
        message: 'Login realizado com sucesso.',
        user,
        selectedBranch,
        ...initialAccess,
      },
    };
  }

  private async resolveInitialAccess(user: AuthenticatedUser) {
    const access = this.billingEntitlement
      ? await this.billingEntitlement.forUser(user, new Date(), user.branchId ?? undefined)
      : { allowed: true, reason: 'BILLING_SERVICE_UNAVAILABLE' };
    // forUser already applies rollout, special plans and administrative revocation.
    const billingState = {
      allowed: access.allowed,
      reason: access.reason,
      enforcementEnabled:
        access.reason === 'OWNER_ACCESS_REVOKED' ||
        access.reason === 'OWNER_ACCESS_PENDING' ||
        process.env.BILLING_ENFORCEMENT_ENABLED?.toLowerCase() === 'true',
    };
    const redirectTo = canAccessDev(user)
      ? 'dev.html'
      : !billingState.allowed
        ? 'perfil.html'
        : user.role === Role.Admin || user.role === Role.Vendedor
          ? 'caixa.html'
          : 'produtos.html';
    return { billingState, redirectTo };
  }

  async getProfile(user: AuthenticatedUser | undefined) {
    if (!user) {
      throw new UnauthorizedException('Authenticated user not found.');
    }

    const profile = await this.findProfileRecord({
      supabaseUserId: user.id,
      profileId: user.id,
      email: user.email ?? undefined,
    });
    this.assertEmployeeCanAuthenticate(profile);
    const formattedUser = await this.withDevWorkspaceBranches(
      this.formatProfileWithMembership(profile),
    );
    const currentSelectedBranch =
      this.resolveSelectedBranchFromUser(formattedUser);

    if (canAccessDev(profile) && !currentSelectedBranch) {
      const context = await this.prepareSuperAdminLoginContext(profile);
      await this.usageService?.record({
        userId: context.user.id,
        tenantId: context.selectedBranch?.tenantId ?? context.user.tenantId,
        branchId: context.selectedBranch?.id ?? context.user.branchId,
        email: context.user.email,
        name: context.user.name,
        systemType:
          context.selectedBranch?.systemType ?? context.user.systemType,
        branchName: context.selectedBranch?.name ?? context.user.branch?.name,
        eventType: 'profile',
        weight: 1,
        dbReadCount: 1,
      });

      return {
        ok: true,
        user: context.user,
        selectedBranch: context.selectedBranch,
      };
    }

    const profileUser = formattedUser;
    const selectedBranch = this.resolveSelectedBranchFromUser(profileUser);
    const { billingState } = await this.resolveInitialAccess(profileUser);
    await this.usageService?.record({
      userId: profileUser.id,
      tenantId: selectedBranch?.tenantId ?? profileUser.tenantId,
      branchId: selectedBranch?.id ?? profileUser.branchId,
      email: profileUser.email,
      name: profileUser.name,
      systemType: selectedBranch?.systemType ?? profileUser.systemType,
      branchName: selectedBranch?.name ?? profileUser.branch?.name,
      eventType: 'profile',
      weight: 1,
      dbReadCount: 1,
    });

    return {
      ok: true,
      user: profileUser,
      selectedBranch,
      billingState,
    };
  }

  async issueSessionForProfile(profileId: string) {
    const session = await this.issueLocalSessionForProfile(profileId, 'google');
    return { ...session, ...(await this.resolveInitialAccess(session.user)) };
  }

  async issueLocalSessionForProfile(
    profileId: string,
    authMethod: 'password' | 'google',
  ) {
    if (!this.localJwt)
      throw new ServiceUnavailableException(
        'Local session provider is unavailable.',
      );

    if (authMethod === 'google') {
      const identity = await this.prisma.authIdentity.findFirst({
        where: {
          userProfileId: profileId,
          provider: 'GOOGLE',
          status: 'active',
          disabledAt: null,
        },
        select: { id: true },
      });
      if (!identity)
        throw new UnauthorizedException('Google identity is unavailable.');
      const eligible = await this.assertGoogleLoginEligibility(profileId);
      const accessToken = await this.localJwt.sign({
        sub: eligible.profileId,
        jti: randomUUID(),
        authMethod,
      });
      return {
        accessToken,
        user: eligible.user,
        selectedBranch: eligible.selectedBranch,
      };
    }

    const profile = await this.findProfileRecord({ profileId });
    this.assertEmployeeCanAuthenticate(profile);
    const credential = await this.prisma.localCredential.findUnique({
      where: { profileId },
      select: { credentialVersion: true, status: true },
    });
    if (!credential || credential.status !== 'active')
      throw new UnauthorizedException('Local credential is unavailable.');

    const context = await this.prepareLoginContext(profile);
    const accessToken = await this.localJwt.sign({
      sub: profileId,
      jti: randomUUID(),
      authMethod,
      credentialVersion: credential.credentialVersion,
    });
    return {
      accessToken,
      user: context.user,
      selectedBranch: context.selectedBranch,
    };
  }

  async verifyLocalSessionClaims(token?: string) {
    if (!token || !this.localJwt) return null;
    try {
      const claims = await this.localJwt.verify(token, {
        ignoreExpiration: true,
      });
      if (
        (claims.authMethod !== 'password' && claims.authMethod !== 'google') ||
        !claims.sub
      ) {
        return null;
      }
      return { authMethod: claims.authMethod, subject: claims.sub };
    } catch {
      return null;
    }
  }

  async refreshLocalSessionForProfile(
    profileId: string,
    authMethod: 'password' | 'google',
    currentToken?: string,
  ) {
    if (currentToken && this.localJwt) {
      try {
        const claims = await this.localJwt.verify(currentToken);
        const remainingSeconds =
          typeof claims.exp === 'number'
            ? claims.exp - Math.floor(Date.now() / 1000)
            : 0;
        if (
          claims.sub === profileId &&
          claims.authMethod === authMethod &&
          remainingSeconds > 60
        ) {
          return { accessToken: currentToken, reused: true };
        }
      } catch {
        // An expired or invalid token must go through the full eligibility path.
      }
    }

    const refreshed = await this.issueLocalSessionForProfile(
      profileId,
      authMethod,
    );
    return { ...refreshed, reused: false };
  }

  async assertGoogleLoginEligibility(profileId: string) {
    const profile = await this.findProfileRecord({ profileId });
    this.assertEmployeeCanAuthenticate(profile);
    if (!this.localJwt) {
      throw new ServiceUnavailableException(
        'Local session provider is unavailable.',
      );
    }
    this.localJwt.assertSigningConfigured();
    if (canAccessDev(profile)) {
      return {
        profileId: profile.id,
        user: this.formatProfileWithMembership(profile),
        selectedBranch: null,
        tenantId: profile.primaryTenantId ?? profile.tenantId,
        branchId: null,
      };
    }
    const membership = this.chooseMembership(profile);
    if (!membership) {
      if (profile.memberships.some(item => item.role === Role.Comprador && item.branch?.isActive)) {
        throw new ForbiddenException('Acesso interno restrito a funcionários autorizados.');
      }
      throw new ConflictException('Usuario sem empresa/filial vinculada.');
    }
    if (!membership.branchId || !membership.branch?.isActive) {
      throw new ConflictException(
        'Usuario sem filial ativa vinculada. Solicite acesso ao administrador.',
      );
    }
    return {
      profileId: profile.id,
      user: this.formatProfileWithMembership(
        profile,
        membership.branch.slug,
      ),
      selectedBranch: this.formatSelectedBranch(
        membership.branch,
        membership.tenant.id,
        membership.tenant.systemType,
      ),
      tenantId: membership.tenant.id,
      branchId: membership.branch.id,
    };
  }

  private async withDevWorkspaceBranches(
    user: ReturnType<AuthService['formatAuthUser']>,
  ) {
    if (!canAccessDev(user)) {
      return user;
    }

    const workspaces = await this.devWorkspaces.listDefaultWorkspaces(user.id);

    return {
      ...user,
      branches: workspaces.map((workspace: any) =>
        this.devWorkspaces.toBranchSummary({
          branch: {
            ...workspace.branch,
            tenant: workspace.tenant,
          },
          tenant: workspace.tenant,
          systemType: workspace.systemType,
        }),
      ),
      devWorkspaces: workspaces.map((workspace: any) => ({
        systemType: workspace.systemType,
        selectedBranch: {
          id: workspace.branch.id,
          name: workspace.branch.name,
          slug: workspace.branch.slug,
          tenantId: workspace.tenantId,
          systemType: workspace.systemType,
          isDevWorkspace: true,
        },
      })),
    };
  }

  async forgotPassword(input: ForgotPasswordInput) {
    const email = this.normalizeEmail(input.email);
    const redirectTo = getPasswordRecoveryRedirectUrl();

    await this.authProvider
      .requestPasswordRecovery(email, redirectTo)
      .catch(() =>
        this.logger.warn(
          'Password recovery provider request was not completed.',
        ),
      );

    return {
      ok: true,
      message: 'Password recovery email requested.',
    };
  }

  async resolveInternalProfileId(supabaseUserId: string) {
    if (!SUPABASE_SUBJECT_PATTERN.test(supabaseUserId)) {
      throw new UnauthorizedException('User profile not found.');
    }

    const [bySupabaseId, byProfileId] = await Promise.all([
      this.findProfileRecordOrNull({ supabaseUserId }),
      this.findProfileRecordOrNull({ profileId: supabaseUserId }),
    ]);

    if (bySupabaseId && byProfileId && bySupabaseId.id !== byProfileId.id) {
      this.logger.error('SECURITY_PROFILE_BINDING_AMBIGUOUS');
      throw new UnauthorizedException(
        'Perfil nao corresponde ao usuario autenticado.',
      );
    }

    const profile = bySupabaseId ?? byProfileId;
    if (!profile) {
      throw new UnauthorizedException('User profile not found.');
    }

    if (profile.supabaseUserId && profile.supabaseUserId !== supabaseUserId) {
      this.logger.error('SECURITY_PROFILE_BINDING_MISMATCH');
      throw new UnauthorizedException(
        'Perfil nao corresponde ao usuario autenticado.',
      );
    }

    if (!profile.supabaseUserId) {
      await this.linkProfileToSupabaseUser(profile.id, supabaseUserId);
    }

    return profile.id;
  }

  private async findProfileOrThrow(profileId: string, branchSlug?: string) {
    const profile = await this.findProfileRecord({
      supabaseUserId: profileId,
      profileId,
      branchSlug,
    });

    return this.formatProfileWithMembership(profile, branchSlug);
  }

  private async findOrCreateProfileForLogin(input: {
    supabaseUserId: string;
    email: string;
    metadata?: Record<string, any> | null;
    provider?: 'supabase' | 'local';
  }) {
    if (this.authProvider.name === 'local' || input.provider === 'local') {
      const localProfile = await this.findProfileRecordOrNull({
        profileId: input.supabaseUserId,
      });
      if (!localProfile) {
        throw new ConflictException(
          'Cadastro incompleto: usuario sem perfil vinculado. Solicite suporte.',
        );
      }
      return localProfile;
    }
    const profile = await this.findProfileForSupabaseIdentity(input);

    if (profile) {
      return profile;
    }

    this.logger.warn(
      `LOGIN_PROFILE_MISSING auth=${input.supabaseUserId.slice(0, 8)}`,
    );
    throw new ConflictException(
      'Cadastro incompleto: usuario sem perfil vinculado. Solicite suporte.',
    );
  }

  private async findProfileForSupabaseIdentity(input: {
    supabaseUserId: string;
    email: string;
  }) {
    const bySupabaseId = await this.findProfileRecordOrNull({
      supabaseUserId: input.supabaseUserId,
    });

    if (bySupabaseId) {
      return bySupabaseId;
    }

    const byProfileId = await this.findProfileRecordOrNull({
      profileId: input.supabaseUserId,
    });

    if (byProfileId) {
      if (
        byProfileId.supabaseUserId &&
        byProfileId.supabaseUserId !== input.supabaseUserId
      ) {
        this.logger.error(
          `SECURITY_PROFILE_BINDING_MISMATCH profile=${byProfileId.id.slice(0, 8)} auth=${input.supabaseUserId.slice(0, 8)}`,
        );
        throw new UnauthorizedException(
          'Perfil nao corresponde ao usuario autenticado.',
        );
      }

      if (!byProfileId.supabaseUserId) {
        await this.linkProfileToSupabaseUser(
          byProfileId.id,
          input.supabaseUserId,
        );
        return this.findProfileRecord({ profileId: byProfileId.id });
      }

      return byProfileId;
    }

    const byEmail = await this.findProfileRecordOrNull({ email: input.email });

    if (!byEmail) {
      return null;
    }

    if (
      byEmail.supabaseUserId &&
      byEmail.supabaseUserId !== input.supabaseUserId
    ) {
      this.logger.error(
        `SECURITY_PROFILE_BINDING_MISMATCH profile=${byEmail.id.slice(0, 8)} auth=${input.supabaseUserId.slice(0, 8)} emailMatch=true`,
      );
      throw new UnauthorizedException(
        'Perfil nao corresponde ao usuario autenticado.',
      );
    }

    await this.linkProfileToSupabaseUser(byEmail.id, input.supabaseUserId);
    return this.findProfileRecord({ profileId: byEmail.id });
  }

  private async linkProfileToSupabaseUser(
    profileId: string,
    supabaseUserId: string,
  ) {
    await this.prisma.userProfile.update({
      where: { id: profileId },
      data: { supabaseUserId },
      select: { id: true },
    });
    this.logger.warn(
      `SECURITY_PROFILE_BINDING_CREATED profile=${profileId.slice(0, 8)} auth=${supabaseUserId.slice(0, 8)}`,
    );
  }

  private async findProfileRecord(input: {
    supabaseUserId?: string;
    profileId?: string;
    email?: string;
    branchSlug?: string;
  }) {
    const profile = await this.findProfileRecordOrNull(input);

    if (!profile) {
      throw new UnauthorizedException('User profile not found.');
    }

    return profile;
  }

  private async findProfileRecordOrNull(input: {
    supabaseUserId?: string;
    profileId?: string;
    email?: string;
    branchSlug?: string;
  }) {
    return this.prisma.userProfile.findFirst({
      where: {
        OR: [
          input.supabaseUserId
            ? { supabaseUserId: input.supabaseUserId }
            : undefined,
          input.profileId ? { id: input.profileId } : undefined,
          input.email ? { email: input.email } : undefined,
        ].filter(Boolean) as any,
      },
      select: {
        id: true,
        supabaseUserId: true,
        email: true,
        name: true,
        fullName: true,
        accessNameNormalized: true,
        role: true,
        systemType: true,
        allowedSystemTypes: true,
        isSuperAdmin: true,
        tenantId: true,
        primaryTenantId: true,
        createdAt: true,
        employee: {
          select: {
            tenantId: true,
            branchId: true,
            employeeRole: true,
            status: true,
            dismissalDate: true,
            deletedAt: true,
          },
        },
        memberships: {
          where: input.branchSlug
            ? {
                branch: {
                  slug: input.branchSlug,
                },
              }
            : undefined,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            tenantId: true,
            branchId: true,
            role: true,
            createdAt: true,
            tenant: {
              select: {
                id: true,
                name: true,
                slug: true,
                systemType: true,
                mode: true,
              },
            },
            branch: {
              select: {
                id: true,
                name: true,
                slug: true,
                isActive: true,
              },
            },
          },
        },
      },
    });
  }

  private chooseMembership(
    profile: Pick<
      AuthProfileRecord,
      'memberships' | 'primaryTenantId' | 'tenantId' | 'systemType' | 'employee'
    >,
  ): AuthMembershipRecord | undefined {
    const memberships = profile.memberships.filter(
      (membership) => membership.branch?.isActive === true && isInternalMembership(membership, profile.employee),
    );

    return (
      memberships.find(
        (membership) =>
          Boolean(profile.primaryTenantId) &&
          membership.tenantId === profile.primaryTenantId,
      ) ??
      memberships.find(
        (membership) =>
          Boolean(profile.tenantId) && membership.tenantId === profile.tenantId,
      ) ??
      memberships.find(
        (membership) =>
          Boolean(profile.systemType) &&
          membership.tenant.systemType === profile.systemType,
      ) ??
      memberships[0]
    );
  }

  private assertEmployeeCanAuthenticate(profile: {
    id: string;
    employee?: {
      status: EmployeeStatus;
      dismissalDate: Date | null;
      deletedAt: Date | null;
    } | null;
  }) {
    const employee = profile.employee;

    if (!employee) {
      return;
    }

    const dismissalReached =
      employee.dismissalDate !== null &&
      employee.dismissalDate.getTime() <= Date.now();

    if (
      employee.deletedAt ||
      employee.status === EmployeeStatus.inactive ||
      employee.status === EmployeeStatus.dismissed ||
      dismissalReached
    ) {
      this.logger.warn(
        `EMPLOYEE_ACCESS_BLOCKED profile=${profile.id.slice(0, 8)} status=${employee.status}`,
      );
      throw new ForbiddenException('Funcionario inativo ou demitido.');
    }
  }

  private formatProfileWithMembership(
    profile: Awaited<ReturnType<AuthService['findProfileRecord']>>,
    branchSlug?: string,
  ) {
    const hasSuperAdminRole = isSuperAdmin(profile);
    const hasDevAccess = canAccessDev(profile);
    const membership = this.chooseMembership(profile);
    const branches = profile.memberships
      .filter((item) => item.branch?.isActive === true && isInternalMembership(item, profile.employee))
      .map((item) => ({
        id: item.branch!.id,
        name: item.branch!.name,
        slug: item.branch!.slug,
        tenantId: item.tenantId,
        tenant: toTenantSummary(item.tenant),
        role: item.role,
        systemType: item.tenant.systemType,
        mode: item.tenant.mode,
      }));

    if (!membership && !hasDevAccess) {
      throw new UnauthorizedException('User is not linked to this branch.');
    }

    if (branchSlug && !membership && !hasDevAccess) {
      throw new UnauthorizedException('User is not linked to this branch.');
    }

    return this.formatAuthUser({
      ...profile,
      role: hasSuperAdminRole ? Role.superAdmin : membership!.role,
      tenant: membership?.tenant ?? null,
      branch: membership?.branch ?? null,
      branches,
    });
  }

  private async prepareLoginContext(
    profile: Awaited<ReturnType<AuthService['findProfileRecord']>>,
  ) {
    if (canAccessDev(profile)) {
      return this.prepareSuperAdminLoginContext(profile);
    }

    const membership = this.chooseMembership(profile);

    if (!membership) {
      if (profile.memberships.some(item => item.role === Role.Comprador && item.branch?.isActive)) {
        throw new ForbiddenException('Acesso interno restrito a funcionários autorizados.');
      }
      this.logger.warn(
        `LOGIN_MEMBERSHIP_MISSING profile=${profile.id.slice(0, 8)} tenant=${profile.primaryTenantId ?? profile.tenantId ?? 'none'}`,
      );
      throw new ConflictException('Usuario sem empresa/filial vinculada.');
    }

    if (!membership.branchId || !membership.branch?.isActive) {
      this.logger.warn(
        `LOGIN_BRANCH_INVALID profile=${profile.id.slice(0, 8)} membership=${membership.id.slice(0, 8)} branch=${membership.branchId ?? 'none'}`,
      );
      throw new ConflictException(
        'Usuario sem filial ativa vinculada. Solicite acesso ao administrador.',
      );
    }

    const user = this.formatProfileWithMembership(
      profile,
      membership.branch.slug,
    );

    return {
      user,
      selectedBranch: this.formatSelectedBranch(
        membership.branch,
        membership.tenant.id,
        membership.tenant.systemType,
      ),
    };
  }

  private async prepareSuperAdminLoginContext(
    profile: Awaited<ReturnType<AuthService['findProfileRecord']>>,
  ) {
    await this.devWorkspaces.ensureDefaultWorkspaces(profile.id);
    const systemType = this.devWorkspaces.normalizeSystemType(
      profile.systemType,
    );
    const context = await this.devWorkspaces.ensureDefaultWorkspace(
      profile.id,
      systemType,
    );
    const refreshed = await this.findProfileRecord({
      profileId: profile.id,
      branchSlug: context.branch.slug,
    });
    const user = await this.withDevWorkspaceBranches(
      this.formatProfileWithMembership(refreshed, context.branch.slug),
    );

    return {
      user,
      selectedBranch: this.formatSelectedBranch(
        context.branch,
        context.tenant.id,
        context.tenant.systemType,
        true,
      ),
    };
  }

  private async ensureTenantBranchAndMembership(input: {
    profileId: string;
    tenantId: string;
    branchName: string;
    branchSlug: string;
    role: Role;
    setAsProfileTenant: boolean;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.update({
        where: { id: input.tenantId },
        data: input.setAsProfileTenant
          ? { mode: SystemMode.padrao, systemType: SystemType.padrao }
          : {},
        select: {
          id: true,
          name: true,
          slug: true,
          systemType: true,
          mode: true,
        },
      });
      const branch =
        (await tx.branch.findFirst({
          where: { tenantId: tenant.id, isActive: true },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        })) ??
        (await tx.branch.create({
          data: {
            tenantId: tenant.id,
            name: input.branchName,
            slug: input.branchSlug,
            isDefault: true,
            isActive: true,
          },
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        }));

      await tx.tenantMember.upsert({
        where: {
          tenantId_userProfileId: {
            tenantId: tenant.id,
            userProfileId: input.profileId,
          },
        },
        update: {
          branchId: branch.id,
          role: input.role,
        },
        create: {
          tenantId: tenant.id,
          userProfileId: input.profileId,
          branchId: branch.id,
          role: input.role,
        },
      });

      if (input.setAsProfileTenant) {
        await tx.userProfile.update({
          where: { id: input.profileId },
          data: {
            tenantId: tenant.id,
            primaryTenantId: tenant.id,
            systemType: SystemType.padrao,
          },
        });
      }

      return { tenant, branch };
    });
  }

  private formatSelectedBranch(
    branch: { id: string; name: string; slug?: string },
    tenantId: string,
    systemType: SystemType,
    isDevWorkspace = false,
  ) {
    return {
      id: branch.id,
      name: branch.name,
      tenantId,
      systemType,
      ...(isDevWorkspace ? { isDevWorkspace: true } : {}),
    };
  }

  private resolveSelectedBranchFromUser(
    user: ReturnType<AuthService['formatAuthUser']>,
  ) {
    const firstBranch =
      user.branches?.find((branch) => branch.systemType === user.systemType) ??
      user.branches?.[0];

    if (user.branch?.id && user.tenantId) {
      const realBranch = user.branches?.find(
        (branch) => branch.id === user.branch?.id,
      );

      return {
        id: user.branch.id,
        name: user.branch.name,
        tenantId: realBranch?.tenantId ?? user.tenantId,
        systemType:
          realBranch?.systemType ?? user.systemType ?? SystemType.padrao,
        ...(realBranch?.isDevWorkspace ? { isDevWorkspace: true } : {}),
      };
    }

    if (firstBranch?.id && firstBranch.tenantId) {
      return {
        id: firstBranch.id,
        name: firstBranch.name,
        tenantId: firstBranch.tenantId,
        systemType:
          firstBranch.systemType ?? user.systemType ?? SystemType.padrao,
        ...(firstBranch.isDevWorkspace ? { isDevWorkspace: true } : {}),
      };
    }

    return null;
  }

  private formatAuthUser(profile: {
    id: string;
    supabaseUserId?: string | null;
    email: string | null;
    name: string;
    fullName?: string | null;
    role: Role;
    systemType?: SystemType | null;
    allowedSystemTypes?: SystemType[];
    isSuperAdmin?: boolean;
    tenantId?: string | null;
    primaryTenantId?: string | null;
    tenant: {
      id: string;
      name: string;
      slug: string;
      systemType: SystemType;
      mode?: SystemMode;
    } | null;
    branch: {
      id: string;
      name: string;
      slug: string;
    } | null;
    branches?: Array<{
      id: string;
      name: string;
      slug: string;
      tenantId: string;
      tenant: TenantSummary | null;
      role: Role;
      systemType: SystemType;
      mode?: SystemMode;
      isDevWorkspace?: boolean;
    }>;
    createdAt?: Date;
  }) {
    const hasSuperAdminRole = isSuperAdmin(profile);
    const hasDevAccess = canAccessDev(profile);
    const tenantSystemType = profile.tenant?.systemType;
    const allowedSystemTypes = hasDevAccess
      ? [tenantSystemType ?? profile.systemType ?? SystemType.padrao].filter(
          Boolean,
        )
      : profile.allowedSystemTypes?.length
        ? profile.allowedSystemTypes
        : [profile.systemType ?? tenantSystemType ?? SystemType.padrao];
    const systemType =
      tenantSystemType ?? profile.systemType ?? allowedSystemTypes[0] ?? null;

    return {
      id: profile.id,
      supabaseUserId: profile.supabaseUserId ?? null,
      email: profile.email,
      name: profile.name,
      fullName: profile.fullName ?? profile.name,
      role: hasSuperAdminRole ? Role.superAdmin : profile.role,
      roles: [hasSuperAdminRole ? Role.superAdmin : profile.role],
      systemType,
      allowedSystemTypes,
      isSuperAdmin: hasSuperAdminRole,
      is_super_admin: hasSuperAdminRole,
      isDevSuperAdmin: hasDevAccess,
      tenantId: profile.tenant?.id ?? profile.tenantId ?? null,
      primaryTenantId: profile.primaryTenantId ?? null,
      tenant: toTenantSummary(profile.tenant),
      branchId: profile.branch?.id ?? null,
      branch: profile.branch,
      branches: profile.branches ?? [],
      mode: profile.tenant?.mode ?? null,
      createdAt: profile.createdAt,
    };
  }

  private async buildUniqueTenantSlug(rawValue: string) {
    return generateUniqueTenantSlug(rawValue, async (slug) => {
      const existingTenant = await this.prisma.tenant.findUnique({
        where: { slug },
        select: { id: true },
      });

      return Boolean(existingTenant);
    });
  }

  private async rollbackAuthenticationUser(userId: string) {
    try {
      await this.authProvider.deleteUser(userId);
      this.logger.warn('Registration authentication user rollback completed.');
      return true;
    } catch (error) {
      const candidate = error as SupabaseAuthError;
      this.logger.error(
        `Registration authentication rollback failed code=${this.sanitizeLogToken(candidate?.code ?? candidate?.name ?? 'request_failed')}`,
      );
      return false;
    }
  }

  private sanitizeLogToken(value: unknown) {
    return (
      String(value)
        .replace(/[^A-Za-z0-9_.-]/g, '')
        .slice(0, 40) || 'unknown'
    );
  }

  private buildSupabaseAuthException(error: SupabaseAuthError) {
    this.logger.warn(
      `Supabase Auth operation rejected code=${String(error.code ?? 'unknown')
        .replace(/[\r\n]/g, '')
        .slice(0, 40)}`,
    );
    return new BadRequestException('Nao foi possivel concluir o cadastro.');
  }

  private handleKnownPrismaAuthError(error: unknown, phase: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      this.logger.warn(
        `AUTH_PRISMA_KNOWN phase=${phase} code=${error.code} meta=${this.sanitizePrismaMeta(error.meta)}`,
      );

      if (error.code === 'P2002') {
        throw new ConflictException('E-mail ou identificador ja cadastrado.');
      }

      if (error.code === 'P2003' || error.code === 'P2025') {
        throw new ConflictException(
          'Cadastro inconsistente: empresa, filial ou perfil vinculado nao encontrado.',
        );
      }

      if (
        error.code === 'P2021' ||
        error.code === 'P2022' ||
        error.code === 'P2010'
      ) {
        throw new ServiceUnavailableException(
          'Banco de dados indisponivel ou desatualizado. Execute as migrations pendentes.',
          { cause: error },
        );
      }

      throw new ServiceUnavailableException(
        'Falha conhecida de banco de dados durante autenticacao.',
        { cause: error },
      );
    }

    throw error;
  }

  private sanitizePrismaMeta(meta: unknown) {
    if (!meta || typeof meta !== 'object') {
      return '{}';
    }

    const allowedKeys = new Set([
      'modelName',
      'target',
      'field_name',
      'column',
      'table',
    ]);
    const sanitized = Object.fromEntries(
      Object.entries(meta as Record<string, unknown>)
        .filter(([key]) => allowedKeys.has(key))
        .map(([key, value]) => [
          key,
          String(value)
            .replace(/[\r\n\t]/g, ' ')
            .slice(0, 120),
        ]),
    );

    return JSON.stringify(sanitized);
  }

  private async signInAfterRegister(email: string, password: string) {
    const session = await withTimeout(
      this.authProvider.login({ email, password }),
      SUPABASE_AUTH_TIMEOUT_MS,
      'Supabase Auth did not respond in time.',
    ).catch((error) => {
      if (error instanceof RequestTimeoutException) {
        throw error;
      }

      throw new ServiceUnavailableException(
        'Supabase Auth is temporarily unavailable.',
      );
    });

    return session;
  }

  private normalizeEmail(email?: string) {
    return canonicalizeEmail(email);
  }

  private normalizeName(name?: string) {
    const normalizedName = name?.trim().replace(/\s+/g, ' ');

    if (!normalizedName) {
      throw new BadRequestException('name is required');
    }

    return normalizedName;
  }

  private normalizeCompanyName(companyName?: string) {
    const normalizedCompanyName = companyName?.trim().replace(/\s+/g, ' ');

    if (!normalizedCompanyName) {
      throw new BadRequestException('companyName is required');
    }

    return normalizedCompanyName;
  }

  private normalizePassword(password?: string) {
    if (!password) {
      throw new BadRequestException('password is required');
    }

    if (
      password.length < LOCAL_PASSWORD_MIN_LENGTH ||
      password.length > LOCAL_PASSWORD_MAX_LENGTH
    ) {
      throw new BadRequestException('password must be between 6 and 128 characters');
    }

    if (!/^[A-Za-z0-9]+$/.test(password)) {
      throw new BadRequestException(
        'password must contain only letters and numbers',
      );
    }

    return password;
  }

  private normalizeSystemType(systemType?: string): SystemType {
    if (systemType === SystemType.padrao || systemType === SystemType.petshop) {
      return systemType;
    }

    throw new BadRequestException('systemType must be padrao or petshop');
  }
}
