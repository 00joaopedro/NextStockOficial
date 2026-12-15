import { Injectable } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { canAccessDev } from '../auth/super-admin.util';
import { PrismaService } from '../prisma/prisma.service';

export type BillingEntitlement = {
  allowed: boolean;
  reason: string;
  redirectTo: string;
  subscription: any | null;
};

@Injectable()
export class BillingEntitlementService {
  constructor(private readonly prisma: PrismaService) {}

  async forTenant(
    tenantId: string,
    now = new Date(),
  ): Promise<BillingEntitlement> {
    const subscription = await this.prisma.subscription.findFirst({
      where: { tenantId },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
    return this.evaluate(subscription, now);
  }

  async ownerAccess(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { ownerPlanAccess: true },
    });
    return tenant?.ownerPlanAccess ?? 'NORMAL';
  }

  // Access policy is separate from the financial subscription state. Keep
  // forTenant/evaluate unchanged for billing screens, renewal and reconciliation.
  async forTenantAccess(
    tenantId: string,
    now = new Date(),
  ): Promise<BillingEntitlement> {
    return this.accessForState(tenantId, await this.ownerAccess(tenantId), now);
  }

  private async accessForState(
    tenantId: string,
    state: Awaited<ReturnType<BillingEntitlementService['ownerAccess']>>,
    now: Date,
  ): Promise<BillingEntitlement> {
    if (state === 'SPECIAL') return this.allowed('SPECIAL_PLAN', null);
    if (state !== 'NORMAL') return this.denied(
      state === 'REVOKED' || state === 'REVOKE_PENDING' ? 'OWNER_ACCESS_REVOKED' : 'OWNER_ACCESS_PENDING',
      null,
    );
    const entitlement = await this.forTenant(tenantId, now);
    if (process.env.BILLING_ENFORCEMENT_ENABLED?.toLowerCase() !== 'true') {
      return {
        ...entitlement,
        allowed: true,
        reason: 'ROLLOUT_ENFORCEMENT_DISABLED',
      };
    }
    return entitlement;
  }

  async forUser(user?: AuthenticatedUser, now = new Date(), selectedBranchId?: string) {
    if (!user) return this.denied('NO_AUTHENTICATED_TENANT', null);
    if (canAccessDev(user)) {
      return {
        allowed: true,
        reason: 'DEV_WORKSPACE_EXEMPT',
        redirectTo: '/perfil.html',
        subscription: null,
      };
    }
    const tenantId = user.tenantId ?? user.primaryTenantId;
    if (!tenantId) return this.denied('NO_SUBSCRIPTION', null);
    const state = await this.ownerAccess(tenantId);
    if (state !== 'NORMAL') return this.accessForState(tenantId, state, now);
    // Explicit tenant binding prevents a test account from exempting other businesses.
    if (process.env.PRODUCT_DIAGNOSTIC_TENANT_ID === tenantId &&
        process.env.PRODUCT_DIAGNOSTICS_ENABLED === 'true') {
      const membership = await this.prisma.tenantMember.findFirst({
        where: { userProfileId: user.id, tenantId, role: 'Admin',
          userProfile: { email: '0oficialbills@gmail.com' },
          ...(selectedBranchId ? { branchId: selectedBranchId } : {}),
          branch: { isActive: true } },
        select: { id: true },
      });
      if (membership) return { allowed: true, reason: 'PRODUCT_DIAGNOSTIC_ACCESS',
        redirectTo: '/perfil.html', subscription: null };
    }
    return this.accessForState(tenantId, state, now);
  }

  evaluate(subscription: any | null, now = new Date()): BillingEntitlement {
    if (!subscription) {
      const rolloutDisabled =
        process.env.BILLING_ENFORCEMENT_ENABLED?.toLowerCase() !== 'true';
      return rolloutDisabled
        ? {
            allowed: true,
            reason: 'ROLLOUT_ENFORCEMENT_DISABLED',
            redirectTo: '/perfil.html',
            subscription: null,
          }
        : this.denied('NO_SUBSCRIPTION', null);
    }
    if (
      subscription.status === SubscriptionStatus.trialing &&
      subscription.trialEndsAt &&
      subscription.trialEndsAt > now
    ) {
      return this.allowed('TRIAL_ACTIVE', subscription);
    }
    if (
      subscription.status === SubscriptionStatus.active &&
      (!subscription.currentPeriodEndsAt ||
        subscription.currentPeriodEndsAt > now)
    ) {
      return this.allowed('SUBSCRIPTION_ACTIVE', subscription);
    }
    if (
      subscription.status === SubscriptionStatus.canceled &&
      subscription.cancelAtPeriodEnd === true &&
      subscription.currentPeriodEndsAt &&
      subscription.currentPeriodEndsAt > now
    ) {
      return this.allowed('SUBSCRIPTION_CANCELED_PERIOD_ACTIVE', subscription);
    }
    if (subscription.status === SubscriptionStatus.trialing) {
      return this.denied('TRIAL_EXPIRED', subscription);
    }
    if (subscription.status === SubscriptionStatus.past_due) {
      return this.denied('PAST_DUE', subscription);
    }
    return this.denied(
      `SUBSCRIPTION_${String(subscription.status).toUpperCase()}`,
      subscription,
    );
  }

  private allowed(reason: string, subscription: any) {
    return { allowed: true, reason, redirectTo: '/perfil.html', subscription };
  }

  private denied(reason: string, subscription: any) {
    return { allowed: false, reason, redirectTo: '/perfil.html', subscription };
  }
}
