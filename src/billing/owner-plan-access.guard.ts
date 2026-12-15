import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Request } from '../common/http-types';
import { canAccessDev } from '../auth/super-admin.util';

@Injectable()
export class OwnerPlanAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest<Request>();
    const ownerId = process.env.PLAN_ACCESS_OWNER_PROFILE_ID?.trim();
    if (!ownerId || user?.id !== ownerId || !canAccessDev(user)) {
      throw new ForbiddenException(
        'Acesso restrito ao responsável pelo NextStock.',
      );
    }
    return true;
  }
}
