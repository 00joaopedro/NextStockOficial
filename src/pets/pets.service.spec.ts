import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AgendaPetStatus, Role } from '@prisma/client';
import { PetsService } from './pets.service';

const context = {
  tenantId: 'tenant-pet',
  branchId: 'branch-pet',
  mode: 'petshop',
};

function user(): AuthenticatedUser {
  return {
    id: 'user-1',
    email: 'admin@pet.com',
    name: 'Admin Pet',
    role: Role.Admin,
    roles: [Role.Admin],
    tenantId: 'tenant-pet',
    primaryTenantId: 'tenant-pet',
    tenant: null,
    branchId: 'branch-pet',
    branch: null,
    systemType: 'petshop',
    mode: 'petshop',
  };
}

function prismaMock() {
  const tx = {
    petClient: {
      findFirst: jest.fn().mockResolvedValue({ id: 'client-1' }),
    },
    pet: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({
        id: 'pet-1',
        tenantId: 'tenant-pet',
        clientId: 'client-1',
        name: 'Thor',
        species: 'dog',
        photos: [],
      }),
      create: jest.fn().mockResolvedValue({
        id: 'pet-1',
        tenantId: 'tenant-pet',
        clientId: 'client-1',
        name: 'Thor',
        species: 'dog',
        photos: [],
      }),
      update: jest.fn().mockResolvedValue({
        id: 'pet-1',
        tenantId: 'tenant-pet',
        clientId: 'client-1',
        name: 'Thor 2',
        species: 'dog',
        photos: [],
      }),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'pet-1' }]),
    petPhoto: {
      findMany: jest.fn().mockResolvedValue([]),
      createManyAndReturn: jest.fn(({ data }) =>
        Promise.resolve(
          data.map((photo: object) => ({ ...photo, id: 'photo-1' })),
        ),
      ),
      findFirst: jest.fn().mockResolvedValue({
        id: 'photo-1',
        petId: 'pet-1',
        tenantId: 'tenant-pet',
        storagePath: 'tenant-pet/pet-1/photo.jpg',
      }),
      delete: jest.fn().mockResolvedValue({ id: 'photo-1' }),
    },
    agendaPet: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'agenda-1',
          tenantId: 'tenant-pet',
          branchId: 'branch-pet',
          clientId: 'client-1',
          petId: 'pet-1',
          cliente: 'Cliente',
          animal: 'Thor',
          atendente: 'Ana',
          servico: 'Banho',
          data: new Date('2026-06-10T13:00:00.000Z'),
          hora: '10:00',
          preco: 80,
          descricao: 'Banho',
          notes: 'Banho',
          status: AgendaPetStatus.completed,
          startAt: new Date('2026-06-10T13:00:00.000Z'),
          endAt: new Date('2026-06-10T14:00:00.000Z'),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    },
  };
  return { ...tx, $transaction: jest.fn((work) => work(tx)) };
}

