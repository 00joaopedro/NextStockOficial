import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BillingCoreModule } from '../billing/billing-core.module';
import { PrismaModule } from '../prisma/prisma.module';
import { StorageModule } from '../storage/storage.module';
import { SystemModule } from '../system/system.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import {
  StorefrontAdminController,
  StorefrontPublicController,
} from './storefront.controller';
import { StorefrontPaymentService } from './storefront-payment.service';
import { StorefrontService } from './storefront.service';
@Module({
  imports: [
    PrismaModule,
    TenancyModule,
    BillingCoreModule,
    StorageModule,
    AuditModule,
    SystemModule,
  ],
  controllers: [StorefrontAdminController, StorefrontPublicController],
  providers: [StorefrontService, StorefrontPaymentService],
  exports: [StorefrontService, StorefrontPaymentService],
})
export class StorefrontModule {}
