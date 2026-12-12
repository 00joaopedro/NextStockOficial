import { measureProductStage } from '../observability/product-diagnostic';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ExpenseFileType } from '@prisma/client';
import { randomUUID } from 'crypto';
import { extname } from 'path';
import { SupabaseService } from '../supabase/supabase.service';
import {
  ImageOptimizerService,
  OptimizedImage,
} from './image-optimizer.service';
import { StoredFileScanStatus, StoredFileVisibility } from '@prisma/client';
import { StoredFilesService } from './stored-files.service';
import { UploadQuotaService } from './upload-quota.service';
import { FileScanner } from './file-scanner.interface';
import { ImageProcessingCoordinatorService } from './image-processing-coordinator.service';

type UploadFile = {
  originalname?: string;
  mimetype?: string;
  size?: number;
  buffer?: Buffer;
};

const ALLOWED_EXPENSE_TYPES = new Map<string, ExpenseFileType>([
  ['image/jpeg', ExpenseFileType.image],
  ['image/png', ExpenseFileType.image],
  ['image/webp', ExpenseFileType.image],
  ['image/gif', ExpenseFileType.image],
  ['application/pdf', ExpenseFileType.pdf],
  ['application/msword', ExpenseFileType.word],
  [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ExpenseFileType.word,
  ],
]);

@Injectable()
export class SupabaseStorageService {
  private readonly logger = new Logger(SupabaseStorageService.name);
  private readonly petPhotosBucket =
    process.env.SUPABASE_STORAGE_BUCKET_PET_PHOTOS || 'pet-photos';
  private readonly petPhotoMaxSizeBytes =
    Number(process.env.PET_PHOTO_MAX_SIZE_MB || 5) * 1024 * 1024;
  private readonly productImageMaxSizeBytes =
    Number(process.env.PRODUCT_IMAGE_MAX_SIZE_MB || 5) * 1024 * 1024;
  private readonly expenseFileMaxSizeBytes =
    Number(process.env.EXPENSE_FILE_MAX_SIZE_MB || 10) * 1024 * 1024;
  private readonly useSignedUrls =
    process.env.SUPABASE_STORAGE_SIGNED_URLS === 'true';

  constructor(
    private readonly supabase: SupabaseService,
    @Optional()
    private readonly imageOptimizer: ImageOptimizerService = new ImageOptimizerService(),
    @Optional() private readonly storedFiles?: StoredFilesService,
    @Optional() private readonly quotas?: UploadQuotaService,
    @Optional() private readonly scanner?: FileScanner,
    @Optional()
    private readonly imageCoordinator: ImageProcessingCoordinatorService = new ImageProcessingCoordinatorService(),
  ) {}

  async uploadPetPhoto(input: {
    tenantId: string;
    branchId: string;
    petId: string;
    ownerProfileId?: string | null;
    file: UploadFile;
  }) {
    this.assertImage(input.file, this.petPhotoMaxSizeBytes);
    const originalName = this.cleanFileName(
      input.file.originalname || 'pet-photo',
    );
    const basePath = [
      input.tenantId,
      input.branchId,
      input.petId,
      randomUUID(),
    ].join('/');
    const paths = this.imageVariantPaths(basePath);
    const { optimized, reservation } = await this.prepareImage(
      input,
      Object.values(paths),
      3,
    );
    return this.uploadImageVariants(
      this.petPhotosBucket,
      basePath,
      optimized,
      {
        fileName: originalName,
        tenantId: input.tenantId,
        branchId: input.branchId,
        ownerProfileId: input.ownerProfileId,
        module: 'pets',
        targetType: 'pet',
        targetId: input.petId,
      },
      reservation?.id,
    );
  }

  async uploadProductImage(input: {
    tenantId: string;
    branchId: string;
    productId: string;
    ownerProfileId?: string | null;
    file: UploadFile;
  }) {
    this.assertImage(input.file, this.productImageMaxSizeBytes);
    const originalName = this.cleanFileName(
      input.file.originalname || 'product-image',
    );
    const basePath = [
      input.tenantId,
      input.branchId,
      'products',
      input.productId,
      randomUUID(),
    ].join('/');
    const paths = this.imageVariantPaths(basePath);
    const { optimized, reservation } = await this.prepareImage(
      input,
      Object.values(paths),
      3,
    );

    const bucket = this.getProductImagesBucket();
    return this.uploadImageVariants(
      bucket,
      basePath,
      optimized,
      {
        fileName: originalName,
        tenantId: input.tenantId,
        branchId: input.branchId,
        ownerProfileId: input.ownerProfileId,
        module: 'products',
        targetType: 'product',
        targetId: input.productId,
      },
      reservation?.id,
    );
  }

