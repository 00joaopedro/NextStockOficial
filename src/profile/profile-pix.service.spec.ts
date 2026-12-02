import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PixKeyType, Prisma, Role } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ProfilePixService } from './profile-pix.service';
import { UpdatePixSettingsDto } from './dto/update-pix-settings.dto';
import { normalizePixKey } from './pix-key';

const user = { id: 'user-a' } as AuthenticatedUser;
const context = {
  tenantId: 'tenant-a',
  branchId: 'branch-a',
  userId: 'user-a',
  role: Role.Admin,
};
const input: UpdatePixSettingsDto = {
  keyType: PixKeyType.EMAIL,
  key: ' Loja@Example.com ',
  receiverName: 'João da Silva',
  receiverCity: 'Belém',
};
const revision = '13b08cc8-0dfb-44ef-b623-f36066e80913';

function setup() {
  const settings = {
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const tx = { branchPixSettings: settings, $queryRaw: jest.fn() };
  const prisma = {
    order: { count: jest.fn().mockResolvedValue(0) },
    branchPixSettings: settings,
    $transaction: jest.fn((fn) => fn(tx)),
  };
  const resolver = { resolve: jest.fn().mockResolvedValue(context) };
  const audit = { enqueue: jest.fn() };
  const service = new ProfilePixService(
    prisma as any,
    resolver as any,
    audit as any,
  );
  return { service, prisma, settings, resolver, audit, tx };
}

describe('Profile Pix settings', () => {
  it('normaliza os cinco tipos de chave e rejeita documentos inválidos', () => {
    expect(normalizePixKey(PixKeyType.CPF, '529.982.247-25')).toBe(
      '52998224725',
    );
    expect(normalizePixKey(PixKeyType.CNPJ, '04.252.011/0001-10')).toBe(
      '04252011000110',
    );
    expect(normalizePixKey(PixKeyType.EMAIL, 'LOJA@example.com')).toBe(
      'loja@example.com',
    );
    expect(normalizePixKey(PixKeyType.PHONE, '+55 (11) 99999-9999')).toBe(
      '+5511999999999',
    );
    expect(normalizePixKey(PixKeyType.RANDOM, revision.toUpperCase())).toBe(
      revision,
    );
    for (const [type, key] of [
      [PixKeyType.CPF, '11111111111'],
      [PixKeyType.CPF, '52998224724'],
      [PixKeyType.CNPJ, '04252011000111'],
      [PixKeyType.PHONE, '11999999999'],
      [PixKeyType.EMAIL, 'invalid'],
      [PixKeyType.RANDOM, 'not-a-uuid'],
    ] as const) {
      expect(() => normalizePixKey(type, key)).toThrow(BadRequestException);
    }
  });

  it('valida o corpo e rejeita campos de escopo fornecidos pelo cliente', async () => {
    const dto = plainToInstance(UpdatePixSettingsDto, {
      ...input,
      keyType: 'OTHER',
      key: '',
      revision: 'bad',
      tenantId: 'other',
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['keyType', 'key', 'revision', 'tenantId']),
    );
  });

  it('lê somente a configuração da filial autorizada', async () => {
    const { service, settings, resolver } = setup();
    await expect(service.get(user, 'branch-a')).resolves.toEqual({
      ok: true,
      pix: null,
      pendingPixOrders: 0,
    });
    expect(resolver.resolve).toHaveBeenCalledWith(user, {
      selectedBranchId: 'branch-a',
      requireBranch: true,
      writable: false,
      allowedRoles: [Role.Admin],
      allowDevSupport: false,
    });
    expect(settings.findFirst.mock.calls[0][0].where).toEqual({
      tenantId: 'tenant-a',
      branchId: 'branch-a',
    });
  });

  it('cria uma configuração e audita na mesma transação sem expor a chave', async () => {
    const { service, settings, audit, tx } = setup();
    const result = await service.save(user, input, 'branch-a', 'support');
    expect(settings.create).toHaveBeenCalledWith({
      data: {
        tenantId: 'tenant-a',
        branchId: 'branch-a',
        ...result.pix,
      },
    });
    expect(result.pix).toMatchObject({
      key: 'loja@example.com',
      receiverName: 'JOAO DA SILVA',
      receiverCity: 'BELEM',
    });
    expect(audit.enqueue).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorProfileId: user.id,
        tenantId: 'tenant-a',
        branchId: 'branch-a',
        action: 'create',
      }),
    );
    expect(JSON.stringify(audit.enqueue.mock.calls)).not.toContain(
      'loja@example.com',
    );
  });

  it('traduz criação concorrente em conflito e exige atualização dos dados', async () => {
    const { service, settings, audit } = setup();
    settings.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(service.save(user, input)).rejects.toThrow(ConflictException);
    expect(audit.enqueue).not.toHaveBeenCalled();
  });

  it('edita usando a revisão atual e bloqueia uma revisão desatualizada', async () => {
    const { service, settings } = setup();
    const result = await service.save(user, { ...input, revision });
    expect(result.pix.revision).not.toBe(revision);
    expect(settings.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', branchId: 'branch-a', revision },
      data: result.pix,
    });
    settings.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.save(user, { ...input, revision })).rejects.toThrow(
      ConflictException,
    );
  });

  it('exclui somente a revisão solicitada e registra a exclusão', async () => {
    const { service, settings, audit } = setup();
    await expect(service.remove(user, { revision })).resolves.toEqual({
      ok: true,
      pix: null,
    });
    expect(settings.deleteMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', branchId: 'branch-a', revision },
    });
    expect(audit.enqueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'delete' }),
    );
    settings.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.remove(user, { revision })).rejects.toThrow(
      ConflictException,
    );
    await expect(service.remove(user, {})).rejects.toThrow(ConflictException);
  });

  it('bloqueia leitura e escrita quando o contexto nega acesso ou modo visualização', async () => {
    const { service, resolver, settings } = setup();
    resolver.resolve.mockRejectedValue(new ForbiddenException());
    await expect(service.get(user)).rejects.toThrow(ForbiddenException);
    await expect(service.save(user, input)).rejects.toThrow(ForbiddenException);
    await expect(service.remove(user, { revision })).rejects.toThrow(
      ForbiddenException,
    );
    expect(settings.findFirst).not.toHaveBeenCalled();
    expect(settings.create).not.toHaveBeenCalled();
    expect(settings.deleteMany).not.toHaveBeenCalled();
  });

  it('exige contexto de escrita para alterações e não grava recebedor inválido', async () => {
    const { service, resolver, settings } = setup();
    await expect(
      service.save(user, { ...input, receiverName: '<script>' }),
    ).rejects.toThrow(BadRequestException);
    expect(settings.create).not.toHaveBeenCalled();
    expect(resolver.resolve).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        writable: true,
        requireBranch: true,
        allowedRoles: [Role.Admin],
      }),
    );
  });

  it('propaga falha de auditoria para abortar a transação de alteração', async () => {
    const { service, audit } = setup();
    audit.enqueue.mockRejectedValue(new Error('audit unavailable'));
    await expect(service.save(user, input)).rejects.toThrow(
      'audit unavailable',
    );
  });
});
