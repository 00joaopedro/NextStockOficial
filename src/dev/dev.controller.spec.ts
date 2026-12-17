import { ForbiddenException } from '@nestjs/common';
import { DevController } from './dev.controller';

describe('DevController', () => {
  const devService = {
    getOverview: jest.fn(),
    getUsersUsage: jest.fn(),
    getHealth: jest.fn(),
  } as any;
  const devWorkspaces = {
    ensureDefaultWorkspaces: jest.fn().mockResolvedValue([]),
    listDefaultWorkspaces: jest.fn().mockResolvedValue([]),
    listSupportBranches: jest.fn().mockResolvedValue([]),
  } as any;

  let controller: DevController;

  const previousOwner = process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
  afterEach(() => {
    if (previousOwner === undefined) delete process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
    else process.env.PLAN_ACCESS_OWNER_PROFILE_ID = previousOwner;
  });

  beforeEach(() => {
    delete process.env.PLAN_ACCESS_OWNER_PROFILE_ID;
    jest.clearAllMocks();
    process.env.DEV_SUPER_ADMIN_EMAILS = '';
    process.env.DEV_SUPER_ADMIN_USER_IDS = '';
    controller = new DevController(devService, devWorkspaces);
  });

  it('bloqueia user comum', async () => {
    await expect(
      controller.getHealth({
        user: { role: 'Admin', isSuperAdmin: false },
      } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('bloqueia superAdmin nao listado na allowlist Dev', async () => {
    await expect(
      controller.getHealth({
        user: {
          id: 'super-id',
          email: 'super@example.com',
          role: 'superAdmin',
          isSuperAdmin: true,
        },
      } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('permite Dev SuperAdmin listado por email', async () => {
    process.env.DEV_SUPER_ADMIN_EMAILS = 'dev@example.com';
    devService.getHealth.mockResolvedValue({
      ok: true,
      railwayConfigured: true,
      supabaseConfigured: true,
      databaseConnected: true,
    });

    await expect(
      controller.getHealth({
        user: {
          id: 'super-id',
          email: 'dev@example.com',
          role: 'superAdmin',
          isSuperAdmin: true,
        },
      } as any),
    ).resolves.toEqual({
      ok: true,
      canManagePlanAccess: false,
      railwayConfigured: true,
      supabaseConfigured: true,
      databaseConnected: true,
    });
  });

  it('permite Dev SuperAdmin listado por id', async () => {
    process.env.DEV_SUPER_ADMIN_USER_IDS = 'super-id';
    process.env.PLAN_ACCESS_OWNER_PROFILE_ID = 'super-id';
    devService.getHealth.mockResolvedValue({ ok: true });

    await expect(
      controller.getHealth({
        user: {
          id: 'super-id',
          email: 'super@example.com',
          role: 'superAdmin',
          isSuperAdmin: true,
        },
      } as any),
    ).resolves.toEqual({ ok: true, canManagePlanAccess: true });
  });
});