  async uploadExpenseFile(input: {
    tenantId: string;
    branchId: string;
    expenseId: string;
    ownerProfileId?: string | null;
    file: UploadFile;
  }) {
    const fileType = this.assertExpenseFile(
      input.file,
      this.expenseFileMaxSizeBytes,
    );
    const originalName = this.cleanFileName(
      input.file.originalname || 'expense-file',
    );
    if (fileType === ExpenseFileType.image) {
      const storagePath = [
        input.tenantId,
        input.branchId,
        'expenses',
        input.expenseId,
        `${randomUUID()}-optimized.webp`,
      ].join('/');
      const { optimized, reservation } = await this.prepareImage(
        input,
        [storagePath],
        1,
      );
      try {
        await measureProductStage('storageUpload', async () => this.uploadBuffer(
          this.getExpenseFilesBucket(),
          storagePath,
          optimized.full.buffer,
          optimized.full.mimeType,
        ));
        await this.storedFiles?.register({
          tenantId: input.tenantId,
          branchId: input.branchId,
          ownerProfileId: input.ownerProfileId,
          module: 'expenses',
          targetType: 'expense',
          targetId: input.expenseId,
          bucket: this.getExpenseFilesBucket(),
          storagePath,
          originalName,
          mimeType: optimized.full.mimeType,
          buffer: optimized.full.buffer,
          visibility: StoredFileVisibility.SIGNED_ONLY,
          scanStatus: StoredFileScanStatus.NOT_REQUIRED,
          quotaReservationId: reservation?.id,
        });
        if (reservation) await this.quotas?.confirm(reservation.id);
      } catch (error) {
        if (reservation)
          await this.quotas?.requireReconciliation(reservation.id, error);
        throw error;
      }
      return {
        fileName: this.withWebpExtension(originalName),
        fileUrl: await this.createSignedUrl(
          this.getExpenseFilesBucket(),
          storagePath,
        ),
        storagePath,
        mimeType: optimized.full.mimeType,
        fileType,
        fileSize: optimized.full.size,
        originalSize: optimized.originalSize,
        width: optimized.full.width,
        height: optimized.full.height,
      };
    }

    this.assertFileSignature(input.file, fileType);
    const extension =
      extname(originalName) || this.extensionFromMime(input.file.mimetype);
    const storagePath = [
      input.tenantId,
      input.branchId,
      'expenses',
      input.expenseId,
      `${randomUUID()}${extension}`,
    ].join('/');

    const bucket = this.getExpenseFilesBucket();
    const reservation = await this.quotas?.reserve({
      tenantId: input.tenantId,
      branchId: input.branchId,
      ownerProfileId: input.ownerProfileId,
      incomingBytes: input.file.buffer!.length,
      incomingFiles: 1,
      idempotencyKey: randomUUID(),
      objectKeys: [storagePath],
    });
    try {
      await this.uploadToBucket(bucket, storagePath, input.file);
      const scanStatus = this.scanner
        ? await this.scanner.classify({
            mimeType: input.file.mimetype!,
            buffer: input.file.buffer!,
            originalName,
          })
        : StoredFileScanStatus.PENDING;
      await this.storedFiles?.register({
        tenantId: input.tenantId,
        branchId: input.branchId,
        ownerProfileId: input.ownerProfileId,
        module: 'expenses',
        targetType: 'expense',
        targetId: input.expenseId,
        bucket,
        storagePath,
        originalName,
        mimeType: input.file.mimetype!,
        buffer: input.file.buffer!,
        visibility: StoredFileVisibility.SIGNED_ONLY,
        scanStatus,
        quotaReservationId: reservation?.id,
      });
      if (reservation) await this.quotas?.confirm(reservation.id);
    } catch (error) {
      if (reservation)
        await this.quotas?.requireReconciliation(reservation.id, error);
      throw error;
    }

    return {
      fileName: originalName,
      fileUrl: await this.createSignedUrl(bucket, storagePath),
      storagePath,
      mimeType: input.file.mimetype || 'application/octet-stream',
      fileType,
      fileSize: input.file.size ?? input.file.buffer?.length ?? 0,
      originalSize: input.file.size ?? input.file.buffer?.length ?? 0,
      width: null,
      height: null,
    };
  }

