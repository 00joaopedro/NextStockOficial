import { productRequestReads } from './product-request-reads';
import { ForbiddenException } from '@nestjs/common';
import { EmployeeRole, EmployeeStatus, Role, SystemMode, SystemType } from '@prisma/client';
import { TenantContextService } from './tenant-context.service';

function user(overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id: 'user-a',
    email: 'admin@a.test',
    name: 'Admin A',
    role: Role.Admin,
    roles: [Role.Admin],
    tenantId: 'tenant-a',
    primaryTenantId: 'tenant-a',
    tenant: null,
    branchId: 'branch-a',
    branch: null,
    systemType: SystemType.padrao,
    mode: SystemMode.padrao,
    branches: [],
    ...overrides,
  };
}

function prismaMock() {
  return {
    tenant: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'tenant-a',
        systemType: SystemType.padrao,
        mode: SystemMode.padrao,
      }),
    },
    branch: {
      findFirst: jest
        .fn()
        .mockImplementation(
          ({
            where,
          }: {
            where: { id?: string; tenantId?: string; branchId?: string };
          }) =>
            Promise.resolve(
              where.id === 'branch-a'
                ? {
                    id: 'branch-a',
                    tenantId: 'tenant-a',
                    tenant: {
                      id: 'tenant-a',
                      systemType: SystemType.padrao,
                      mode: SystemMode.padrao,
                    },
                  }
                : {
                    id: 'branch-b',
                    tenantId: 'tenant-b',
                    tenant: {
                      id: 'tenant-b',
                      systemType: SystemType.petshop,
                      mode: SystemMode.petshop,
                    },
                  },
            ),
        ),
    },
    tenantMember: {
      findFirst: jest
        .fn()
        .mockImplementation(
          ({
            where,
          }: {
            where: { id?: string; tenantId?: string; branchId?: string };
          }) =>
            Promise.resolve(
              where.tenantId === 'tenant-a' &&
                (!where.branchId || where.branchId === 'branch-a')
                ? {
                    id: 'member-a',
                    role: Role.Admin,
                    tenantId: 'tenant-a',
                    branchId: 'branch-a',
                    branch: {
                      id: 'branch-a',
                      tenantId: 'tenant-a',
                      isActive: true,
                    },
                  }
                : null,
            ),
        ),
    },
  };
}

function devWorkspacesMock(workspaceBranchId?: string) {
  return {
    getWorkspaceForBranch: jest
      .fn()
      .mockImplementation((_userId: string, branchId: string) => {
        const tenantId = branchId === 'branch-b' ? 'tenant-b' : 'tenant-a';
        const systemType =
          branchId === 'branch-b' ? SystemType.petshop : SystemType.padrao;
        const mode =
          branchId === 'branch-b' ? SystemMode.petshop : SystemMode.padrao;

        return Promise.resolve(
          workspaceBranchId && branchId === workspaceBranchId
            ? {
                id: 'workspace-1',
                systemType,
                tenantId,
                branchId: workspaceBranchId,
                tenant: {
                  id: tenantId,
                  systemType,
                  mode,
                },
                branch: {
                  id: workspaceBranchId,
                  tenantId,
                  isActive: true,
                },
              }
            : null,
        );
      }),
  };
}

