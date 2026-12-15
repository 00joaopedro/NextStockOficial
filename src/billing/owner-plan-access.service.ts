import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BillingEventType, OwnerPlanAccess, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BillingEventsService } from './billing-events.service';
import { SubscriptionsService } from './subscriptions.service';

type Action = 'grant' | 'revoke';

@Injectable()
export class OwnerPlanAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: BillingEventsService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  private async resolve(email: string, db: Prisma.TransactionClient) {
    const matches = await db.userProfile.findMany({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
      select: {
        id: true,
        name: true,
        email: true,
        memberships: { select: { tenantId: true } },
      },
      take: 2,
    });
    if (!matches.length) throw new NotFoundException('E-mail não cadastrado.');
    const profile = matches[0];
    const tenantIds = [
      ...new Set(profile.memberships.map((member) => member.tenantId)),
    ];
    if (matches.length !== 1 || tenantIds.length !== 1) {
      throw new ConflictException(
        'O cadastro precisa identificar uma única empresa.',
      );
    }
    const tenant = await db.tenant.findUniqueOrThrow({
      where: { id: tenantIds[0] },
      select: {
        id: true,
        name: true,
        systemType: true,
        mode: true,
        ownerPlanAccess: true,
        ownerPlanAccessVersion: true,
        subscriptions: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            version: true,
            status: true,
            plan: { select: { name: true } },
          },
        },
      },
    });
    return { profile, tenant, subscription: tenant.subscriptions[0] };
  }

  async lookup(email: string) {
    const { profile, tenant, subscription } = await this.resolve(
      email,
      this.prisma,
    );
    return {
      profileId: profile.id,
      email: profile.email,
      name: profile.name,
      tenantId: tenant.id,
      company: tenant.name,
      systemType: tenant.systemType,
      mode: tenant.mode,
      access: tenant.ownerPlanAccess,
      revision: tenant.ownerPlanAccessVersion,
      plan:
        tenant.ownerPlanAccess === 'SPECIAL'
          ? 'Plano especial'
          : (subscription?.plan?.name ?? null),
      subscriptionStatus: subscription?.status ?? null,
      subscriptionVersion: subscription
        ? `${subscription.id}:${subscription.version}`
        : null,
    };
  }

  async change(
    actorProfileId: string,
    input: {
      email: string;
      profileId: string;
      tenantId: string;
      action: Action;
      revision: number;
      subscriptionVersion: string | null;
    },
  ) {
    const pending =
      input.action === 'grant'
        ? OwnerPlanAccess.GRANT_PENDING
        : OwnerPlanAccess.REVOKE_PENDING;
    const complete =
      input.action === 'grant'
        ? OwnerPlanAccess.SPECIAL
        : OwnerPlanAccess.REVOKED;
    const claim = await this.prisma.$transaction(async (tx) => {
      // Serialize confirmation and lookup with checkout claims in the migration.
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${input.tenantId}::uuid FOR UPDATE`;
      const { tenant, profile, subscription } = await this.resolve(
        input.email,
        tx,
      );
      if (profile.id !== input.profileId || tenant.id !== input.tenantId) {
        throw new ConflictException(
          'O vínculo mudou. Consulte o e-mail novamente.',
        );
      }
      const current = tenant.ownerPlanAccess;
      if (current === complete) return null;
      if (
        (current === 'GRANT_PENDING' || current === 'REVOKE_PENDING') &&
        current !== pending
      ) {
        throw new ConflictException(
          'Conclua a operação pendente antes de iniciar outra.',
        );
      }
      const subscriptionVersion = subscription
        ? `${subscription.id}:${subscription.version}`
        : null;
      if (
        tenant.ownerPlanAccessVersion !== input.revision ||
        input.subscriptionVersion !== subscriptionVersion
      ) {
        throw new ConflictException(
          'O plano mudou. Confira os dados e confirme novamente.',
        );
      }
      if (current === pending)
        return { revision: input.revision, subscriptionId: subscription?.id };
      const checkout = await tx.billingCheckoutIntent.findFirst({
        where: {
          tenantId: tenant.id,
          state: { in: ['CLAIMED', 'PROCESSING', 'UNKNOWN'] },
        },
        select: { id: true },
      });
      if (checkout)
        throw new ConflictException(
          'Há um checkout em processamento ou aguardando conciliação.',
        );
      const next = await tx.tenant.update({
        where: { id: tenant.id },
        data: {
          ownerPlanAccess: pending,
          ownerPlanAccessVersion: { increment: 1 },
        },
      });
      await this.record(tx, actorProfileId, input, current, pending);
      return {
        revision: next.ownerPlanAccessVersion,
        subscriptionId: subscription?.id,
      };
    });
    if (!claim) return { access: complete, pending: false };
    try {
      if (claim.subscriptionId) {
        await this.subscriptions.cancelForTenant(
          input.tenantId,
          claim.subscriptionId,
        );
      }
    } catch {
      await this.record(this.prisma, actorProfileId, input, pending, pending);
      return { access: pending, pending: true };
    }
    await this.prisma.$transaction(async (tx) => {
      const update = await tx.tenant.updateMany({
        where: {
          id: input.tenantId,
          ownerPlanAccess: pending,
          ownerPlanAccessVersion: claim.revision,
        },
        data: {
          ownerPlanAccess: complete,
          ownerPlanAccessVersion: { increment: 1 },
        },
      });
      if (update.count)
        await this.record(tx, actorProfileId, input, pending, complete);
    });
    return { access: complete, pending: false };
  }

  private record(
    db: Prisma.TransactionClient,
    actorProfileId: string,
    input: { tenantId: string; profileId: string; action: Action },
    previous: OwnerPlanAccess,
    next: OwnerPlanAccess,
  ) {
    return this.events.create(
      {
        tenantId: input.tenantId,
        actorProfileId,
        type: BillingEventType.MANUAL_RECONCILIATION,
        source: 'owner_plan_access',
        previousState: { access: previous },
        nextState: { access: next },
        metadata: {
          targetProfileId: input.profileId,
          action: input.action,
          result: previous === next ? 'cancellation_pending' : 'state_changed',
        },
      },
      db,
    );
  }
}