  async uploadOrderReceipt(input: {
    tenantId: string;
    branchId: string;
    orderId: string;
    file: UploadFile;
  }) {
    if (!this.quotas || !this.storedFiles || !this.scanner) {
      throw new ServiceUnavailableException(
        'Armazenamento de comprovantes indisponível.',
      );
    }
    const file = input.file;
    if (!file?.buffer?.length || file.buffer.length > 5 * 1024 * 1024) {
      throw new BadRequestException('Envie um comprovante de até 5 MB.');
    }
    if (
      !['image/jpeg', 'image/png', 'application/pdf'].includes(
        file.mimetype || '',
      )
    ) {
      throw new BadRequestException('Use um comprovante JPEG, PNG ou PDF.');
    }
    if (
      file.mimetype === 'image/jpeg' &&
      !file.buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    ) {
      throw new BadRequestException('Conteúdo JPEG inválido.');
    }
    if (
      file.mimetype === 'image/png' &&
      !file.buffer
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ) {
      throw new BadRequestException('Conteúdo PNG inválido.');
    }
    const bucket = this.getExpenseFilesBucket();
    await this.assertReceiptBucketPrivate(bucket);
    const isPdf = file.mimetype === 'application/pdf';
    let buffer: Buffer;
    let mimeType: string;
    let scanStatus: StoredFileScanStatus;
    let reservation: Awaited<ReturnType<UploadQuotaService['reserve']>>;
    const storagePath = `${input.tenantId}/${input.branchId}/order-receipts/${input.orderId}/${randomUUID()}.${isPdf ? 'pdf' : 'webp'}`;
    if (isPdf) {
      this.assertFileSignature(file, ExpenseFileType.pdf);
      scanStatus = await this.scanner.classify({
        mimeType: file.mimetype!,
        buffer: file.buffer,
        originalName: 'comprovante.pdf',
      });
      if (
        [StoredFileScanStatus.INFECTED, StoredFileScanStatus.REJECTED].includes(
          scanStatus as never,
        )
      ) {
        throw new BadRequestException(
          'O comprovante não foi aceito pela verificação de segurança.',
        );
      }
      buffer = file.buffer;
      mimeType = file.mimetype!;
      reservation = await this.quotas.reserve({
        tenantId: input.tenantId,
        branchId: input.branchId,
        incomingBytes: buffer.length,
        incomingFiles: 1,
        idempotencyKey: randomUUID(),
        objectKeys: [storagePath],
      });
    } else {
      const prepared = await this.prepareImage(input, [storagePath], 1);
      reservation = prepared.reservation ?? null;
      buffer = prepared.optimized.full.buffer;
      mimeType = prepared.optimized.full.mimeType;
      scanStatus = StoredFileScanStatus.NOT_REQUIRED;
    }
    try {
      await this.uploadPrivateBuffer(bucket, storagePath, buffer, mimeType);
      const storedFile = await this.storedFiles.register({
        tenantId: input.tenantId,
        branchId: input.branchId,
        module: 'order-receipts',
        targetType: 'order',
        targetId: input.orderId,
        bucket,
        storagePath,
        originalName: isPdf ? 'comprovante.pdf' : 'comprovante.webp',
        mimeType,
        buffer,
        visibility: StoredFileVisibility.SIGNED_ONLY,
        scanStatus,
        quotaReservationId: reservation?.id,
      });
      if (reservation) await this.quotas.confirm(reservation.id);
      return storedFile;
    } catch (error) {
      if (reservation)
        await this.quotas.requireReconciliation(reservation.id, error);
      throw error;
    }
  }

  async getOrderReceiptUrl(file: {
    bucket: string;
    storagePath: string;
    scanStatus: StoredFileScanStatus;
    mimeType?: string;
  }) {
    if (
      file.scanStatus === StoredFileScanStatus.INFECTED ||
      file.scanStatus === StoredFileScanStatus.REJECTED
    ) {
      throw new ServiceUnavailableException(
        'Comprovante rejeitado pela verificação de segurança.',
      );
    }
    await this.assertReceiptBucketPrivate(file.bucket);
    await this.storedFiles?.assertDownloadable(file.storagePath);
    return this.createSignedUrl(
      file.bucket,
      file.storagePath,
      file.mimeType === 'application/pdf'
        ? 'comprovante.pdf'
        : 'comprovante.webp',
    );
  }

