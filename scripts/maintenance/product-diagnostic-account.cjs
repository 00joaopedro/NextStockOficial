// Read-only: discover eligible tenant IDs; never grants access or changes billing.
const { PrismaClient } = require('@prisma/client');
const raw = process.env.DATABASE_URL;
if (!raw) throw new Error('DATABASE_URL required');
const url = new URL(raw); url.searchParams.set('connection_limit', '1');
const prisma = new PrismaClient({ datasourceUrl: url.toString() });
(async () => {
  const account = await prisma.userProfile.findUnique({
    where: { email: '0oficialbills@gmail.com' },
    select: { memberships: { where: { role: 'Admin', branch: { isActive: true } }, select: { tenantId: true } } },
  });
  console.log(JSON.stringify({ found: Boolean(account), eligibleTenantIds: [...new Set((account?.memberships || []).map(m => m.tenantId))] }, null, 2));
})().catch(() => { console.error('Account diagnostic failed; check database connectivity.'); process.exitCode = 1; }).finally(() => prisma.$disconnect());
