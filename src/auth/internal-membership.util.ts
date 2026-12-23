import { EmployeeRole, EmployeeStatus, Role } from '@prisma/client';

type EmployeeAccess = {
  tenantId: string;
  branchId: string;
  employeeRole: EmployeeRole;
  status: EmployeeStatus;
  deletedAt: Date | null;
  dismissalDate: Date | null;
};

// Comprador is a legacy internal stock/employee RBAC value, not a storefront
// customer account. Only a verified employee in this exact membership may use it.
export function isInternalMembership(
  membership: { role: Role; tenantId: string; branchId: string | null },
  employee?: EmployeeAccess | null,
  now = new Date(),
): boolean {
  if (membership.role !== Role.Comprador) return true;
  return Boolean(
    employee &&
      employee.status === EmployeeStatus.active &&
      !employee.deletedAt &&
      (!employee.dismissalDate || employee.dismissalDate > now) &&
      (employee.employeeRole === EmployeeRole.funcionario ||
        employee.employeeRole === EmployeeRole.estoque) &&
      membership.branchId &&
      employee.tenantId === membership.tenantId &&
      employee.branchId === membership.branchId,
  );
}