  async removeOrderReceiptFile(storagePath: string) {
    const result = await this.supabase.admin.storage
      .from(this.getExpenseFilesBucket())
      .remove([storagePath]);
    if (result.error)
      throw new ServiceUnavailableException('Limpeza do comprovante pendente.');
    await this.storedFiles?.markDeleted([storagePath]);
  }

  private async assertReceiptBucketPrivate(bucket: string) {
    const result = await this.supabase.admin.storage.getBucket(bucket);
    if (result.error || !result.data || result.data.public) {
      throw new ServiceUnavailableException(
        'Comprovantes exigem um bucket de arquivos privado.',
      );
    }
  }

  async getPetPhotoUrl(storagePath?: string | null) {
    if (!storagePath) {
      return null;
    }

    if (this.useSignedUrls) {
      await this.storedFiles?.assertDownloadable(storagePath);
      return this.createSignedUrl(this.petPhotosBucket, storagePath);
    }

    return this.supabase.admin.storage
      .from(this.petPhotosBucket)
      .getPublicUrl(storagePath).data.publicUrl;
  }

  async getPetPhotoUrls(storagePaths: Array<string | null | undefined>) {
    const paths = [
      ...new Set(storagePaths.filter((path): path is string => Boolean(path))),
    ];
    const urls = new Map<string, string>();
    if (!paths.length) return urls;

    if (!this.useSignedUrls) {
      for (const path of paths) {
        urls.set(
          path,
          this.supabase.admin.storage
            .from(this.petPhotosBucket)
            .getPublicUrl(path).data.publicUrl,
        );
      }
      return urls;
    }

    await Promise.all(
      paths.map(async (path) => this.storedFiles?.assertDownloadable(path)),
    );

    const { data, error } = await this.supabase.admin.storage
      .from(this.petPhotosBucket)
      .createSignedUrls(paths, this.signedUrlTtl());
    if (error) {
      throw new InternalServerErrorException(
        `Supabase Storage signed URLs failed: ${error.message}`,
      );
    }

    for (const item of data ?? []) {
      if (item.path && item.signedUrl) urls.set(item.path, item.signedUrl);
    }

    await Promise.all(paths.map(async (path) => this.storedFiles?.touch(path)));
    return urls;
  }

  async getProductImageUrl(storagePath?: string | null) {
    if (!storagePath) {
      return null;
    }

    if (this.useSignedUrls) {
      await this.storedFiles?.assertDownloadable(storagePath);
      return this.createSignedUrl(this.getProductImagesBucket(), storagePath);
    }

    return this.supabase.admin.storage
      .from(this.getProductImagesBucket())
      .getPublicUrl(storagePath).data.publicUrl;
  }

  async getProductImageUrls(storagePaths: Array<string | null | undefined>) {
    const paths = [
      ...new Set(storagePaths.filter((path): path is string => Boolean(path))),
    ];
    const urls = new Map<string, string>();
    if (!paths.length) return urls;

    const bucket = this.getProductImagesBucket();
    if (!this.useSignedUrls) {
      for (const path of paths) {
        urls.set(
          path,
          this.supabase.admin.storage.from(bucket).getPublicUrl(path).data
            .publicUrl,
        );
      }
      return urls;
    }

    await Promise.all(
      paths.map(async (path) => this.storedFiles?.assertDownloadable(path)),
    );

    const { data, error } = await this.supabase.admin.storage
      .from(bucket)
      .createSignedUrls(paths, this.signedUrlTtl());
    if (error) {
      throw new InternalServerErrorException(
        `Supabase Storage signed URLs failed: ${error.message}`,
      );
    }
    for (const item of data ?? []) {
      if (item.path && item.signedUrl) urls.set(item.path, item.signedUrl);
    }
    await Promise.all(paths.map(async (path) => this.storedFiles?.touch(path)));
    return urls;
  }

  async getExpenseFileUrl(storagePath?: string | null) {
    if (!storagePath) {
      return null;
    }

    await this.storedFiles?.assertDownloadable(storagePath);
    return this.createSignedUrl(this.getExpenseFilesBucket(), storagePath);
  }