describe('PetsService', () => {
  it('cria pet vinculado ao cliente no tenant correto', async () => {
    const prisma = prismaMock();
    const petClientsService = {
      resolvePetShopContext: jest.fn().mockResolvedValue(context),
    };
    const service = new PetsService(
      prisma as any,
      petClientsService as any,
      {} as any,
    );

    const result = await service.create(user(), 'client-1', {
      name: 'Thor',
      breed: 'SRD',
    });

    expect(result.pet).toMatchObject({ id: 'pet-1', clientId: 'client-1' });
    expect(prisma.pet.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 'tenant-pet',
          clientId: 'client-1',
          name: 'Thor',
        }),
      }),
    );
  });

  it('returns the inserted pet without relation reads or waiting for usage tracking', async () => {
    const prisma = prismaMock();
    const record = jest.fn().mockReturnValue(new Promise(() => undefined));
    const petClientsService = {
      resolvePetShopContext: jest.fn().mockResolvedValue(context),
    };
    const service = new PetsService(
      prisma as any,
      petClientsService as any,
      {} as any,
      { record } as any,
    );
    const result = await service.create(user(), 'client-1', { name: 'Thor' });

    expect(result.pet.photos).toEqual([]);
    expect(prisma.petClient.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'client-1',
        tenantId: 'tenant-pet',
        branchId: 'branch-pet',
        deletedAt: null,
      },
      select: { id: true },
    });
    expect(prisma.pet.create.mock.calls[0][0]).not.toHaveProperty('include');
    expect(prisma.pet.findFirst).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'pet_create',
        dbWriteCount: 1,
      }),
    );
  });

  it('impede pet em cliente de outro tenant', async () => {
    const prisma = prismaMock();
    prisma.petClient.findFirst.mockResolvedValueOnce(null);
    const service = new PetsService(
      prisma as any,
      { resolvePetShopContext: jest.fn().mockResolvedValue(context) } as any,
      {} as any,
    );

    await expect(
      service.create(user(), 'client-other', { name: 'Thor' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.pet.create).not.toHaveBeenCalled();
  });

  it('atualiza e deleta pet', async () => {
    const prisma = prismaMock();
    const service = new PetsService(
      prisma as any,
      { resolvePetShopContext: jest.fn().mockResolvedValue(context) } as any,
      {} as any,
    );

    await service.update(user(), 'pet-1', { name: 'Thor 2' });
    await service.remove(user(), 'pet-1');

    expect(prisma.pet.update).toHaveBeenCalledTimes(2);
  });

  it('falha upload com tipo invalido', async () => {
    const service = new PetsService(
      prismaMock() as any,
      { resolvePetShopContext: jest.fn().mockResolvedValue(context) } as any,
      {
        uploadPetPhoto: jest
          .fn()
          .mockRejectedValue(new BadRequestException('Formato invalido.')),
      } as any,
    );

    await expect(
      service.addPhoto(user(), 'pet-1', {
        originalname: 'bad.txt',
        mimetype: 'text/plain',
        size: 10,
        buffer: Buffer.from('bad'),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('upload valido cria PetPhoto', async () => {
    const prisma = prismaMock();
    const service = new PetsService(
      prisma as any,
      { resolvePetShopContext: jest.fn().mockResolvedValue(context) } as any,
      {
        uploadPetPhoto: jest.fn().mockResolvedValue({
          fileName: 'thor.jpg',
          fileUrl: 'https://example.com/thor.jpg',
          storagePath: 'tenant-pet/pet-1/photo.jpg',
        }),
        removePetPhoto: jest.fn(),
      } as any,
    );

    const result = await service.addPhoto(user(), 'pet-1', {
      originalname: 'thor.jpg',
      mimetype: 'image/jpeg',
      size: 10,
      buffer: Buffer.from('ok'),
    });

    expect(result.photo).toMatchObject({ id: 'photo-1' });
    expect(prisma.petPhoto.createManyAndReturn).toHaveBeenCalled();
  });

  it('recria URLs das fotos do perfil antes de responder', async () => {
    const prisma = prismaMock();
    prisma.pet.findFirst.mockResolvedValueOnce({
      id: 'pet-1',
      tenantId: 'tenant-pet',
      branchId: 'branch-pet',
      clientId: 'client-1',
      name: 'Thor',
      species: 'dog',
      photos: [
        {
          id: 'photo-1',
          storagePath: 'tenant-pet/branch-pet/pet-1/original.webp',
          mediumPath: 'tenant-pet/branch-pet/pet-1/medium.webp',
          thumbnailPath: 'tenant-pet/branch-pet/pet-1/thumb.webp',
          fileUrl: 'expired-original',
          mediumUrl: 'expired-medium',
          thumbnailUrl: 'expired-thumb',
        },
      ],
    });
    const storage = {
      getPetPhotoUrls: jest.fn().mockResolvedValue(
        new Map([
          ['tenant-pet/branch-pet/pet-1/medium.webp', 'fresh-medium'],
          ['tenant-pet/branch-pet/pet-1/thumb.webp', 'fresh-thumb'],
        ]),
      ),
    };
    const service = new PetsService(
      prisma as any,
      { resolvePetShopContext: jest.fn().mockResolvedValue(context) } as any,
      storage as any,
    );

    const result = await service.findOne(user(), 'pet-1');

    expect(result.pet.photos[0]).toMatchObject({
      mediumUrl: 'fresh-medium',
      thumbnailUrl: 'fresh-thumb',
    });
    expect(storage.getPetPhotoUrls).toHaveBeenCalledWith([
      'tenant-pet/branch-pet/pet-1/thumb.webp',
      'tenant-pet/branch-pet/pet-1/medium.webp',
      'tenant-pet/branch-pet/pet-1/original.webp',
    ]);
  });

  it('lista historico do pet com contrato padrao e sem soft-deletados', async () => {
    const prisma = prismaMock();
    const service = new PetsService(
      prisma as any,
      { resolvePetShopContext: jest.fn().mockResolvedValue(context) } as any,
      {} as any,
    );

    const result = await service.listAppointments(user(), 'pet-1');

    expect(result).toMatchObject({
      page: 1,
      pageSize: 100,
      total: 1,
      totalPages: 1,
      items: [
        expect.objectContaining({
          id: 'agenda-1',
          petId: 'pet-1',
          status: AgendaPetStatus.completed,
        }),
      ],
    });
    expect((result as any).appointments).toBeUndefined();
    expect(prisma.agendaPet.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: 'tenant-pet',
          branchId: 'branch-pet',
          petId: 'pet-1',
          deletedAt: null,
        },
      }),
    );
  });
});
