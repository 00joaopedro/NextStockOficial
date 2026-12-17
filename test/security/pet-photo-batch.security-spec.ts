import { randomUUID } from 'node:crypto';
import { PrismaClient, Role, SystemMode, SystemType } from '@prisma/client';
import { PetsService } from '../../src/pets/pets.service';
import { PetClientsService } from '../../src/pet-clients/pet-clients.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { SupabaseStorageService } from '../../src/storage/supabase-storage.service';
import { TenantContextService } from '../../src/tenancy/tenant-context.service';
import { DevWorkspaceService } from '../../src/tenancy/dev-workspace.service';
import {
  createBranch,
  createMembership,
  createProfile,
  createTenant,
} from '../factories/security.factory';
import {
  assertSafeTestDatabaseUrl,
  hasSecurityTestDatabase,
} from '../helpers/test-database.guard';

const suite = hasSecurityTestDatabase() ? describe : describe.skip;
suite('pet photo batch with PostgreSQL', () => {
  const prisma = hasSecurityTestDatabase()
    ? new PrismaClient({
        datasourceUrl: assertSafeTestDatabaseUrl(
          process.env.SECURITY_TEST_DATABASE_URL,
        ),
      })
    : null;
  const db = prisma as unknown as PrismaService;
  const clients = new PetClientsService(
    db,
    undefined,
    new TenantContextService(db, {} as DevWorkspaceService),
  );
  const storage = {
    uploadPetPhoto: jest.fn(({ file }: { file: { originalname: string } }) =>
      Promise.resolve({
        fileName: file.originalname,
        storagePath: randomUUID(),
      }),
    ),
    removePetPhotoVariants: jest.fn().mockResolvedValue(undefined),
  };
  const service = new PetsService(
    db,
    clients,
    storage as unknown as SupabaseStorageService,
  );
  afterAll(async () => prisma?.$disconnect());
  beforeEach(() => jest.clearAllMocks());

  async function fixture(
    mode: SystemMode = SystemMode.petshop,
    systemType: SystemType = SystemType.petshop,
  ) {
    const tenant = await createTenant(db, { systemType, mode });
    const branch = await createBranch(db, tenant);
    const profile = await createProfile(db, {
      tenantId: tenant.id,
      role: Role.Admin,
    });
    await createMembership(db, profile, tenant, branch, Role.Admin);
    const client = await db.petClient.create({
      data: {
        tenantId: tenant.id,
        branchId: branch.id,
        name: 'Tutor de teste',
        phone: '0000',
      },
    });
    const user = {
      ...profile,
      tenant: null,
      branch: null,
      branchId: branch.id,
      roles: [Role.Admin],
    } as AuthenticatedUser;
    return { branch, client, tenant, user };
  }

  function file(name: string) {
    return {
      key: randomUUID(),
      file: {
        originalname: name,
        mimetype: 'image/png',
        buffer: Buffer.from(name),
      },
    };
  }

  it('vincula o animal ao cliente, preserva sucessos, refaz pendências e permite repor a foto removida', async () => {
    const { user, client } = await fixture();
    const { pet } = await service.create(user, client.id, { name: 'Thor' });
    expect(pet.clientId).toBe(client.id);
    expect(pet.photos).toEqual([]);
    const files = [file('1.png'), file('2.png'), file('3.png')];
    storage.uploadPetPhoto.mockRejectedValueOnce(new Error('falha de storage'));
    const partial = await service.addPhotosBatch(user, pet.id, files);
    expect(partial.results.map((item) => Boolean(item.photo))).toEqual([
      false,
      true,
      true,
    ]);
    const retry = await service.addPhotosBatch(user, pet.id, files);
    expect(retry.results.every((item) => item.photo)).toBe(true);
    expect(storage.uploadPetPhoto).toHaveBeenCalledTimes(4);
    const detail = await service.findOne(user, pet.id);
    expect(detail.pet.photos).toHaveLength(3);
    const ids = detail.pet.photos.map((photo: { id: string }) => photo.id);
    await service.removePhoto(user, pet.id, ids[1]);
    expect(
      (await service.findOne(user, pet.id)).pet.photos.map(
        (photo: { id: string }) => photo.id,
      ),
    ).toEqual([ids[0], ids[2]]);
    await service.addPhoto(user, pet.id, file('reposição.png').file);
    expect(await db.petPhoto.count({ where: { petId: pet.id } })).toBe(3);
  });

  it('limita envios concorrentes em lote e no endpoint individual a três fotos', async () => {
    const { user, client } = await fixture();
    const { pet } = await service.create(user, client.id, { name: 'Luna' });
    // Let all three operations reach storage before any can commit.
    const upload = storage.uploadPetPhoto.getMockImplementation()!;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = 0;
    const rendezvous = async (input: Parameters<typeof upload>[0]) => {
      if (++arrived === 3) release();
      await ready;
      return upload(input);
    };
    storage.uploadPetPhoto
      .mockImplementationOnce(rendezvous)
      .mockImplementationOnce(rendezvous)
      .mockImplementationOnce(rendezvous);
    const results = await Promise.allSettled([
      service.addPhotosBatch(user, pet.id, [file('a'), file('b'), file('c')]),
      service.addPhotosBatch(user, pet.id, [file('d'), file('e'), file('f')]),
      service.addPhoto(user, pet.id, file('g').file),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1].status).toBe('fulfilled');
    expect(await db.petPhoto.count({ where: { petId: pet.id } })).toBe(3);
    expect(storage.removePetPhotoVariants).toHaveBeenCalled();
  });

  it('bloqueia fotos de outro tenant, filial sem vínculo e escrita em visualização', async () => {
    const { user, client, tenant } = await fixture();
    const { pet } = await service.create(user, client.id, { name: 'Mia' });
    const other = await fixture();
    const otherBranch = await createBranch(db, tenant);
    const preview = await fixture(SystemMode.visualizacao);
    const standard = await fixture(SystemMode.padrao, SystemType.padrao);
    await expect(
      service.addPhotosBatch(other.user, pet.id, [file('foto')]),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.addPhotosBatch(user, pet.id, [file('foto')], otherBranch.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.addPhotosBatch(preview.user, pet.id, [file('foto')]),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.addPhotosBatch(standard.user, pet.id, [file('foto')]),
    ).rejects.toMatchObject({ status: 403 });
    expect(storage.uploadPetPhoto).not.toHaveBeenCalled();
  });
});