  async createSignedSaleDocumentUrl(storagePath?: string | null) {
    if (!storagePath) {
      return null;
    }

    await this.storedFiles?.assertDownloadable(storagePath);
    return this.createSignedUrl(this.getSaleDocumentsBucket(), storagePath);
  }

  async uploadFiscalXml(input: {
    tenantId: string;
    branchId: string;
    saleId: string;
    documentId: string;
    ownerProfileId?: string | null;
    content: Buffer;
  }) {
    const storagePath = [
      input.tenantId,
      input.branchId,
      'sales',
      input.saleId,
      'documents',
      input.documentId,
      'nfe55.xml',
    ].join('/');
    const reservation = await this.quotas?.reserve({
      tenantId: input.tenantId,
      branchId: input.branchId,
      ownerProfileId: input.ownerProfileId,
      incomingBytes: input.content.length,
      incomingFiles: 1,
      idempotencyKey: `fiscal:${input.documentId}:xml`,
      objectKeys: [storagePath],
    });
    try {
      await this.uploadPrivateBuffer(
        this.getSaleDocumentsBucket(),
        storagePath,
        input.content,
        'application/xml',
      );
      await this.storedFiles?.register({
        tenantId: input.tenantId,
        branchId: input.branchId,
        ownerProfileId: input.ownerProfileId,
        module: 'fiscal',
        targetType: 'sale_document',
        targetId: input.documentId,
        bucket: this.getSaleDocumentsBucket(),
        storagePath,
        originalName: 'nfe55.xml',
        mimeType: 'application/xml',
        buffer: input.content,
        visibility: StoredFileVisibility.PRIVATE,
        scanStatus: StoredFileScanStatus.CLEAN,
        quotaReservationId: reservation?.id,
      });
      if (reservation) await this.quotas?.confirm(reservation.id);
    } catch (error) {
      if (reservation)
        await this.quotas?.requireReconciliation(reservation.id, error);
      throw error;
    }
    return storagePath;
  }

  async uploadFiscalPdf(input: {
    tenantId: string;
    branchId: string;
    saleId: string;
    documentId: string;
    ownerProfileId?: string | null;
    content: Buffer;
  }) {
    const storagePath = [
      input.tenantId,
      input.branchId,
      'sales',
      input.saleId,
      'documents',
      input.documentId,
      'danfe.pdf',
    ].join('/');
    const reservation = await this.quotas?.reserve({
      tenantId: input.tenantId,
      branchId: input.branchId,
      ownerProfileId: input.ownerProfileId,
      incomingBytes: input.content.length,
      incomingFiles: 1,
      idempotencyKey: `fiscal:${input.documentId}:pdf`,
      objectKeys: [storagePath],
    });
    try {
      await this.uploadPrivateBuffer(
        this.getSaleDocumentsBucket(),
        storagePath,
        input.content,
        'application/pdf',
      );
      await this.storedFiles?.register({
        tenantId: input.tenantId,
        branchId: input.branchId,
        ownerProfileId: input.ownerProfileId,
        module: 'fiscal',
        targetType: 'sale_document',
        targetId: input.documentId,
        bucket: this.getSaleDocumentsBucket(),
        storagePath,
        originalName: 'danfe.pdf',
        mimeType: 'application/pdf',
        buffer: input.content,
        visibility: StoredFileVisibility.PRIVATE,
        scanStatus: StoredFileScanStatus.CLEAN,
        quotaReservationId: reservation?.id,
      });
      if (reservation) await this.quotas?.confirm(reservation.id);
    } catch (error) {
      if (reservation)
        await this.quotas?.requireReconciliation(reservation.id, error);
      throw error;
    }
    return storagePath;
  }

  async removeFiscalFile(storagePath?: string | null) {
    await this.removeFromBucket(this.getSaleDocumentsBucket(), storagePath);
    await this.storedFiles?.markDeleted([storagePath]);
  }

  async removePetPhoto(storagePath?: string | null) {
    if (!storagePath) {
      return;
    }

    await this.removeFromBucket(this.petPhotosBucket, storagePath);
  }

  async removePetPhotoVariants(
    storagePath?: string | null,
    mediumPath?: string | null,
    thumbnailPath?: string | null,
  ) {
    await this.removeManyFromBucket(this.petPhotosBucket, [
      storagePath,
      mediumPath,
      thumbnailPath,
    ]);
    await this.storedFiles?.markDeleted([
      storagePath,
      mediumPath,
      thumbnailPath,
    ]);
  }

