/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AuditOutcome,
  AuditSeverity,
  FulfillmentType,
  OrderPaymentMethod,
  OrderSource,
  OrderStatus,
  Prisma,
  Role,
  StorefrontStatus,
  SystemMode,
} from '@prisma/client';
import { storefrontAvailability } from './storefront-availability';
import { storefrontRuntime } from '../config/storefront-runtime';
import { brandKey, catalogBrands } from './storefront-filters';
import { publicStorefrontUrl } from './storefront-url';
import { buildPixPayload } from './pix-payload';
import { createHash, createHmac, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContextService } from '../tenancy/tenant-context.service';
import { BillingEntitlementService } from '../billing/billing-entitlement.service';
import { SupabaseStorageService } from '../storage/supabase-storage.service';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import {
  CreateGuestOrderDto,
  PublicProductsQueryDto,
} from './dto/storefront-public.dto';
import {
  UpdateStorefrontProductDto,
  UpsertStorefrontDto,
} from './dto/storefront-admin.dto';
import { assertPublicSlug, normalizePublicSlug } from './storefront-slug';
import {
  normalizeStorefrontPhone,
  storefrontOrderLimitLockKey,
  STOREFRONT_ACTIVE_ORDER_LIMIT,
  STOREFRONT_ACTIVE_ORDER_WINDOW_DAYS,
} from './storefront-order-limit';

type RequestMeta = { ip?: string; userAgent?: string; requestId?: string };
const PUBLIC_NOT_FOUND = 'Loja nao encontrada.';
const ACTIVE_ORDER_STATUSES = [
  OrderStatus.pending,
  OrderStatus.preparing,
  OrderStatus.paid,
];

@Injectable()
export class StorefrontService {
  private readonly logger = new Logger(StorefrontService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly billing: BillingEntitlementService,
    private readonly storage: SupabaseStorageService,
    private readonly auditOutbox: AuditOutboxService,
  ) {}

  async getAdmin(user: AuthenticatedUser | undefined, branchId?: string) {
    const context = await this.adminContext(user, branchId, false);
    const storefront = await this.prisma.storefront.findUnique({
      where: { branchId: context.branchId! },
      include: {
        tenant: { select: { mode: true } },
        branch: { select: { isActive: true } },
      },
    });
    const entitlement = storefront
      ? await this.billing.forTenantAccess(context.tenantId)
      : null;
    const publicAvailability = storefrontAvailability(storefront, entitlement);
    const aliases =
      storefront && storefront.status !== StorefrontStatus.archived
        ? await this.prisma.storefrontSlugRedirect.findMany({
            where: { storefrontId: storefront.id },
            select: { oldSlug: true },
          })
        : [];
    return {
      ok: true,
      storefront:
        storefront?.status === StorefrontStatus.archived ? null : storefront,
      publicAvailability,
      runtime: storefrontRuntime(),
      publicUrl:
        storefront && storefront.status !== StorefrontStatus.archived
          ? publicStorefrontUrl(storefront.publicSlug)
          : null,
      aliases,
    };
  }