describe('TenantContextService', () => {
  beforeEach(() => {
    process.env.DEV_SUPER_ADMIN_EMAILS = '';
    process.env.DEV_SUPER_ADMIN_USER_IDS = '';
  });

  it('blocks a standalone buyer in live tenant context and permits only the matching employee', async () => {
    const prisma = { ...prismaMock(), employee: { findUnique: jest.fn() } };
    prisma.tenantMember.findFirst.mockResolvedValue({
      id: 'member-a', role: Role.Comprador, tenantId: 'tenant-a', branchId: 'branch-a',
      branch: { id: 'branch-a', tenantId: 'tenant-a', isActive: true },
    });
    const service = new TenantContextService(prisma as any, devWorkspacesMock() as any);
    const principal = user({ role: Role.Comprador, roles: [Role.Comprador] });
    prisma.employee.findUnique.mockResolvedValue(null);
    await expect(service.resolve(principal)).rejects.toBeInstanceOf(ForbiddenException);
    const employee = { tenantId: 'tenant-a', branchId: 'branch-a',
      employeeRole: EmployeeRole.estoque, status: EmployeeStatus.active, deletedAt: null, dismissalDate: null };
    prisma.employee.findUnique.mockResolvedValue(employee);
    await expect(service.resolve(principal)).resolves.toMatchObject({ role: Role.Comprador });
    prisma.employee.findUnique.mockResolvedValue({ ...employee, branchId: 'branch-b' });
    await expect(service.resolve(principal)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reuses reads but rechecks stricter permissions and reads revoked membership next request', async () => {
    const prisma = prismaMock();
    const service = new TenantContextService(
      prisma as any,
      devWorkspacesMock() as any,
    );
    const principal = user();
    await productRequestReads.run(new WeakMap(), async () => {
      await service.resolve(principal);
      await service.resolve(principal, { writable: true });
      await expect(
        service.resolve(principal, { allowedRoles: [Role.Vendedor] }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.resolve(principal, { expectedSystemType: SystemType.petshop }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.resolve(principal, { selectedBranchId: 'branch-b' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
    expect(prisma.branch.findFirst).toHaveBeenCalledTimes(2);
    expect(prisma.tenantMember.findFirst).toHaveBeenCalledTimes(2);
    prisma.tenantMember.findFirst.mockResolvedValue(null);
    await productRequestReads.run(new WeakMap(), async () => {
      await expect(service.resolve(principal)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });
  it('reuses validated Dev workspace reads only inside the same request', async () => {
    process.env.DEV_SUPER_ADMIN_EMAILS = 'dev@test.com';
    const devWorkspaces = devWorkspacesMock('branch-b');
    const service = new TenantContextService(
      prismaMock() as any,
      devWorkspaces as any,
    );
    const principal = user({
      email: 'dev@test.com',
      role: Role.superAdmin,
      roles: [Role.superAdmin],
      isSuperAdmin: true,
    });
    const options = {
      selectedBranchId: 'branch-b',
      expectedSystemType: SystemType.petshop,
    };
    await productRequestReads.run(new WeakMap(), async () => {
      await service.resolve(principal, options);
      await service.resolve(principal, { ...options, writable: true });
      expect(devWorkspaces.getWorkspaceForBranch).toHaveBeenCalledTimes(1);
      await expect(
        service.resolve(principal, {
          ...options,
          expectedSystemType: SystemType.padrao,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
    devWorkspaces.getWorkspaceForBranch.mockResolvedValueOnce(null);
    await productRequestReads.run(new WeakMap(), async () => {
      await expect(service.resolve(principal, options)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
    expect(devWorkspaces.getWorkspaceForBranch).toHaveBeenCalledTimes(2);
  });

  it('blocks preview writes after a read in the same request', async () => {
    const prisma = prismaMock();
    prisma.branch.findFirst.mockResolvedValue({
      id: 'branch-a',
      tenantId: 'tenant-a',
      tenant: {
        id: 'tenant-a',
        systemType: SystemType.padrao,
        mode: SystemMode.visualizacao,
      },
    });
    const service = new TenantContextService(
      prisma as any,
      devWorkspacesMock() as any,
    );
    const principal = user();
    await productRequestReads.run(new WeakMap(), async () => {
      await service.resolve(principal);
      await expect(
        service.resolve(principal, { writable: true }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
    expect(prisma.branch.findFirst).toHaveBeenCalledTimes(1);
  });
  it('bloqueia branch de outro tenant para usuario comum', async () => {
    const service = new TenantContextService(
      prismaMock() as any,
      devWorkspacesMock() as any,
    );

    await expect(
      service.resolve(user(), {
        selectedBranchId: 'branch-b',
        requireBranch: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('bloqueia mutation em tenant visualizacao', async () => {
    const prisma = prismaMock();
    prisma.branch.findFirst.mockResolvedValueOnce({
      id: 'branch-a',
      tenantId: 'tenant-a',
      tenant: {
        id: 'tenant-a',
        systemType: SystemType.padrao,
        mode: SystemMode.visualizacao,
      },
    });
    const service = new TenantContextService(
      prisma as any,
      devWorkspacesMock() as any,
    );

    await expect(
      service.resolve(user(), { writable: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('superAdmin comum nao recebe acesso cross-tenant', async () => {
    const service = new TenantContextService(
      prismaMock() as any,
      devWorkspacesMock() as any,
    );

    await expect(
      service.resolve(
        user({
          role: Role.superAdmin,
          roles: [Role.superAdmin],
          isSuperAdmin: true,
          tenantId: null,
          primaryTenantId: null,
          branchId: null,
        }),
        { selectedBranchId: 'branch-b' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('Dev SuperAdmin allowlisted acessa workspace Dev validado', async () => {
    process.env.DEV_SUPER_ADMIN_EMAILS = 'dev@test.com';
    const service = new TenantContextService(
      prismaMock() as any,
      devWorkspacesMock('branch-b') as any,
    );

    await expect(
      service.resolve(
        user({
          email: 'dev@test.com',
          role: Role.superAdmin,
          roles: [Role.superAdmin],
          isSuperAdmin: true,
          tenantId: null,
          primaryTenantId: null,
          branchId: null,
        }),
        { selectedBranchId: 'branch-b', requireBranch: true },
      ),
    ).resolves.toMatchObject({
      tenantId: 'tenant-b',
      branchId: 'branch-b',
      isDevSuperAdmin: true,
      contextKind: 'dev-workspace',
    });
  });

  it('Dev SuperAdmin allowlisted so acessa tenant real com suporte explicito', async () => {
    process.env.DEV_SUPER_ADMIN_EMAILS = 'dev@test.com';
    const service = new TenantContextService(
      prismaMock() as any,
      devWorkspacesMock() as any,
    );

    await expect(
      service.resolve(
        user({
          email: 'dev@test.com',
          role: Role.superAdmin,
          roles: [Role.superAdmin],
          isSuperAdmin: true,
          tenantId: null,
          primaryTenantId: null,
          branchId: null,
        }),
        { selectedBranchId: 'branch-b', requireBranch: true },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.resolve(
        user({
          email: 'dev@test.com',
          role: Role.superAdmin,
          roles: [Role.superAdmin],
          isSuperAdmin: true,
          tenantId: null,
          primaryTenantId: null,
          branchId: null,
        }),
        {
          selectedBranchId: 'branch-b',
          requireBranch: true,
          allowDevSupport: true,
        },
      ),
    ).resolves.toMatchObject({
      tenantId: 'tenant-b',
      branchId: 'branch-b',
      contextKind: 'dev-support',
    });
  });

  it('membership removida no banco invalida acesso mesmo com token antigo', async () => {
    const prisma = prismaMock();
    prisma.tenantMember.findFirst.mockResolvedValueOnce(null);
    const service = new TenantContextService(
      prisma as any,
      devWorkspacesMock() as any,
    );

    await expect(
      service.resolve(user(), {
        selectedBranchId: 'branch-a',
        requireBranch: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
