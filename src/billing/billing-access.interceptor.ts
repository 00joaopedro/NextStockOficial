import { getRequestHeader, type Request } from '../common/http-types';
import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import {
  TenantContext,
  TenantContextService,
} from '../tenancy/tenant-context.service';
import { BILLING_EXEMPT_KEY } from './billing-exempt.decorator';
import { BillingEntitlementService } from './billing-entitlement.service';

@Injectable()
export class BillingAccessInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlement: BillingEntitlementService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const exempt = this.reflector.getAllAndOverride<boolean>(
      BILLING_EXEMPT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (exempt) return next.handle();

    const request = context
      .switchToHttp()
      .getRequest<Request & { tenantContext?: TenantContext }>();
    const user = request.user;
    if (!user) return next.handle();

    const selectedBranchId = getRequestHeader(
      request,
      'x-nextstock-branch-id',
    )?.trim();
    // Guards already supply the authorized context on guarded routes. Other
    // controllers resolve an explicitly selected branch in their own handler.
    const resolved =
      request.tenantContext ??
      (selectedBranchId && selectedBranchId !== user.branchId
        ? await this.tenantContext.resolve(user, {
            selectedBranchId,
            allowDevSupport:
              getRequestHeader(
                request,
                'x-nextstock-dev-context',
              )?.toLowerCase() === 'support',
          })
        : undefined);
    const result = await this.entitlement.forUser(
      resolved ? { ...user, tenantId: resolved.tenantId } : user,
      new Date(),
      resolved
        ? (resolved.branchId ?? undefined)
        : (user.branchId ?? undefined),
    );
    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.PAYMENT_REQUIRED,
          code: 'BILLING_ACCESS_REQUIRED',
          reason: result.reason,
          redirectTo: result.redirectTo,
        },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
    return next.handle();
  }
}
