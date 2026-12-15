import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PublicRateLimitGuard } from '../security/public-rate-limit.guard';
import { CsrfOriginGuard } from '../security/csrf-origin.guard';
import { BillingWebhookController } from './billing-webhook.controller';
import { BillingController } from './billing.controller';
import { BillingCoreModule } from './billing-core.module';

import { OwnerPlanAccessController } from './owner-plan-access.controller';
import { OwnerPlanAccessService } from './owner-plan-access.service';
import { OwnerPlanAccessGuard } from './owner-plan-access.guard';

@Module({
  imports: [AuthModule, BillingCoreModule],
  controllers: [BillingController, BillingWebhookController, OwnerPlanAccessController],
  providers: [PublicRateLimitGuard, CsrfOriginGuard, OwnerPlanAccessService, OwnerPlanAccessGuard],
  exports: [BillingCoreModule],
})
export class BillingModule {}