  async removeProductImage(
    storagePath?: string | null,
    mediumPath?: string | null,
    thumbnailPath?: string | null,
  ) {
    await this.removeManyFromBucket(this.getProductImagesBucket(), [
      storagePath,
      mediumPath,
      thumbnailPath,
    ]);
    await this.storedFiles?.markDeleted([
      storagePath,
      mediumPath,
      thumbnailPath,
    ]);
  }

  async removeExpenseFile(storagePath?: string | null) {
    await this.removeFromBucket(this.getExpenseFilesBucket(), storagePath);
    await this.storedFiles?.markDeleted([storagePath]);
  }

  private getProductImagesBucket() {
    return (
      process.env.SUPABASE_STORAGE_BUCKET_PRODUCT_IMAGES || 'product-images'
    );
  }

  private getExpenseFilesBucket() {
    return process.env.SUPABASE_STORAGE_BUCKET_EXPENSE_FILES || 'expense-files';
  }

  private getSaleDocumentsBucket() {
    return (
      process.env.SUPABASE_STORAGE_BUCKET_SALE_DOCUMENTS || 'sale-documents'
    );
  }

  private async uploadToBucket(
    bucket: string,
    storagePath: string,
    file: UploadFile,
  ) {
    const { error } = await this.supabase.admin.storage
      .from(bucket)
      .upload(storagePath, file.buffer!, {
        contentType: file.mimetype,
        cacheControl: '31536000',
        upsert: false,
      });

    if (error) {
      if (this.isBucketNotFoundError(error)) {
        this.logger.error(
          `Supabase Storage bucket not found: ${bucket}. Configure the bucket in Supabase Storage and set the matching SUPABASE_STORAGE_BUCKET_* env.`,
        );
        throw new ServiceUnavailableException(
          `Supabase Storage bucket "${bucket}" was not found. Create it in Supabase Storage or configure the correct bucket env before uploading images.`,
        );
      }

      throw new InternalServerErrorException(
        `Supabase Storage upload failed: ${error.message}`,
      );
    }

    return this.useSignedUrls
      ? this.createSignedUrl(bucket, storagePath)
      : this.supabase.admin.storage.from(bucket).getPublicUrl(storagePath).data
          .publicUrl;
  }

  private async uploadBuffer(
    bucket: string,
    storagePath: string,
    buffer: Buffer,
    contentType: string,
  ) {
    return this.uploadToBucket(bucket, storagePath, {
      buffer,
      size: buffer.length,
      mimetype: contentType,
    });
  }

  private async uploadImageVariants(
    bucket: string,
    basePath: string,
    optimized: OptimizedImage,
    input: {
      fileName: string;
      tenantId: string;
      branchId: string;
      ownerProfileId?: string | null;
      module: string;
      targetType: string;
      targetId: string;
    },
    quotaReservationId?: string,
  ) {
    const paths = this.imageVariantPaths(basePath);
    const uploadedPaths: string[] = [];

    try {
      const variants = [
        [paths.storagePath, optimized.full],
        [paths.mediumPath, optimized.medium],
        [paths.thumbnailPath, optimized.thumbnail],
      ] as const;
      // All uploads settle before cleanup: a late success must not leave an orphan.
      const results = await measureProductStage('storageUpload', () => Promise.allSettled(
        variants.map(async ([path, variant]) => {
          const url = await this.uploadBuffer(bucket, path, variant.buffer, variant.mimeType);
          uploadedPaths.push(path);
          return url;
        }),
      ));
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      const [fileUrl, mediumUrl, thumbnailUrl] = results.map(result =>
        result.status === 'fulfilled' ? result.value : null,
      );
      await Promise.all([
        this.registerImageVariant(
          input,
          bucket,
          paths.storagePath,
          optimized.full.buffer,
          quotaReservationId,
        ),
        this.registerImageVariant(
          input,
          bucket,
          paths.mediumPath,
          optimized.medium.buffer,
        ),
        this.registerImageVariant(
          input,
          bucket,
          paths.thumbnailPath,
          optimized.thumbnail.buffer,
        ),
      ]);
      if (quotaReservationId) await this.quotas?.confirm(quotaReservationId);

      return {
        fileName: this.withWebpExtension(input.fileName),
        fileUrl,
        storagePath: paths.storagePath,
        mediumUrl,
        mediumPath: paths.mediumPath,
        thumbnailUrl,
        thumbnailPath: paths.thumbnailPath,
        mimeType: optimized.full.mimeType,
        size: optimized.full.size,
        originalSize: optimized.originalSize,
        width: optimized.full.width,
        height: optimized.full.height,
        thumbnailSize: optimized.thumbnail.size,
      };
    } catch (error) {
      await this.removeManyFromBucket(bucket, uploadedPaths);
      await this.storedFiles?.markDeleted(uploadedPaths);
      if (quotaReservationId)
        await this.quotas?.requireReconciliation(quotaReservationId, error);
      throw error;
    }
  }