  async upsertAdmin(
    user: AuthenticatedUser | undefined,
    dto: UpsertStorefrontDto,
    selectedBranchId?: string,
  ) {
    const context = await this.adminContext(user, selectedBranchId, true);
    if (dto.branchId !== context.branchId)
      throw new ForbiddenException('A filial deve ser a filial autenticada.');
    const slug = normalizePublicSlug(dto.publicSlug || dto.publicName || '');
    if (!assertPublicSlug(slug))
      throw new BadRequestException(
        'Informe um endereço de 3 a 63 caracteres com letras ou números. Esse nome pode estar reservado.',
      );
    if (!dto.pickupEnabled && !dto.deliveryEnabled)
      throw new BadRequestException('Habilite retirada ou entrega.');
    if (dto.status === StorefrontStatus.active && !dto.orderingEnabled)
      throw new BadRequestException('Uma vitrine ativa deve aceitar pedidos.');
    try {
      const storefront = await this.prisma.$transaction(async (tx) => {
        // Serialize namespace changes across primary links and aliases.
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(836529841::bigint)`;
        const existing = await tx.storefront.findUnique({
          where: { branchId: context.branchId! },
        });
        const alias = await tx.storefrontSlugRedirect.findUnique({
          where: { oldSlug: slug },
        });
        if (alias && alias.storefrontId !== existing?.id)
          throw new ConflictException(
            'Este endereço pertence a outra loja. Escolha outro nome.',
          );
        if (
          existing &&
          existing.status !== StorefrontStatus.archived &&
          existing.publicSlug !== slug
        ) {
          await tx.storefrontSlugRedirect.upsert({
            where: { oldSlug: existing.publicSlug },
            create: {
              storefrontId: existing.id,
              oldSlug: existing.publicSlug,
              expiresAt: null,
            },
            update: {
              storefrontId: existing.id,
              expiresAt: null,
            },
          });
        }
        return tx.storefront.upsert({
          where: { branchId: context.branchId! },
          create: {
            tenantId: context.tenantId,
            branchId: context.branchId!,
            publicSlug: slug,
            publicName: dto.publicName.trim(),
            titleColor: dto.titleColor?.toLowerCase(),
            publicDescription: clean(dto.publicDescription),
            status: dto.status,
            orderingEnabled: dto.orderingEnabled,
            pickupEnabled: dto.pickupEnabled,
            deliveryEnabled: dto.deliveryEnabled,
            publishedAt:
              dto.status === StorefrontStatus.active ? new Date() : null,
          },
          update: {
            publicSlug: slug,
            publicName: dto.publicName.trim(),
            titleColor: dto.titleColor?.toLowerCase(),
            publicDescription: clean(dto.publicDescription),
            status: dto.status,
            orderingEnabled: dto.orderingEnabled,
            pickupEnabled: dto.pickupEnabled,
            deliveryEnabled: dto.deliveryEnabled,
            publishedAt:
              dto.status === StorefrontStatus.active
                ? (existing?.publishedAt ?? new Date())
                : null,
          },
        });
      });
      const result = await this.getAdmin(user, selectedBranchId);
      return { ...result, storefront };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException(
          'Este endereço já está em uso. Escolha outro nome.',
        );
      throw error;
    }
  }

  async deleteAlias(
    user: AuthenticatedUser | undefined,
    alias: string,
    selectedBranchId?: string,
  ) {
    const context = await this.adminContext(user, selectedBranchId, true);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(836529841::bigint)`;
      const store = await tx.storefront.findUnique({
        where: { branchId: context.branchId! },
      });
      if (store)
        await tx.storefrontSlugRedirect.deleteMany({
          where: {
            storefrontId: store.id,
            oldSlug: normalizePublicSlug(alias),
          },
        });
    });
    return { ok: true };
  }
  async deletePublicLink(
    user: AuthenticatedUser | undefined,
    selectedBranchId?: string,
  ) {
    const context = await this.adminContext(user, selectedBranchId, true);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(836529841::bigint)`;
      const store = await tx.storefront.findUnique({
        where: { branchId: context.branchId! },
      });
      if (!store || store.status === StorefrontStatus.archived) return;
      await tx.storefrontSlugRedirect.deleteMany({
        where: { storefrontId: store.id },
      });
      await tx.storefront.update({
        where: { id: store.id },
        data: { status: StorefrontStatus.archived, orderingEnabled: false },
      });
      await this.auditOutbox.enqueue(tx, {
        operationId: `storefront:delete:${store.id}:${Date.now()}`,
        eventType: 'storefront.link_deleted',
        action: 'delete_public_link',
        outcome: AuditOutcome.SUCCESS,
        tenantId: context.tenantId,
        branchId: context.branchId!,
        targetType: 'storefront',
        targetId: store.id,
      });
    });
    return { ok: true };
  }

  async listAdminProducts(
    user: AuthenticatedUser | undefined,
    selectedBranchId?: string,
  ) {
    const context = await this.adminContext(user, selectedBranchId, false);
    const storefront = await this.prisma.storefront.findUnique({
      where: { branchId: context.branchId! },
    });
    if (!storefront)
      throw new NotFoundException('Configure a vitrine desta filial primeiro.');
    const products = await this.prisma.product.findMany({
      where: { tenantId: context.tenantId, branchId: context.branchId! },
      select: {
        id: true,
        name: true,
        salePriceCents: true,
        quantity: true,
        unit: true,
        category: true,
        storefrontListings: { where: { storefrontId: storefront.id } },
      },
      orderBy: { name: 'asc' },
      take: 500,
    });
    return { ok: true, products };
  }

  async updateAdminProduct(
    user: AuthenticatedUser | undefined,
    dto: UpdateStorefrontProductDto,
    selectedBranchId?: string,
  ) {
    const context = await this.adminContext(user, selectedBranchId, true);
    const storefront = await this.prisma.storefront.findUnique({
      where: { branchId: context.branchId! },
    });
    if (!storefront)
      throw new NotFoundException('Configure a vitrine desta filial primeiro.');
    const product = await this.prisma.product.findFirst({
      where: {
        id: dto.productId,
        tenantId: context.tenantId,
        branchId: context.branchId!,
      },
      select: { id: true, unit: true },
    });
    if (!product)
      throw new NotFoundException('Produto nao encontrado nesta filial.');
    const slug = normalizePublicSlug(dto.publicSlug || dto.publicName || '');
    if (!assertPublicSlug(slug))
      throw new BadRequestException('Slug de produto invalido ou reservado.');
    if (
      dto.maximumOrderQuantity &&
      dto.maximumOrderQuantity < dto.minimumOrderQuantity
    )
      throw new BadRequestException(
        'Quantidade maxima deve ser maior ou igual a minima.',
      );
    if (isFractionalUnit(product.unit) && dto.isPublished)
      throw new BadRequestException(
        'Produtos fracionados ainda nao podem ser publicados com seguranca.',
      );
    try {
      const listing = await this.prisma.storefrontProduct.upsert({
        where: {
          storefrontId_productId: {
            storefrontId: storefront.id,
            productId: product.id,
          },
        },
        create: {
          storefrontId: storefront.id,
          productId: product.id,
          publicSlug: slug,
          isPublished: dto.isPublished,
          availableForOnlineOrder: dto.availableForOnlineOrder,
          publicName: clean(dto.publicName),
          publicDescription: clean(dto.publicDescription),
          sortOrder: dto.sortOrder,
          minimumOrderQuantity: dto.minimumOrderQuantity,
          maximumOrderQuantity: dto.maximumOrderQuantity,
        },
        update: {
          publicSlug: slug,
          isPublished: dto.isPublished,
          availableForOnlineOrder: dto.availableForOnlineOrder,
          publicName: clean(dto.publicName),
          publicDescription: clean(dto.publicDescription),
          sortOrder: dto.sortOrder,
          minimumOrderQuantity: dto.minimumOrderQuantity,
          maximumOrderQuantity: dto.maximumOrderQuantity,
        },
      });
      return { ok: true, listing };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException(
          'Slug de produto ja esta em uso nesta vitrine.',
        );
      throw error;
    }
  }

  async getPublic(slug: string, requestId?: string) {
    const storefront = await this.resolvePublic(slug, false, requestId);
    return { store: this.publicStore(storefront) };
  }

  async listPublicProducts(
    slug: string,
    query: PublicProductsQueryDto,
    requestId?: string,
  ) {
    const storefront = await this.resolvePublic(slug, false, requestId);
    const limit = query.page ? 12 : (query.limit ?? 12);
    const requestedPage = query.page ?? 1;
    const cursor = decodeCursor(query.cursor);
    // Group only brands belonging to this public catalog, independently of
    // page/search/price. Keep all legacy casing/spacing variants in each group.
    const brandRows = await this.prisma.product.groupBy({
      by: ['brand'],
      where: {
        tenantId: storefront.tenantId,
        branchId: storefront.branchId,
        storefrontListings: { some: { storefrontId: storefront.id } },
      },
      orderBy: { brand: 'asc' },
    });
    const brands = catalogBrands(brandRows);
    const selectedBrand = query.brand?.trim() ? brandKey(query.brand) : null;
    const variants = selectedBrand
      ? brands.find((b) => b.value === selectedBrand)?.variants || []
      : null;
    const where: Prisma.StorefrontProductWhereInput = {
      storefrontId: storefront.id,

      product: {
        tenantId: storefront.tenantId,
        branchId: storefront.branchId,
        ...(query.maxPriceCents !== undefined
          ? { salePriceCents: { lte: query.maxPriceCents } }
          : {}),
        ...(variants ? { brand: { in: variants } } : {}),
        ...(query.q
          ? { name: { contains: query.q.trim(), mode: 'insensitive' } }
          : {}),
        ...(query.category
          ? {
              category: {
                equals: query.category.trim(),
                mode: 'insensitive',
              },
            }
          : {}),
      },
    };
    const total = query.page
      ? await this.prisma.storefrontProduct.count({ where })
      : undefined;
    const listings = await this.prisma.storefrontProduct.findMany({
      where,
      select: {
        id: true,
        publicSlug: true,
        publicName: true,
        publicDescription: true,
        availableForOnlineOrder: true,
        minimumOrderQuantity: true,
        maximumOrderQuantity: true,
        product: {
          select: {
            name: true,
            sku: true,
            brand: true,
            weight: true,
            height: true,
            clothingSize: true,
            apparelSize: true,
            description: true,
            salePriceCents: true,
            quantity: true,
            quantityDecimal: true,
            isWeighable: true,
            category: true,
            unit: true,
            images: {
              orderBy: { createdAt: 'desc' },
              take: 3,
              select: {
                thumbnailPath: true,
                mediumPath: true,
                storagePath: true,
              },
            },
          },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      ...(query.page
        ? { skip: (requestedPage - 1) * 12 }
        : cursor
          ? { cursor: { id: cursor }, skip: 1 }
          : {}),
      take: limit + 1,
    });
    const page = listings.slice(0, limit);
    return {
      page: requestedPage,
      pageSize: limit,
      brands: brands.map(({ value, label }) => ({ value, label })),
      total,
      totalPages: total === undefined ? undefined : Math.ceil(total / limit),
      store: this.publicStore(storefront),
      products: await Promise.all(page.map((item) => this.publicProduct(item))),
      nextCursor:
        listings.length > limit ? encodeCursor(page.at(-1)!.id) : null,
    };
  }

  async getPublicProduct(slug: string, productSlug: string) {
    const storefront = await this.resolvePublic(slug);
    const item = await this.prisma.storefrontProduct.findFirst({
      where: {
        storefrontId: storefront.id,
        publicSlug: productSlug,

        product: {
          tenantId: storefront.tenantId,
          branchId: storefront.branchId,
        },
      },
      select: {
        id: true,
        publicSlug: true,
        publicName: true,
        publicDescription: true,
        availableForOnlineOrder: true,
        minimumOrderQuantity: true,
        maximumOrderQuantity: true,
        product: {
          select: {
            name: true,
            sku: true,
            brand: true,
            weight: true,
            height: true,
            clothingSize: true,
            apparelSize: true,
            description: true,
            salePriceCents: true,
            quantity: true,
            quantityDecimal: true,
            isWeighable: true,
            category: true,
            unit: true,
            images: {
              orderBy: { createdAt: 'desc' },
              take: 3,
              select: {
                mediumPath: true,
                storagePath: true,
                thumbnailPath: true,
              },
            },
          },
        },
      },
    });
    if (!item) throw new NotFoundException('Produto nao encontrado.');
    return { product: await this.publicProduct(item) };
  }

  async createGuestOrder(
    slug: string,
    idempotencyKey: string | undefined,
    dto: CreateGuestOrderDto,
    meta: RequestMeta,
  ) {
    if (!storefrontRuntime().orderingEnabled)
      throw new ServiceUnavailableException(
        'Pedidos online estao temporariamente indisponiveis.',
      );
    if (!idempotencyKey || !/^[A-Za-z0-9._~-]{16,128}$/.test(idempotencyKey))
      throw new BadRequestException('Idempotency-Key invalida ou ausente.');
    const storefront = await this.resolvePublic(slug, true);
    await this.expireReservations(storefront.id);
    if (
      dto.fulfillmentType === FulfillmentType.pickup &&
      !storefront.pickupEnabled
    )
      throw new BadRequestException('Retirada indisponivel.');
    if (
      dto.fulfillmentType === FulfillmentType.delivery &&
      !storefront.deliveryEnabled
    )
      throw new BadRequestException('Entrega indisponivel.');
    let phone: string;
    try {
      phone = normalizeStorefrontPhone(dto.customerPhone);
    } catch {
      throw new BadRequestException('Telefone invalido.');
    }
    const normalizedItems = aggregateItems(dto.items);
    const keyHash = this.hashSecret(`${storefront.id}|${idempotencyKey}`);
    const requestHash = createHash('sha256')
      .update(
        stableJson({ ...dto, customerPhone: phone, items: normalizedItems }),
      )
      .digest('hex');
    const trackingToken = this.trackingToken(storefront.id, idempotencyKey);
    const lockKey = storefrontOrderLimitLockKey({
      tenantId: storefront.tenantId,
      storefrontId: storefront.id,
      branchId: storefront.branchId,
      phone,
    });
    try {
      const order = await this.withGuestOrderTransactionRetry(async () =>
        this.prisma.$transaction(
          async (tx) => {
            const waitingSince = Date.now();
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;
            const waitMs = Date.now() - waitingSince;
            const lockRef = createHash('sha256')
              .update(lockKey.toString())
              .digest('hex')
              .slice(0, 12);
            this.logger.debug(
              `RC-015 lock acquired ref=${lockRef} waitMs=${waitMs}`,
            );

            // Idempotency is reloaded only after the customer/storefront lock.
            const existing = await tx.order.findFirst({
              where: {
                storefrontId: storefront.id,
                idempotencyKeyHash: keyHash,
              },
              include: { items: true },
            });
            if (existing) {
              if (existing.idempotencyRequestHash !== requestHash) {
                this.logger.warn(`RC-015 idempotency conflict ref=${lockRef}`);
                throw new ConflictException(
                  'A chave de idempotencia ja foi usada com outro pedido.',
                );
              }
              return existing;
            }

            const operationTime = await this.guestOrderOperationTime(tx);
            const windowStart = new Date(
              operationTime.getTime() -
                STOREFRONT_ACTIVE_ORDER_WINDOW_DAYS * 86400000,
            );
            const activeCount = await tx.order.count({
              where: {
                tenantId: storefront.tenantId,
                branchId: storefront.branchId,
                storefrontId: storefront.id,
                customerPhone: phone,
                source: OrderSource.storefront_guest,
                status: { in: ACTIVE_ORDER_STATUSES },
                deletedAt: null,
              },
            });
            this.logger.debug(
              `RC-015 active count ref=${lockRef} count=${activeCount}`,
            );
            if (activeCount >= STOREFRONT_ACTIVE_ORDER_LIMIT) {
              this.logger.warn(
                `RC-015 active order limit reached ref=${lockRef}`,
              );
              throw new ConflictException(
                'Limite de 3 pedidos ativos atingido para este telefone.',
              );
            }

            const listings = await tx.storefrontProduct.findMany({
              where: {
                storefrontId: storefront.id,
                publicSlug: { in: normalizedItems.map((i) => i.productSlug) },

                product: {
                  tenantId: storefront.tenantId,
                  branchId: storefront.branchId,
                },
              },
              select: {
                publicSlug: true,
                publicName: true,
                minimumOrderQuantity: true,
                maximumOrderQuantity: true,
                product: {
                  select: {
                    id: true,
                    name: true,
                    sku: true,
                    barcode: true,
                    salePriceCents: true,
                    quantity: true,
                    quantityDecimal: true,
                    isWeighable: true,
                  },
                },
              },
            });
            if (listings.length !== normalizedItems.length)
              throw new ConflictException(
                'Um ou mais produtos nao estao disponiveis.',
              );
            const bySlug = new Map(listings.map((i) => [i.publicSlug, i]));
            const priced = normalizedItems.map((requested) => {
              const listing = bySlug.get(requested.productSlug)!;
              if (
                (!listing.product.isWeighable &&
                  !Number.isInteger(requested.quantity)) ||
                requested.quantity <
                  (listing.product.isWeighable ? 0.001 : 1) ||
                requested.quantity > 9999
              )
                throw new BadRequestException(
                  'Quantidade fora dos limites permitidos.',
                );
              return {
                productId: listing.product.id,
                productNameSnapshot: listing.product.name,
                skuSnapshot: listing.product.sku,
                barcodeSnapshot: listing.product.barcode,
                quantity: Number.isInteger(requested.quantity)
                  ? requested.quantity
                  : 1,
                quantityDecimal: listing.product.isWeighable
                  ? new Prisma.Decimal(requested.quantity)
                  : null,
                unitPriceCents: listing.product.salePriceCents,
                totalPriceCents: Math.round(
                  listing.product.salePriceCents * requested.quantity,
                ),
              };
            });
            for (const item of priced) {
              const changed = await tx.product.updateMany({
                where: {
                  id: item.productId,
                  tenantId: storefront.tenantId,
                  branchId: storefront.branchId,
                  ...(item.quantityDecimal
                    ? { quantityDecimal: { gte: item.quantityDecimal } }
                    : { quantity: { gte: item.quantity } }),
                },
                data: item.quantityDecimal
                  ? { quantityDecimal: { decrement: item.quantityDecimal } }
                  : { quantity: { decrement: item.quantity } },
              });
              if (changed.count !== 1)
                throw new ConflictException(
                  'Estoque alterado. Atualize o carrinho e tente novamente.',
                );
            }
            const subtotalCents = priced.reduce(
              (sum, item) => sum + item.totalPriceCents,
              0,
            );
            if (
              !Number.isSafeInteger(subtotalCents) ||
              subtotalCents <= 0 ||
              subtotalCents > 2147483647
            ) {
              throw new BadRequestException(
                'Total do pedido fora do limite permitido.',
              );
            }
            const paymentMethod = dto.paymentMethod ?? OrderPaymentMethod.cash;
            const reference = `NS-${randomBytes(8).toString('hex').toUpperCase()}`;
            let pixPayload: string | null = null;
            let pixReceiverName: string | null = null;
            if (paymentMethod === OrderPaymentMethod.pix) {
              await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${storefront.tenantId + ':' + storefront.branchId}, 0))`;
              const settings = await tx.branchPixSettings.findFirst({
                where: {
                  tenantId: storefront.tenantId,
                  branchId: storefront.branchId,
                },
              });
              if (!settings)
                throw new ConflictException(
                  'Pix indisponível. Escolha dinheiro ou consulte a loja.',
                );
              pixPayload = buildPixPayload({
                key: settings.key,
                receiverName: settings.receiverName,
                receiverCity: settings.receiverCity,
                totalCents: subtotalCents,
                reference,
              });
              pixReceiverName = settings.receiverName;
            }
            const order = await tx.order.create({
              data: {
                tenantId: storefront.tenantId,
                branchId: storefront.branchId,
                storefrontId: storefront.id,
                source: OrderSource.storefront_guest,
                publicReference: reference,
                publicAccessTokenHash: this.hashSecret(trackingToken),
                idempotencyKeyHash: keyHash,
                idempotencyRequestHash: requestHash,
                customerName: dto.customerName.trim(),
                customerPhone: phone,
                customerEmail: clean(dto.customerEmail)?.toLowerCase(),
                paymentMethod,
                pixPayload,
                pixReceiverName,
                status: OrderStatus.pending,
                createdAt: operationTime,
                subtotalCents,
                totalCents: subtotalCents,
                discountCents: 0,
                notes: clean(dto.notes),
                fulfillmentType: dto.fulfillmentType,
                deliveryAddress: dto.deliveryAddress
                  ? (dto.deliveryAddress as unknown as Prisma.InputJsonValue)
                  : Prisma.JsonNull,
                reservationExpiresAt: new Date(
                  operationTime.getTime() + 30 * 86400000,
                ),
                items: { create: priced },
              },
              include: { items: true },
            });
            await this.auditOutbox.enqueue(tx, {
              operationId: `storefront:create_guest_order:${order.id}`,
              eventType: 'storefront.order_created',
              action: 'create_guest_order',
              outcome: AuditOutcome.SUCCESS,
              severity: AuditSeverity.LOW,
              tenantId: storefront.tenantId,
              branchId: storefront.branchId,
              targetType: 'order',
              targetId: order.id,
              requestId: meta.requestId,
              ip: meta.ip,
              userAgent: meta.userAgent,
              metadata: { itemCount: order.items.length },
            });
            this.logger.debug(`RC-015 guest order accepted ref=${lockRef}`);
            return order;
          },
          { timeout: 10000 },
        ),
      );
      return this.guestOrderResponse(order, trackingToken);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        isGuestOrderIdempotencyViolation(error)
      ) {
        const replay = await this.prisma.order.findFirst({
          where: {
            tenantId: storefront.tenantId,
            branchId: storefront.branchId,
            storefrontId: storefront.id,
            idempotencyKeyHash: keyHash,
          },
          include: { items: true },
        });
        if (replay && replay.idempotencyRequestHash === requestHash) {
          return this.guestOrderResponse(replay, trackingToken);
        }
        if (replay)
          throw new ConflictException(
            'A chave de idempotencia ja foi usada com outro pedido.',
          );
      }
      throw error;
    }
  }

  private async withGuestOrderTransactionRetry<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    const maximumAttempts = 3;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        const transient =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034';
        if (!transient || attempt >= maximumAttempts) throw error;
        this.logger.warn(
          `RC-015 transient transaction retry attempt=${attempt}`,
        );
        await new Promise((resolve) => setTimeout(resolve, attempt * 10));
      }
    }
  }

  private async guestOrderOperationTime(tx: Prisma.TransactionClient) {
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AS now
    `;
    return clock.now;
  }

  private async enqueueGuestOrderAudit(
    order: { id: string; items: unknown[] },
    storefront: { tenantId: string; branchId: string },
    meta: RequestMeta,
  ) {
    await this.prisma.$transaction((tx) =>
      this.auditOutbox.enqueue(tx, {
        operationId: `storefront:create_guest_order:${order.id}`,
        eventType: 'storefront.order_created',
        action: 'create_guest_order',
        outcome: AuditOutcome.SUCCESS,
        severity: AuditSeverity.LOW,
        tenantId: storefront.tenantId,
        branchId: storefront.branchId,
        targetType: 'order',
        targetId: order.id,
        requestId: meta.requestId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        metadata: { itemCount: order.items.length },
      }),
    );
  }

  async listGuestOrders(slug: string, phoneInput: string, token: string) {
    const storefront = await this.resolvePublic(slug);
    this.assertTrackingToken(token);
    await this.expireReservations(storefront.id);
    let phone: string;
    try {
      phone = normalizeStorefrontPhone(phoneInput);
    } catch {
      throw new NotFoundException('Pedido nao encontrado.');
    }
    const authorized = await this.prisma.order.findFirst({
      where: {
        storefrontId: storefront.id,
        customerPhone: phone,
        publicAccessTokenHash: this.hashSecret(token),
        source: OrderSource.storefront_guest,
      },
      select: { id: true },
    });
    if (!authorized) throw new NotFoundException('Pedido nao encontrado.');
    const orders = await this.prisma.order.findMany({
      where: {
        storefrontId: storefront.id,
        customerPhone: phone,
        publicAccessTokenHash: this.hashSecret(token),
        source: OrderSource.storefront_guest,
        createdAt: { gte: new Date(Date.now() - 30 * 86400000) },
        deletedAt: null,
      },
      select: {
        publicReference: true,
        status: true,
        subtotalCents: true,
        totalCents: true,
        fulfillmentType: true,
        paymentMethod: true,
        paymentReceipt: { select: { createdAt: true } },
        createdAt: true,
        reservationExpiresAt: true,
        items: {
          select: {
            productNameSnapshot: true,
            quantity: true,
            quantityDecimal: true,
            unitPriceCents: true,
            totalPriceCents: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 3,
    });
    return { orders };
  }

  async cancelGuestOrder(
    slug: string,
    reference: string,
    token: string,
    meta: RequestMeta,
  ) {
    const storefront = await this.resolvePublic(slug);
    this.assertTrackingToken(token);
    const order = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.order.findFirst({
        where: {
          storefrontId: storefront.id,
          publicReference: reference,
          publicAccessTokenHash: this.hashSecret(token),
          source: OrderSource.storefront_guest,
          deletedAt: null,
        },
        include: { items: true },
      });
      if (!existing) throw new NotFoundException('Pedido nao encontrado.');
      if (existing.status === OrderStatus.canceled) return existing;
      if (
        existing.status !== OrderStatus.pending &&
        existing.status !== OrderStatus.preparing
      )
        throw new ConflictException(
          'Este pedido nao pode mais ser cancelado pelo cliente.',
        );
      const changed = await tx.order.updateMany({
        where: {
          id: existing.id,
          status: { in: [OrderStatus.pending, OrderStatus.preparing] },
          stockRestoredAt: null,
        },
        data: {
          status: OrderStatus.canceled,
          canceledAt: new Date(),
          cancellationReason: 'Cancelado pelo cliente',
          stockRestoredAt: new Date(),
        },
      });
      if (changed.count !== 1)
        throw new ConflictException(
          'O pedido foi atualizado. Recarregue a lista.',
        );
      for (const item of existing.items)
        await tx.product.updateMany({
          where: {
            id: item.productId,
            tenantId: storefront.tenantId,
            branchId: storefront.branchId,
          },
          data: item.quantityDecimal
            ? { quantityDecimal: { increment: item.quantityDecimal } }
            : { quantity: { increment: item.quantity } },
        });
      const order = await tx.order.findUniqueOrThrow({
        where: { id: existing.id },
        include: { items: true },
      });
      await this.auditOutbox.enqueue(tx, {
        operationId: `storefront:cancel_guest_order:${order.id}`,
        eventType: 'storefront.order_canceled',
        action: 'cancel_guest_order',
        outcome: AuditOutcome.SUCCESS,
        severity: AuditSeverity.LOW,
        tenantId: storefront.tenantId,
        branchId: storefront.branchId,
        targetType: 'order',
        targetId: order.id,
        requestId: meta.requestId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return order;
    });
    return { ok: true, reference: order.publicReference, status: order.status };
  }

  async resolvePublic(
    slugInput: string,
    requireOrdering = false,
    requestId?: string,
  ) {
    if (!storefrontRuntime().publicReadEnabled)
      return this.publicUnavailable('DISABLED', requestId);
    const slug = normalizePublicSlug(slugInput);
    let storefront = await this.prisma.storefront.findUnique({
      where: { publicSlug: slug },
      include: {
        tenant: { select: { mode: true } },
        branch: {
          select: {
            isActive: true,
            pixSettings: { select: { branchId: true } },
          },
        },
      },
    });
    if (!storefront) {
      const redirect = await this.prisma.storefrontSlugRedirect.findUnique({
        where: { oldSlug: slug },
        include: {
          storefront: {
            include: {
              tenant: { select: { mode: true } },
              branch: {
                select: {
                  isActive: true,
                  pixSettings: { select: { branchId: true } },
                },
              },
            },
          },
        },
      });
      if (redirect && (!redirect.expiresAt || redirect.expiresAt > new Date()))
        storefront = redirect.storefront;
    }
    const entitlement = storefront
      ? await this.billing.forTenantAccess(storefront.tenantId)
      : null;
    const availability = storefrontAvailability(storefront, entitlement);
    if (!availability.available) {
      return this.publicUnavailable(availability.code, requestId);
    }
    if (!storefront) throw new NotFoundException(PUBLIC_NOT_FOUND);
    if (requireOrdering && !storefront.orderingEnabled)
      throw new ServiceUnavailableException('Pedidos online estao pausados.');
    return storefront;
  }

  private publicUnavailable(reason: string, requestId?: string): never {
    this.logger.warn(
      JSON.stringify({
        event: 'storefront_public_unavailable',
        reason,
        requestId:
          requestId && /^[a-zA-Z0-9_-]{1,80}$/.test(requestId)
            ? requestId
            : undefined,
      }),
    );
    if (reason === 'DISABLED')
      throw new ServiceUnavailableException(
        'Loja temporariamente indisponível. Tente novamente mais tarde.',
      );
    throw new NotFoundException(PUBLIC_NOT_FOUND);
  }

  private async adminContext(
    user: AuthenticatedUser | undefined,
    branchId: string | undefined,
    writable: boolean,
  ) {
    return this.tenantContext.resolve(user, {
      selectedBranchId: branchId,
      requireBranch: true,
      writable,
      allowedRoles: [Role.Admin],
    });
  }
  private publicStore(storefront: any) {
    return {
      slug: storefront.publicSlug,
      name: storefront.publicName,
      titleColor: storefront.titleColor || '#000000',
      description: storefront.publicDescription,
      orderingEnabled:
        storefront.orderingEnabled && storefrontRuntime().orderingEnabled,
      paymentMethods: [
        'cash',
        ...(storefront.branch.pixSettings ? ['pix'] : []),
      ],
      fulfillmentOptions: [
        storefront.pickupEnabled ? 'pickup' : null,
        storefront.deliveryEnabled ? 'delivery' : null,
      ].filter(Boolean),
    };
  }
  private async publicProduct(item: any) {
    const images = await Promise.all(
      item.product.images.map(async (image: any) =>
        this.storage.getProductImageUrl(
          image.thumbnailPath ?? image.mediumPath ?? image.storagePath,
        ),
      ),
    );
    return {
      slug: item.publicSlug,
      name: item.product.name,
      code: item.product.sku || null,
      brand: item.product.brand || null,
      weight: item.product.weight || null,
      height: item.product.height || null,
      size: item.product.apparelSize || item.product.clothingSize || null,
      stock: Number(
        item.product.isWeighable
          ? item.product.quantityDecimal
          : item.product.quantity,
      ),
      description: item.product.description,
      priceCents: item.product.salePriceCents,
      currency: 'BRL',
      category: item.product.category,
      unit: item.product.unit || 'UN',
      available:
        Number(
          item.product.isWeighable
            ? item.product.quantityDecimal
            : item.product.quantity,
        ) >= (item.product.isWeighable ? 0.001 : 1),
      isWeighable: item.product.isWeighable === true,
      quantityStep: item.product.isWeighable ? 0.001 : 1,
      minimumOrderQuantity: item.product.isWeighable ? 0.001 : 1,
      maximumOrderQuantity: Math.min(
        9999,
        Number(
          item.product.isWeighable
            ? item.product.quantityDecimal
            : item.product.quantity,
        ),
      ),
      images: images.filter(Boolean),
    };
  }
  hashSecret(value: string) {
    return createHmac(
      'sha256',
      process.env.STOREFRONT_TOKEN_SECRET ||
        process.env.AUDIT_HASH_SECRET ||
        'development-only-storefront-secret',
    )
      .update(value)
      .digest('hex');
  }
  private trackingToken(storefrontId: string, idempotencyKey: string) {
    return createHmac(
      'sha256',
      process.env.STOREFRONT_TOKEN_SECRET ||
        process.env.AUDIT_HASH_SECRET ||
        'development-only-storefront-secret',
    )
      .update(`track|${storefrontId}|${idempotencyKey}`)
      .digest('base64url');
  }
  private assertTrackingToken(token: string) {
    if (!token || token.length < 32)
      throw new NotFoundException('Pedido nao encontrado.');
    // Each token grants access only to its own order.
    if (!/^[A-Za-z0-9_-]+$/.test(token))
      throw new NotFoundException('Pedido nao encontrado.');
  }
  private guestOrderResponse(order: any, trackingToken: string) {
    return {
      order: {
        reference: order.publicReference,
        status: order.status,
        paymentMethod: order.paymentMethod,
        fulfillmentType: order.fulfillmentType,
        subtotalCents: order.subtotalCents,
        totalCents: order.totalCents,
        currency: 'BRL',
        createdAt: order.createdAt,
        reservationExpiresAt: order.reservationExpiresAt,
        trackingToken,
      },
    };
  }
  private async expireReservations(storefrontId: string) {
    const expired = await this.prisma.order.findMany({
      where: {
        storefrontId,
        source: OrderSource.storefront_guest,
        status: OrderStatus.pending,
        reservationExpiresAt: { lte: new Date() },
        stockRestoredAt: null,
      },
      select: { id: true },
      take: 10,
    });
    for (const candidate of expired)
      await this.prisma.$transaction(async (tx) => {
        const order = await tx.order.findFirst({
          where: {
            id: candidate.id,
            status: OrderStatus.pending,
            stockRestoredAt: null,
          },
          include: { items: true },
        });
        if (!order) return;
        const changed = await tx.order.updateMany({
          where: {
            id: order.id,
            status: OrderStatus.pending,
            stockRestoredAt: null,
          },
          data: {
            status: OrderStatus.canceled,
            canceledAt: new Date(),
            cancellationReason: 'Reserva expirada',
            stockRestoredAt: new Date(),
          },
        });
        if (changed.count !== 1) return;
        for (const item of order.items)
          await tx.product.updateMany({
            where: {
              id: item.productId,
              tenantId: order.tenantId,
              branchId: order.branchId,
            },
            data: item.quantityDecimal
              ? { quantityDecimal: { increment: item.quantityDecimal } }
              : { quantity: { increment: item.quantity } },
          });
      });
  }
}

function clean(value?: string | null) {
  return value?.trim() || null;
}
function isFractionalUnit(unit?: string | null) {
  return ['KG', 'KGM', 'G', 'GR', 'L', 'LT', 'ML'].includes(
    unit?.trim().toUpperCase() || '',
  );
}
function aggregateItems(
  items: Array<{ productSlug: string; quantity: number }>,
) {
  const values = new Map<string, number>();
  for (const item of items)
    values.set(
      item.productSlug,
      (values.get(item.productSlug) || 0) + item.quantity,
    );
  if (
    [...values.values()].some(
      (quantity) =>
        !Number.isFinite(quantity) ||
        quantity < 0.001 ||
        quantity > 9999 ||
        Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 0.000001,
    )
  ) {
    throw new BadRequestException('Quantidade fora do limite por produto.');
  }
  return [...values]
    .map(([productSlug, quantity]) => ({
      productSlug,
      quantity: Math.round(quantity * 1000) / 1000,
    }))
    .sort((a, b) => a.productSlug.localeCompare(b.productSlug));
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
function isGuestOrderIdempotencyViolation(
  error: Prisma.PrismaClientKnownRequestError,
) {
  const target = error.meta?.target;
  const fields = Array.isArray(target)
    ? target.map(String)
    : typeof target === 'string'
      ? [target]
      : [];
  return (
    fields.includes('storefront_id') && fields.includes('idempotency_key_hash')
  );
}
function encodeCursor(id: string) {
  return Buffer.from(id).toString('base64url');
}
function decodeCursor(cursor?: string) {
  if (!cursor) return undefined;
  try {
    const value = Buffer.from(cursor, 'base64url').toString('utf8');
    return /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
