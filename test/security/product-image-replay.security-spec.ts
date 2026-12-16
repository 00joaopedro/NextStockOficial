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
    function synchronizeUploads(count: number) {
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      let arrived = 0;
      for (let i = 0; i < count; i++) {
        storage.uploadProductImage.mockImplementationOnce(async () => {
          if (++arrived === count) release();
          await ready;
          return { fileName: 'test.webp', storagePath: randomUUID() };
        });
      }
    }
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
    return {
      branch,
      product,
      storage,
      service,
      user,
      upload,
      synchronizeUploads,
    };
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
    f.synchronizeUploads(4);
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
  it('batches three images, replays retries, blocks key conflicts and other tenants', async () => {
    const f = await fixture(),
      other = await fixture();
    const files = Array.from({ length: 3 }, () => ({
      key: randomUUID(),
      file: {
        buffer: Buffer.from('photo'),
        size: 5,
        mimetype: 'image/png',
        originalname: 'photo.png',
      },
    }));
    const batch = () =>
      f.service.uploadImageBatch(f.user, f.product.id, files, f.branch.id);
    const first = await batch();
    expect(first.results.filter((r) => r.image)).toHaveLength(3);
    const calls = f.storage.uploadProductImage.mock.calls.length;
    const retry = await batch();
    expect(retry.results.map((r) => r.image?.id).sort()).toEqual(
      first.results.map((r) => r.image?.id).sort(),
    );
    expect(f.storage.uploadProductImage).toHaveBeenCalledTimes(calls);
    const conflict = await f.service.uploadImageBatch(
      f.user,
      f.product.id,
      [
        {
          ...files[0],
          file: { ...files[0].file, buffer: Buffer.from('other') },
        },
      ],
      f.branch.id,
    );
    expect(conflict.results[0].error).toBe('UPLOAD_KEY_CONFLICT');
    await expect(
      f.service.uploadImageBatch(
        other.user,
        f.product.id,
        files,
        other.branch.id,
      ),
    ).rejects.toThrow();
  });
  it('retains successes on partial upload failure and retries only missing keys', async () => {
    const f = await fixture();
    const files = Array.from({ length: 3 }, () => ({
      key: randomUUID(),
      file: {
        buffer: Buffer.from('photo'),
        size: 5,
        mimetype: 'image/png',
        originalname: 'photo.png',
      },
    }));
    f.storage.uploadProductImage.mockRejectedValueOnce(
      new Error('private storage details'),
    );
    const result = await f.service.uploadImageBatch(
      f.user,
      f.product.id,
      files,
      f.branch.id,
    );
    expect(result.results.filter((r) => r.image)).toHaveLength(2);
    expect(result.results.filter((r) => r.error)).toEqual([
      { key: files[0].key, error: 'IMAGE_UPLOAD_FAILED' },
    ]);
    expect(JSON.stringify(result)).not.toContain('private storage');
    const retry = await f.service.uploadImageBatch(
      f.user,
      f.product.id,
      files,
      f.branch.id,
    );
    expect(retry.results.filter((r) => r.image)).toHaveLength(3);
    expect(
      await db!.productImage.count({ where: { productId: f.product.id } }),
    ).toBe(3);
  });
  it('serializes competing batches and individual uploads at the three-image limit', async () => {
    const f = await fixture();
    f.synchronizeUploads(3);
    const files = Array.from({ length: 3 }, () => ({
      key: randomUUID(),
      file: {
        buffer: Buffer.from('photo'),
        size: 5,
        mimetype: 'image/png',
        originalname: 'photo.png',
      },
    }));
    await Promise.allSettled([
      f.service.uploadImageBatch(f.user, f.product.id, files, f.branch.id),
      f.service.uploadImageBatch(f.user, f.product.id, files, f.branch.id),
      f.upload(randomUUID()),
    ]);
    expect(
      await db!.productImage.count({ where: { productId: f.product.id } }),
    ).toBe(3);
    expect(f.storage.removeProductImage).toHaveBeenCalled();
  });
  it('cleans prepared files when the metadata transaction fails', async () => {
    const f = await fixture();
    const transaction = jest
      .spyOn(db!, '$transaction')
      .mockRejectedValueOnce(new Error('simulated rollback'));
    try {
      await expect(
        f.service.uploadImageBatch(
          f.user,
          f.product.id,
          [
            {
              key: randomUUID(),
              file: {
                buffer: Buffer.from('photo'),
                size: 5,
                mimetype: 'image/png',
                originalname: 'photo.png',
              },
            },
          ],
          f.branch.id,
        ),
      ).rejects.toThrow('simulated rollback');
      expect(f.storage.removeProductImage).toHaveBeenCalledTimes(1);
      expect(
        await db!.productImage.count({ where: { productId: f.product.id } }),
      ).toBe(0);
    } finally {
      transaction.mockRestore();
    }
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
