import { EmployeeRole, EmployeeStatus, Role } from '@prisma/client';
import { isInternalMembership } from './internal-membership.util';

describe('public customer versus legacy internal stock role', () => {
  const membership = { role: Role.Comprador, tenantId: 'a', branchId: 'b' };
  const employee = {
    tenantId: 'a', branchId: 'b', employeeRole: EmployeeRole.funcionario,
    status: EmployeeStatus.active, deletedAt: null, dismissalDate: null,
  };
  it('allows both internal employee categories but never a standalone buyer', () => {
    expect(isInternalMembership(membership, null)).toBe(false);
    expect(isInternalMembership(membership, employee)).toBe(true);
    expect(isInternalMembership(membership, { ...employee, employeeRole: EmployeeRole.estoque })).toBe(true);
  });
  it('rejects wrong branch/tenant, role, inactive, dismissed and deleted employees', () => {
    for (const change of [
      { tenantId: 'foreign' }, { branchId: 'foreign' },
      { employeeRole: EmployeeRole.caixa }, { status: EmployeeStatus.inactive },
      { status: EmployeeStatus.dismissed }, { deletedAt: new Date() },
      { dismissalDate: new Date('2020-01-01') },
    ]) expect(isInternalMembership(membership, { ...employee, ...change })).toBe(false);
  });
  it('does not change admin/seller authorization', () => {
    expect(isInternalMembership({ ...membership, role: Role.Admin }, null)).toBe(true);
    expect(isInternalMembership({ ...membership, role: Role.Vendedor }, null)).toBe(true);
  });
});