  private async uploadPrivateBuffer(
    bucket: string,
    storagePath: string,
    content: Buffer,
    contentType: string,
  ) {
    const { error } = await this.supabase.admin.storage
      .from(bucket)
      .upload(storagePath, content, {
        contentType,
        upsert: false,
      });

    if (error) {
      if (this.isBucketNotFoundError(error)) {
        throw new ServiceUnavailableException(
          `Supabase Storage bucket "${bucket}" was not found. Fiscal documents require this private bucket.`,
        );
      }
      throw new InternalServerErrorException(
        `Supabase Storage fiscal upload failed: ${error.message}`,
      );
    }
  }

  private async removeFromBucket(bucket: string, storagePath?: string | null) {
    if (!storagePath) {
      return;
    }

    await this.supabase.admin.storage
      .from(bucket)
      .remove([storagePath])
      .catch(() => undefined);
  }

  private async removeManyFromBucket(
    bucket: string,
    paths: Array<string | null | undefined>,
  ) {
    const uniquePaths = [
      ...new Set(paths.filter((path): path is string => Boolean(path))),
    ];
    if (!uniquePaths.length) return;
    await this.supabase.admin.storage
      .from(bucket)
      .remove(uniquePaths)
      .catch(() => undefined);
  }

  private assertImage(file: UploadFile, maxSizeBytes: number) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Nenhum arquivo de imagem foi enviado.');
    }

    if ((file.size ?? file.buffer.length) > maxSizeBytes) {
      throw new BadRequestException(
        `Imagem excede o limite de ${Math.round(maxSizeBytes / 1024 / 1024)}MB.`,
      );
    }
  }

  private assertExpenseFile(file: UploadFile, maxSizeBytes: number) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Nenhum arquivo de despesa foi enviado.');
    }

    const fileType = file.mimetype
      ? ALLOWED_EXPENSE_TYPES.get(file.mimetype)
      : undefined;
    if (!fileType) {
      throw new BadRequestException(
        'Formato invalido. Use imagem JPEG, PNG, WEBP, GIF, PDF, DOC ou DOCX.',
      );
    }

    if ((file.size ?? file.buffer.length) > maxSizeBytes) {
      throw new BadRequestException(
        `Arquivo excede o limite de ${Math.round(maxSizeBytes / 1024 / 1024)}MB.`,
      );
    }

    return fileType;
  }

  private assertFileSignature(file: UploadFile, fileType: ExpenseFileType) {
    const buffer = file.buffer!;
    const isPdf = buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    const isLegacyDoc =
      buffer.length >= 8 &&
      buffer
        .subarray(0, 8)
        .equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    const isZip =
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      [0x03, 0x05, 0x07].includes(buffer[2]) &&
      [0x04, 0x06, 0x08].includes(buffer[3]);
    const isDocxMime =
      file.mimetype ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const zipText = isZip ? buffer.toString('latin1') : '';
    const hasDocxStructure =
      isZip &&
      zipText.includes('[Content_Types].xml') &&
      zipText.includes('word/');

    const valid =
      (fileType === ExpenseFileType.pdf && isPdf) ||
      (fileType === ExpenseFileType.word &&
        (isLegacyDoc || (isDocxMime && hasDocxStructure)));
    if (!valid) {
      throw new BadRequestException(
        'O conteudo do arquivo nao corresponde ao formato PDF, DOC ou DOCX informado.',
      );
    }
  }

  private cleanFileName(value: string) {
    const cleaned = value
      .trim()
      .replace(/[/\\?%*:|"<>]/g, '-')
      .replace(/\s+/g, '-')
      .slice(0, 160);

    return cleaned || 'pet-photo';
  }

  private extensionFromMime(mime?: string) {
    if (mime === 'image/png') return '.png';
    if (mime === 'image/webp') return '.webp';
    if (mime === 'image/gif') return '.gif';
    if (mime === 'application/pdf') return '.pdf';
    if (mime === 'application/msword') return '.doc';
    if (
      mime ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )
      return '.docx';
    return '.jpg';
  }

  private withWebpExtension(fileName: string) {
    return `${fileName.replace(/\.[^.]+$/, '') || 'image'}.webp`;
  }

  private isBucketNotFoundError(error: {
    message?: string;
    statusCode?: string | number;
    status?: string | number;
  }) {
    const message = error.message?.toLowerCase() ?? '';
    return (
      message.includes('bucket not found') ||
      (message.includes('bucket') && message.includes('not found')) ||
      error.statusCode === '404' ||
      error.statusCode === 404 ||
      error.status === '404' ||
      error.status === 404
    );
  }

  private async createSignedUrl(
    bucket: string,
    storagePath: string,
    downloadName?: string,
  ) {
    const ttl = this.signedUrlTtl();
    const target = this.supabase.admin.storage.from(bucket);
    const { data, error } = downloadName
      ? await target.createSignedUrl(storagePath, ttl, {
          download: downloadName,
        })
      : await target.createSignedUrl(storagePath, ttl);

    if (error || !data?.signedUrl) {
      throw new InternalServerErrorException(
        `Supabase Storage signed URL failed: ${error?.message || 'missing signed URL'}`,
      );
    }
    await this.storedFiles?.touch(storagePath);

    return data.signedUrl;
  }

  private signedUrlTtl() {
    const configured = Number(process.env.UPLOAD_SIGNED_URL_TTL_SECONDS || 600);
    return Number.isFinite(configured)
      ? Math.min(3600, Math.max(60, Math.round(configured)))
      : 600;
  }

  private registerImageVariant(
    input: {
      tenantId: string;
      branchId: string;
      ownerProfileId?: string | null;
      module: string;
      targetType: string;
      targetId: string;
      fileName: string;
    },
    bucket: string,
    storagePath: string,
    buffer: Buffer,
    quotaReservationId?: string,
  ) {
    return this.storedFiles?.register({
      tenantId: input.tenantId,
      branchId: input.branchId,
      ownerProfileId: input.ownerProfileId,
      module: input.module,
      targetType: input.targetType,
      targetId: input.targetId,
      bucket,
      storagePath,
      originalName: input.fileName,
      mimeType: 'image/webp',
      buffer,
      visibility: this.useSignedUrls
        ? StoredFileVisibility.SIGNED_ONLY
        : StoredFileVisibility.PUBLIC,
      scanStatus: StoredFileScanStatus.NOT_REQUIRED,
      quotaReservationId,
    });
  }

  private imageVariantPaths(basePath: string) {
    return {
      storagePath: `${basePath}-optimized.webp`,
      mediumPath: `${basePath}-medium.webp`,
      thumbnailPath: `${basePath}-thumb.webp`,
    };
  }

  private prepareImage(
    input: {
      tenantId: string;
      branchId: string;
      ownerProfileId?: string | null;
      file: UploadFile;
    },
    objectKeys: string[],
    outputFiles: number,
  ) {
    return this.imageCoordinator.run(input.tenantId, async () => {
      // RC-008 has no resize operation. Reserve the configured maximum output
      // before libvips starts; this is conservative and never under-reserves.
      const maxOutputBytes =
        Number(process.env.IMAGE_MAX_OPTIMIZED_SIZE_MB || 3) *
        1024 *
        1024 *
        outputFiles;
      const reservation = await this.quotas?.reserve({
        tenantId: input.tenantId,
        branchId: input.branchId,
        ownerProfileId: input.ownerProfileId,
        incomingBytes: maxOutputBytes,
        incomingFiles: outputFiles,
        idempotencyKey: randomUUID(),
        objectKeys,
      });
      try {
        const optimized = await measureProductStage('imageProcessing', async () => this.imageOptimizer.optimize(input.file));
        return { optimized, reservation };
      } catch (error) {
        if (reservation) await this.quotas?.release(reservation.id);
        throw error;
      }
    });
  }
}
