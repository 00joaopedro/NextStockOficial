import { productRequestReads } from '../../src/tenancy/product-request-reads';
import { TenantContextService } from '../../src/tenancy/tenant-context.service';
import { DevWorkspaceService } from '../../src/tenancy/dev-workspace.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { ProductsService } from '../../src/products/products.service';
import {
  createTenant,
  createBranch,
  createProfile,
  createMembership,
  createProduct,
} from '../factories/security.factory';
import {
  hasSecurityTestDatabase,
  assertSafeTestDatabaseUrl,
} from '../helpers/test-database.guard';
const suite = hasSecurityTestDatabase() ? describe : describe.skip;
suite('product image replay and slot concurrency', () => {
  const db = hasSecurityTestDatabase()
    ? new PrismaClient({
        datasourceUrl: assertSafeTestDatabaseUrl(
          process.env.SECURITY_TEST_DATABASE_URL,
        ),
      })
    : null;
  afterAll(async () => {
    await db?.$disconnect();
  });
  async function fixture() {
    const tenant = await createTenant(db!);
    const branch = await createBranch(db!, tenant);
    const profile = await createProfile(db!, {
      role: Role.Admin,
      tenantId: tenant.id,
    });
    await createMembership(db!, profile, tenant, branch, Role.Admin);
    const product = await createProduct(db!, { tenant, branch });
    const storage = {
      uploadProductImage: jest
        .fn()
        .mockImplementation(() =>
          Promise.resolve({ fileName: 'test.webp', storagePath: randomUUID() }),
        ),
      removeProductImage: jest.fn().mockResolvedValue(undefined),
    };
    const service = new ProductsService(
      db as any,
      undefined,
      undefined,
      storage as any,
    );
    const user = { ...profile, branchId: branch.id } as any;
    const upload = (key: string, bytes = 'photo') =>
      service.uploadImage(
        user,
        product.id,
        {
          buffer: Buffer.from(bytes),
          size: bytes.length,
          mimetype: 'image/png',
          originalname: 'photo.png',
        },
        branch.id,
        undefined,
        key,
      );
    return { branch, product, storage, service, user, upload };
  }
  it('replays identical concurrent uploads and rejects different bytes under the same key', async () => {
    const f = await fixture();
    const key = randomUUID();
    const r = await Promise.all([f.upload(key), f.upload(key), f.upload(key)]);
    expect(new Set(r.map((x) => x.image.id)).size).toBe(1);
    expect(
      await db!.productImage.count({ where: { productId: f.product.id } }),
    ).toBe(1);
    const count = f.storage.uploadProductImage.mock.calls.length;
    await f.upload(key);
    expect(f.storage.uploadProductImage).toHaveBeenCalledTimes(count);
    await expect(f.upload(key, 'different')).rejects.toMatchObject({
      response: { code: 'UPLOAD_KEY_CONFLICT' },
    });
  });
  it('never exceeds three slots with concurrent distinct uploads', async () => {
    const f = await fixture();
    const r = await Promise.allSettled(
      Array.from({ length: 4 }, () => f.upload(randomUUID())),
    );
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(3);
    expect(
      await db!.productImage.count({ where: { productId: f.product.id } }),
    ).toBe(3);
    expect(f.storage.removeProductImage).toHaveBeenCalled();
  });
  it('deletes each selected image and its storage variants without touching other slots or tenants', async () => {
    const f = await fixture(),
      other = await fixture();
    const images = await Promise.all([
      f.upload(randomUUID()),
      f.upload(randomUUID()),
      f.upload(randomUUID()),
    ]);
    await expect(
      f.service.removeImage(
        other.user,
        f.product.id,
        images[0].image.id,
        other.branch.id,
      ),
    ).rejects.toThrow();
    expect(
      await db!.productImage.count({ where: { productId: f.product.id } }),
    ).toBe(3);
    for (let index = 0; index < images.length; index++) {
      await f.service.removeImage(
        f.user,
        f.product.id,
        images[index].image.id,
        f.branch.id,
      );
      expect(
        await db!.productImage.count({ where: { productId: f.product.id } }),
      ).toBe(2 - index);
    }
    expect(f.storage.removeProductImage).toHaveBeenCalledTimes(3);
  });
  it('keeps live tenant checks after the product request scope ends', async () => {
    const f = await fixture(),
      other = await fixture();
    const contexts = new TenantContextService(
      db as unknown as PrismaService,
      {} as DevWorkspaceService,
    );
    await productRequestReads.run(new WeakMap(), async () => {
      await contexts.resolve(f.user, {
        writable: true,
        selectedBranchId: f.branch.id,
      });
      await contexts.resolve(f.user, {
        writable: true,
        selectedBranchId: f.branch.id,
      });
      await expect(
        contexts.resolve(f.user, { selectedBranchId: other.branch.id }),
      ).rejects.toThrow();
    });
    await db!.tenantMember.deleteMany({ where: { userProfileId: f.user.id } });
    await productRequestReads.run(new WeakMap(), async () => {
      await expect(
        contexts.resolve(f.user, { selectedBranchId: f.branch.id }),
      ).rejects.toThrow();
    });
  });
  it('does not replay an image for another tenant', async () => {
    const f = await fixture(),
      other = await fixture();
    const key = randomUUID();
    await f.upload(key);
    await expect(
      f.service.uploadImage(
        other.user,
        f.product.id,
        { buffer: Buffer.from('photo') },
        other.branch.id,
        undefined,
        key,
      ),
    ).rejects.toThrow();
  });
});
