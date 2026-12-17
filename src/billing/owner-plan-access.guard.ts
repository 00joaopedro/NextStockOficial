import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Request } from '../common/http-types';
import { canManagePlanAccess } from '../auth/super-admin.util';

@Injectable()
export class OwnerPlanAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest<Request>();
    if (!canManagePlanAccess(user)) {
      throw new ForbiddenException(
        'Acesso restrito ao responsável pelo NextStock.',
      );
    }
    return true;
  }
}
