import { createHash, randomUUID } from 'node:crypto';
import { measureProductStage } from '../observability/product-diagnostic';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PetPhoto, Prisma } from '@prisma/client';
import {
  agendaPetListInclude,
  agendaPetListOrderBy,
  formatAgendaPetList,
} from '../agenda-pet/agenda-pet.formatter';
import { PrismaService } from '../prisma/prisma.service';
import { SupabaseStorageService } from '../storage/supabase-storage.service';
import { UsageService } from '../usage/usage.service';
import { PetClientsService } from '../pet-clients/pet-clients.service';
import { CreatePetDto } from './dto/create-pet.dto';
import { UpdatePetDto } from './dto/update-pet.dto';

type UploadFile = {
  originalname?: string;
  mimetype?: string;
  size?: number;
  buffer?: Buffer;
};

type PhotoResult = { key: string; photo?: PetPhoto; error?: string };
type PendingPhoto = { key: string; file: UploadFile };

const PHOTO_LIMIT = 3;
const UPLOAD_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class PetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly petClientsService: PetClientsService,
    private readonly storage: SupabaseStorageService,
    @Optional() private readonly usageService?: UsageService,
  ) {}

  async listByClient(
    user: AuthenticatedUser | undefined,
    clientId: string,
    selectedBranchId?: string,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      false,
    );
    await this.assertClient(context.tenantId, context.branchId, clientId);

    const pets = await this.prisma.pet.findMany({
      where: {
        tenantId: context.tenantId,
        branchId: context.branchId,
        clientId,
        deletedAt: null,
      },
      include: {
        photos: {
          where: {
            tenantId: context.tenantId,
            branchId: context.branchId,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    await this.recordUsage(user, 'pets_list', 1, 0, { clientId, count: pets.length });

    return {
      ok: true,
      pets: await Promise.all(pets.map((pet) => this.formatPet(pet))),
    };
  }

  async create(
    user: AuthenticatedUser | undefined,
    clientId: string,
    dto: CreatePetDto,
    selectedBranchId?: string,
  ) {
    const context = await measureProductStage('petContext', () =>
      this.petClientsService.resolvePetShopContext(
        user,
        selectedBranchId,
        true,
      ),
    );
    await measureProductStage('petClientLookup', () =>
      this.assertClient(context.tenantId, context.branchId, clientId),
    );

    const pet = await measureProductStage('petWrite', () =>
      this.prisma.pet.create({
        data: {
          tenantId: context.tenantId,
          branchId: context.branchId,
          clientId,
          ...this.buildCreateData(dto),
        },
      }),
    );

    void this.recordUsage(user, 'pet_create', 0, 1, {
      clientId,
      petId: pet.id,
    }).catch(() => undefined);

    return {
      ok: true,
      pet: await this.formatPet({ ...pet, photos: [] }),
    };
  }

  async findOne(
    user: AuthenticatedUser | undefined,
    id: string,
    selectedBranchId?: string,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      false,
    );
    const pet = await this.assertPet(context.tenantId, context.branchId, id, true);

    return {
      ok: true,
      pet: await this.formatPet(pet),
    };
  }

  async update(
    user: AuthenticatedUser | undefined,
    id: string,
    dto: UpdatePetDto,
    selectedBranchId?: string,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      true,
    );
    await this.assertPet(context.tenantId, context.branchId, id, false);

    const pet = await this.prisma.pet.update({
      where: { id, tenantId: context.tenantId, branchId: context.branchId },
      data: this.buildUpdateData(dto),
      include: {
        photos: {
          where: {
            tenantId: context.tenantId,
            branchId: context.branchId,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    await this.recordUsage(user, 'pet_update', 0, 1, { petId: id });

    return {
      ok: true,
      pet: await this.formatPet(pet),
    };
  }

  async remove(
    user: AuthenticatedUser | undefined,
    id: string,
    selectedBranchId?: string,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      true,
    );
    await this.assertPet(context.tenantId, context.branchId, id, false);

    await this.prisma.pet.update({
      where: { id, tenantId: context.tenantId, branchId: context.branchId },
      data: { deletedAt: new Date() },
    });

    await this.recordUsage(user, 'pet_delete', 0, 1, { petId: id });

    return { ok: true };
  }

  async listPhotos(
    user: AuthenticatedUser | undefined,
    id: string,
    selectedBranchId?: string,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      false,
    );
    await this.assertPet(context.tenantId, context.branchId, id, false);

    const photos = await this.prisma.petPhoto.findMany({
      where: { tenantId: context.tenantId, branchId: context.branchId, petId: id },
      orderBy: { createdAt: 'asc' },
    });

    return { ok: true, photos: await this.formatPhotos(photos) };
  }

  async addPhoto(
    user: AuthenticatedUser | undefined,
    id: string,
    file: UploadFile,
    selectedBranchId?: string,
  ) {
    const batch = await this.addPhotosBatch(
      user,
      id,
      [{ key: randomUUID(), file }],
      selectedBranchId,
      true,
    );
    const result = batch.results[0];
    if (!result.photo) {
      throw new BadRequestException(
        'É permitido adicionar no máximo 3 fotos por animal.',
      );
    }
    return { ok: true, photo: result.photo };
  }

  async addPhotosBatch(
    user: AuthenticatedUser | undefined,
    id: string,
    files: PendingPhoto[],
    selectedBranchId?: string,
    singleUpload = false,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      true,
    );
    const entries = files.map(({ key, file }) => ({
      key: key.toLowerCase(),
      file,
    }));
    if (
      !entries.length ||
      entries.length > PHOTO_LIMIT ||
      new Set(entries.map((entry) => entry.key)).size !== entries.length ||
      entries.some(
        (entry) => !UPLOAD_KEY.test(entry.key) || !entry.file.buffer?.length,
      )
    ) {
      throw new BadRequestException(
        'Envie de uma a três fotos com identificadores únicos.',
      );
    }

    const { tenantId, branchId } = context;
    const scope = { tenantId, branchId, petId: id };
    const pet = await measureProductStage('petPhotoLookup', () =>
      this.prisma.pet.findFirst({
        where: { id, tenantId, branchId, deletedAt: null },
        select: { photos: { where: { tenantId, branchId } } },
      }),
    );
    if (!pet) throw new NotFoundException('Animal nao encontrado.');
    const results: PhotoResult[] = [];
    const staged: Array<{
      key: string;
      hash: string;
      uploaded: Awaited<ReturnType<SupabaseStorageService['uploadPetPhoto']>>;
    }> = [];

    for (const { key, file } of entries) {
      const hash = createHash('sha256').update(file.buffer!).digest('hex');
      const previous = pet.photos.find((photo) => photo.uploadKey === key);
      if (previous) {
        results.push(this.replayPhoto(key, hash, previous));
        continue;
      }
      if (pet.photos.length + staged.length >= PHOTO_LIMIT) {
        results.push({ key, error: 'PET_PHOTO_LIMIT' });
        continue;
      }
      try {
        const uploaded = await measureProductStage('petPhotoStorage', () =>
          this.storage.uploadPetPhoto({
            tenantId,
            branchId: branchId!,
            petId: id,
            ownerProfileId: user?.id,
            file,
          }),
        );
        staged.push({ key, hash, uploaded });
      } catch (error) {
        if (singleUpload) throw error;
        results.push({ key, error: 'PET_PHOTO_UPLOAD_FAILED' });
      }
    }

    if (staged.length) {
      const removeStaged = (entries: typeof staged) =>
        Promise.allSettled(
          entries.map(({ uploaded }) =>
            this.storage.removePetPhotoVariants(
              uploaded.storagePath,
              uploaded.mediumPath,
              uploaded.thumbnailPath,
            ),
          ),
        );
      let committed: PhotoResult[];
      try {
        committed = await measureProductStage('petPhotoCommit', () =>
          this.prisma.$transaction(
            async (tx) => {
              const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM pets WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid
              AND branch_id = ${branchId}::uuid AND deleted_at IS NULL FOR UPDATE
          `;
              if (!locked.length)
                throw new NotFoundException('Animal nao encontrado.');
              const existing = await tx.petPhoto.findMany({ where: scope });
              const output: PhotoResult[] = [];
              const inserts: Prisma.PetPhotoCreateManyInput[] = [];
              for (const { key, hash, uploaded } of staged) {
                const previous = existing.find(
                  (photo) => photo.uploadKey === key,
                );
                if (previous)
                  output.push(this.replayPhoto(key, hash, previous));
                else if (existing.length + inserts.length >= PHOTO_LIMIT)
                  output.push({ key, error: 'PET_PHOTO_LIMIT' });
                else
                  inserts.push({
                    ...scope,
                    ...uploaded,
                    uploadKey: key,
                    uploadHash: hash,
                  });
              }
              if (inserts.length) {
                const saved = await tx.petPhoto.createManyAndReturn({
                  data: inserts,
                });
                output.push(
                  ...saved.map((photo) => ({ key: photo.uploadKey!, photo })),
                );
              }
              return output;
            },
            { timeout: 20000 },
          ),
        );
      } catch (error) {
        await removeStaged(staged);
        throw error;
      }
      const saved = staged.filter((entry) =>
        committed.some(
          (result) =>
            result.key === entry.key &&
            result.photo?.storagePath === entry.uploaded.storagePath,
        ),
      );
      await removeStaged(staged.filter((entry) => !saved.includes(entry)));
      results.push(...committed);
      if (saved.length)
        void this.recordUsage(user, 'pet_photo_upload', 0, saved.length, {
          petId: id,
          imageCount: saved.length,
        }).catch(() => undefined);
    }

    const formatted = await this.formatPhotos(
      results.flatMap((result) => (result.photo ? [result.photo] : [])),
    );
    return {
      ok: true,
      results: entries.map(({ key }) => {
        const result = results.find((item) => item.key === key)!;
        return result.photo
          ? {
              key,
              photo: formatted.find((photo) => photo.id === result.photo?.id),
            }
          : result;
      }),
    };
  }

  private replayPhoto(key: string, hash: string, photo: PetPhoto): PhotoResult {
    return photo.uploadHash === hash
      ? { key, photo }
      : { key, error: 'PET_PHOTO_KEY_CONFLICT' };
  }
  async removePhoto(
    user: AuthenticatedUser | undefined,
    id: string,
    photoId: string,
    selectedBranchId?: string,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      true,
    );
    await this.assertPet(context.tenantId, context.branchId, id, false);

    const photo = await this.prisma.petPhoto.findFirst({
      where: {
        id: photoId,
        petId: id,
        tenantId: context.tenantId,
        branchId: context.branchId,
      },
    });

    if (!photo) {
      throw new NotFoundException('Foto do animal nao encontrada.');
    }

    await this.storage.removePetPhotoVariants(
      photo.storagePath,
      photo.mediumPath,
      photo.thumbnailPath,
    );
    await this.prisma.petPhoto.delete({
      where: {
        id: photo.id,
        tenantId: context.tenantId,
        branchId: context.branchId,
      },
    });

    return { ok: true };
  }

  async listAppointments(
    user: AuthenticatedUser | undefined,
    id: string,
    selectedBranchId?: string,
  ) {
    const context = await this.petClientsService.resolvePetShopContext(
      user,
      selectedBranchId,
      false,
    );
    await this.assertPet(context.tenantId, context.branchId, id, false);

    const appointments = await this.prisma.agendaPet.findMany({
      where: {
        tenantId: context.tenantId,
        branchId: context.branchId,
        petId: id,
        deletedAt: null,
      },
      include: agendaPetListInclude,
      orderBy: agendaPetListOrderBy,
      take: 100,
    });

    return formatAgendaPetList(appointments, {
      page: 1,
      pageSize: 100,
      total: appointments.length,
    });
  }

  private async assertClient(
    tenantId: string,
    branchId: string | null,
    clientId: string,
  ) {
    const client = await this.prisma.petClient.findFirst({
      where: { id: clientId, tenantId, branchId, deletedAt: null },
      select: { id: true },
    });

    if (!client) {
      throw new NotFoundException('Cliente Pet nao encontrado.');
    }
  }

  private async assertPet(
    tenantId: string,
    branchId: string | null,
    id: string,
    includePhotos: boolean,
  ) {
    const pet = await this.prisma.pet.findFirst({
      where: { id, tenantId, branchId, deletedAt: null },
      include: includePhotos
        ? {
            photos: {
              where: { tenantId, branchId },
              orderBy: { createdAt: 'asc' },
            },
          }
        : undefined,
    });

    if (!pet) {
      throw new NotFoundException('Animal nao encontrado.');
    }

    return pet;
  }

  private buildCreateData(dto: CreatePetDto) {
    const name = dto.name?.trim();

    if (!name) {
      throw new BadRequestException('Nome do animal e obrigatorio.');
    }

    return {
      name,
      species: clean(dto.species) ?? 'dog',
      breed: clean(dto.breed),
      birthDate: dto.birthDate ? new Date(dto.birthDate) : null,
      ageText: clean(dto.ageText),
      weight: clean(dto.weight),
      height: clean(dto.height),
      width: clean(dto.width),
      length: clean(dto.length),
      foodPerDay: clean(dto.foodPerDay),
      description: clean(dto.description),
      vaccinesTaken: clean(dto.vaccinesTaken),
      vaccinesPending: clean(dto.vaccinesPending),
    };
  }

  private buildUpdateData(dto: UpdatePetDto): Prisma.PetUncheckedUpdateInput {
    const data: Prisma.PetUncheckedUpdateInput = {};

    if (dto.name !== undefined) data.name = required(dto.name, 'Nome do animal');
    if (dto.species !== undefined) data.species = clean(dto.species) ?? 'dog';
    if (dto.breed !== undefined) data.breed = clean(dto.breed);
    if (dto.birthDate !== undefined) {
      data.birthDate = dto.birthDate ? new Date(dto.birthDate) : null;
    }
    if (dto.ageText !== undefined) data.ageText = clean(dto.ageText);
    if (dto.weight !== undefined) data.weight = clean(dto.weight);
    if (dto.height !== undefined) data.height = clean(dto.height);
    if (dto.width !== undefined) data.width = clean(dto.width);
    if (dto.length !== undefined) data.length = clean(dto.length);
    if (dto.foodPerDay !== undefined) data.foodPerDay = clean(dto.foodPerDay);
    if (dto.description !== undefined) data.description = clean(dto.description);
    if (dto.vaccinesTaken !== undefined) data.vaccinesTaken = clean(dto.vaccinesTaken);
    if (dto.vaccinesPending !== undefined) data.vaccinesPending = clean(dto.vaccinesPending);

    return data;
  }

  private async formatPhotos(photos: any[]) {
    const paths = photos.flatMap((photo) => [
      photo.thumbnailPath,
      photo.mediumPath,
      photo.storagePath,
    ]);
    const urls =
      typeof this.storage.getPetPhotoUrls === 'function'
        ? await this.storage.getPetPhotoUrls(paths)
        : new Map<string, string>();

    return photos.map((photo) => {
      const renderPath = photo.mediumPath || photo.storagePath;
      const thumbnailPath = photo.thumbnailPath || renderPath;
      const fileUrl =
        urls.get(renderPath) || photo.mediumUrl || photo.fileUrl || null;
      const thumbnailUrl =
        urls.get(thumbnailPath) || photo.thumbnailUrl || fileUrl;

      return {
        ...photo,
        uploadKey: undefined,
        uploadHash: undefined,
        fileUrl,
        mediumUrl: fileUrl,
        thumbnailUrl,
      };
    });
  }

  private async formatPet(pet: any) {
    return {
      id: pet.id,
      tenantId: pet.tenantId,
      branchId: pet.branchId,
      clientId: pet.clientId,
      name: pet.name,
      species: pet.species,
      breed: pet.breed,
      birthDate: pet.birthDate,
      ageText: pet.ageText,
      weight: pet.weight,
      height: pet.height,
      width: pet.width,
      length: pet.length,
      foodPerDay: pet.foodPerDay,
      description: pet.description,
      vaccinesTaken: pet.vaccinesTaken,
      vaccinesPending: pet.vaccinesPending,
      photos: await this.formatPhotos(pet.photos ?? []),
      createdAt: pet.createdAt,
      updatedAt: pet.updatedAt,
    };
  }

  private async recordUsage(
    user: AuthenticatedUser | undefined,
    eventType: string,
    dbReadCount: number,
    dbWriteCount: number,
    metadata?: Record<string, unknown>,
  ) {
    await this.usageService?.record({
      user,
      eventType,
      dbReadCount,
      dbWriteCount,
      metadata,
    });
  }
}

function clean(value?: string | null) {
  const cleaned = value?.trim();
  return cleaned ? cleaned : null;
}

function required(value: string, label: string) {
  const cleaned = value?.trim();

  if (!cleaned) {
    throw new BadRequestException(`${label} e obrigatorio.`);
  }

  return cleaned;
}
