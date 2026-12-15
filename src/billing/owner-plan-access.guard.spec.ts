import { ExecutionContext } from '@nestjs/common';
import { OwnerPlanAccessGuard } from './owner-plan-access.guard';

it('requires both the exact owner profile and the existing Dev SuperAdmin authorization', () => {
  const previous = { ...process.env };
  try {
    process.env.PLAN_ACCESS_OWNER_PROFILE_ID = 'owner';
    process.env.DEV_SUPER_ADMIN_USER_IDS = 'owner,other';
    const check = (id: string, role: string) =>
      new OwnerPlanAccessGuard().canActivate({
        switchToHttp: () => ({ getRequest: () => ({ user: { id, role } }) }),
      } as unknown as ExecutionContext);
    expect(check('owner', 'superAdmin')).toBe(true);
    expect(() => check('other', 'superAdmin')).toThrow();
    expect(() => check('owner', 'Admin')).toThrow();
    delete process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
    expect(() => check('owner', 'superAdmin')).toThrow();
  } finally {
    process.env = previous;
  }
});
