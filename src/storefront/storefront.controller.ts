import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  BadRequestException,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from '../common/http-types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { BranchContextGuard } from '../tenancy/branch-context.guard';
import { RequireTenantContext } from '../tenancy/tenant-context.decorator';
import { PreviewMutationGuard } from '../system/guards/preview-mutation.guard';
import {
  PublicRateLimitGuard,
  RateLimit,
} from '../security/public-rate-limit.guard';
import {
  CreateGuestOrderDto,
  PublicProductsQueryDto,
} from './dto/storefront-public.dto';
import {
  UpdateStorefrontProductDto,
  UpsertStorefrontDto,
} from './dto/storefront-admin.dto';
import {
  StorefrontPaymentService,
  RECEIPT_MAX_BYTES,
} from './storefront-payment.service';
import { StorefrontService } from './storefront.service';

@Controller('storefront')
@UseGuards(JwtAuthGuard, RolesGuard, BranchContextGuard)
@RequireTenantContext({ requireBranch: true })
export class StorefrontAdminController {
  constructor(private readonly service: StorefrontService) {}
  @Get() @Roles(Role.Admin) get(
    @Req() req: Request,
    @Headers('x-nextstock-branch-id') branchId?: string,
  ) {
    return this.service.getAdmin(req.user, branchId);
  }
  @Post() @Roles(Role.Admin) @UseGuards(PreviewMutationGuard) upsert(
    @Req() req: Request,
    @Body() dto: UpsertStorefrontDto,
    @Headers('x-nextstock-branch-id') branchId?: string,
  ) {
    return this.service.upsertAdmin(req.user, dto, branchId);
  }
  @Delete('aliases/:slug')
  @Roles(Role.Admin)
  @UseGuards(PreviewMutationGuard)
  deleteAlias(
    @Req() req: Request,
    @Param('slug') slug: string,
    @Headers('x-nextstock-branch-id') branchId?: string,
  ) {
    return this.service.deleteAlias(req.user, slug, branchId);
  }
  @Delete()
  @Roles(Role.Admin)
  @UseGuards(PreviewMutationGuard)
  deletePublicLink(
    @Req() req: Request,
    @Headers('x-nextstock-branch-id') branchId?: string,
  ) {
    return this.service.deletePublicLink(req.user, branchId);
  }
  @Get('products') @Roles(Role.Admin) products(
    @Req() req: Request,
    @Headers('x-nextstock-branch-id') branchId?: string,
  ) {
    return this.service.listAdminProducts(req.user, branchId);
  }
  @Patch('products')
  @Roles(Role.Admin)
  @UseGuards(PreviewMutationGuard)
  updateProduct(
    @Req() req: Request,
    @Body() dto: UpdateStorefrontProductDto,
    @Headers('x-nextstock-branch-id') branchId?: string,
  ) {
    return this.service.updateAdminProduct(req.user, dto, branchId);
  }
}

@Controller('public/storefronts')
@UseGuards(PublicRateLimitGuard)
export class StorefrontPublicController {
  constructor(
    private readonly service: StorefrontService,
    private readonly payments: StorefrontPaymentService,
  ) {}
  @Get(':slug') @Header('Cache-Control', 'no-store') @RateLimit({ max: 120, windowMs: 60000 }) get(
    @Param('slug') slug: string,
    @Req() req: Request,
  ) {
    return this.service.getPublic(slug, req.requestId);
  }
  @Get(':slug/products') @Header('Cache-Control', 'no-store') @RateLimit({ max: 120, windowMs: 60000 }) products(
    @Param('slug') slug: string,
    @Query() query: PublicProductsQueryDto,
    @Req() req: Request,
  ) {
    return this.service.listPublicProducts(slug, query, req.requestId);
  }
  @Get(':slug/products/:productSlug')
  @RateLimit({ max: 120, windowMs: 60000 })
  product(
    @Param('slug') slug: string,
    @Param('productSlug') productSlug: string,
  ) {
    return this.service.getPublicProduct(slug, productSlug);
  }
  @Post(':slug/orders') @RateLimit({ max: 10, windowMs: 600000 }) order(
    @Req() req: Request,
    @Param('slug') slug: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() dto: CreateGuestOrderDto,
  ) {
    return this.service.createGuestOrder(slug, key, dto, meta(req));
  }
  @Get(':slug/orders') @RateLimit({ max: 30, windowMs: 600000 }) orders(
    @Param('slug') slug: string,
    @Query('phone') phone: string,
    @Headers('x-storefront-order-token') token: string,
  ) {
    return this.service.listGuestOrders(slug, phone, token);
  }
  @Get(':slug/orders/:reference/payment')
  @Header('Cache-Control', 'no-store')
  @RateLimit({ max: 120, windowMs: 60000 })
  payment(
    @Param('slug') slug: string,
    @Param('reference') reference: string,
    @Headers('x-storefront-order-token') token: string,
  ) {
    return this.payments.payment(slug, reference, token);
  }

  @Post(':slug/orders/:reference/receipt')
  @Header('Cache-Control', 'no-store')
  @RateLimit({ max: 12, windowMs: 600000 })
  async uploadReceipt(
    @Req() req: Request,
    @Param('slug') slug: string,
    @Param('reference') reference: string,
    @Headers('x-storefront-order-token') token: string,
  ) {
    await this.payments.authorize(slug, reference, token);
    const file = await (
      req as unknown as {
        file(options: object): Promise<
          | {
              fieldname: string;
              mimetype: string;
              filename: string;
              toBuffer(): Promise<Buffer>;
            }
          | undefined
        >;
      }
    ).file({ limits: { files: 1, fileSize: RECEIPT_MAX_BYTES } });
    if (!file || file.fieldname !== 'file')
      throw new BadRequestException('Envie um comprovante no campo file.');
    const buffer = await file.toBuffer();
    return this.payments.attachReceipt(slug, reference, token, {
      buffer,
      size: buffer.length,
      mimetype: file.mimetype,
      originalname: file.filename,
    });
  }

  @Get(':slug/orders/:reference/receipt')
  @Header('Cache-Control', 'no-store')
  @RateLimit({ max: 30, windowMs: 600000 })
  receipt(
    @Param('slug') slug: string,
    @Param('reference') reference: string,
    @Headers('x-storefront-order-token') token: string,
  ) {
    return this.payments.receiptUrl(slug, reference, token);
  }

  @Delete(':slug/orders/:reference')
  @RateLimit({ max: 10, windowMs: 600000 })
  cancel(
    @Req() req: Request,
    @Param('slug') slug: string,
    @Param('reference') reference: string,
    @Headers('x-storefront-order-token') token: string,
  ) {
    return this.service.cancelGuestOrder(slug, reference, token, meta(req));
  }
}
function meta(req: Request) {
  return {
    ip: req.ip,
    userAgent: req.headers?.['user-agent'] as string | undefined,
    requestId: (req as Request & { requestId?: string }).requestId,
  };
}
