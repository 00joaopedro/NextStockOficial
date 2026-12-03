import { ConflictException, Injectable } from '@nestjs/common';
import { AuditContextKind, AuditOutcome, Prisma, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContextService } from '../tenancy/tenant-context.service';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import {
  PixSettingsRevisionDto,
  UpdatePixSettingsDto,
} from './dto/update-pix-settings.dto';
import { normalizePixKey, normalizePixReceiver } from './pix-key';

const auditKinds = {
  normal: AuditContextKind.NORMAL,
  'dev-workspace': AuditContextKind.DEV_WORKSPACE,
  'dev-support': AuditContextKind.DEV_SUPPORT,
};

const changedMessage =
  'A chave Pix foi alterada. Atualize os dados antes de tentar novamente.';

@Injectable()
export class ProfilePixService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditOutboxService,
  ) {}

  private context(
    user: AuthenticatedUser | undefined,
    branchId: string | undefined,
    mode: string | undefined,
    writable: boolean,
  ) {
    return this.tenantContext.resolve(user, {
      selectedBranchId: branchId,
      requireBranch: true,
      writable,
      allowedRoles: [Role.Admin],
      allowDevSupport: mode?.trim().toLowerCase() === 'support',
    });
  }

  async get(
    user: AuthenticatedUser | undefined,
    branchId?: string,
    mode?: string,
  ) {
    const context = await this.context(user, branchId, mode, false);
    const pix = await this.prisma.branchPixSettings.findFirst({
      where: { tenantId: context.tenantId, branchId: context.branchId! },
      select: {
        keyType: true,
        key: true,
        receiverName: true,
        receiverCity: true,
        revision: true,
      },
    });
    const pendingPixOrders = await this.prisma.order.count({
      where: {
        tenantId: context.tenantId,
        branchId: context.branchId!,
        source: 'storefront_guest',
        paymentMethod: 'pix',
        deletedAt: null,
        OR: [
          {
            status: { in: ['pending', 'preparing'] },
            reservationExpiresAt: { gt: new Date() },
          },
          { status: 'delivered', sale: { is: null } },
        ],
      },
    });
    return { ok: true, pix, pendingPixOrders };
  }

  async save(
    user: AuthenticatedUser | undefined,
    dto: UpdatePixSettingsDto,
    branchId?: string,
    mode?: string,
  ) {
    const context = await this.context(user, branchId, mode, true);
    const scope = { tenantId: context.tenantId, branchId: context.branchId! };
    const pix = {
      keyType: dto.keyType,
      key: normalizePixKey(dto.keyType, dto.key),
      receiverName: normalizePixReceiver(dto.receiverName, 25),
      receiverCity: normalizePixReceiver(dto.receiverCity, 15),
      revision: randomUUID(),
    };
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${scope.tenantId + ':' + scope.branchId}, 0))`;
        if (dto.revision) {
          const result = await tx.branchPixSettings.updateMany({
            where: { ...scope, revision: dto.revision },
            data: pix,
          });
          if (result.count !== 1) throw new ConflictException(changedMessage);
        } else {
          await tx.branchPixSettings.create({ data: { ...scope, ...pix } });
        }
        await this.audit.enqueue(tx, {
          ...scope,
          operationId: `profile-pix:${pix.revision}`,
          actorProfileId: context.userId,
          actorRole: context.role,
          contextKind: auditKinds[context.contextKind],
          targetType: 'BranchPixSettings',
          targetId: scope.branchId,
          eventType: 'profile.pix.changed',
          action: dto.revision ? 'update' : 'create',
          outcome: AuditOutcome.SUCCESS,
          metadata: { keyType: dto.keyType },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(changedMessage);
      }
      throw error;
    }
    return { ok: true, pix };
  }

  async remove(
    user: AuthenticatedUser | undefined,
    dto: PixSettingsRevisionDto,
    branchId?: string,
    mode?: string,
  ) {
    const context = await this.context(user, branchId, mode, true);
    const revision = dto.revision;
    if (!revision) throw new ConflictException(changedMessage);
    const scope = { tenantId: context.tenantId, branchId: context.branchId! };
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${scope.tenantId + ':' + scope.branchId}, 0))`;
      const result = await tx.branchPixSettings.deleteMany({
        where: { ...scope, revision },
      });
      if (result.count !== 1) throw new ConflictException(changedMessage);
      await this.audit.enqueue(tx, {
        ...scope,
        operationId: `profile-pix-delete:${revision}`,
        actorProfileId: context.userId,
        actorRole: context.role,
        contextKind: auditKinds[context.contextKind],
        targetType: 'BranchPixSettings',
        targetId: scope.branchId,
        eventType: 'profile.pix.deleted',
        action: 'delete',
        outcome: AuditOutcome.SUCCESS,
      });
    });
    return { ok: true, pix: null };
  }
}
