import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { validateEnvironment } from '../../src/config/environment';
import { storefrontDiagnostic } from '../../src/storefront/storefront-diagnostic';
import {
  assertPublicSlug,
  normalizePublicSlug,
} from '../../src/storefront/storefront-slug';

async function main() {
  const slug = normalizePublicSlug(process.argv[2] || '');
  if (!assertPublicSlug(slug))
    throw new Error(
      'Informe somente o endereço da loja, por exemplo: maximus-4',
    );
  validateEnvironment(process.env);
  const prisma = new PrismaClient();
  try {
    const report = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return storefrontDiagnostic(tx, slug);
      },
      { timeout: 15000 },
    );
    console.log(JSON.stringify(report, null, 2));
    if (
      !report.availability.available ||
      !report.catalogComplete ||
      !report.orderingReady
    )
      process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}
void main().catch(() => {
  // Prisma errors can embed connection strings: never print the raw exception.
  console.error(
    'Diagnóstico não concluído. Confira o endereço informado, conexão e migrations do servidor. Nenhuma correção foi aplicada.',
  );
  process.exitCode = 1;
});
