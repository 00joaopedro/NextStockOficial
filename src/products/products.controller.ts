import {
  hasFirebirdReader,
  inspectFirebird,
  FIREBIRD_IMPORT_MAX_BYTES,
} from './import/firebird-import';
import {
  inspectProductSqlite,
  SQLITE_IMPORT_MAX_BYTES,
} from './import/sqlite-import';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { FastifyFileInterceptor } from '../common/fastify-file.interceptor';
import type { CompatibleReply, Request } from '../common/http-types';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { BranchContextGuard } from '../tenancy/branch-context.guard';
import { RequireTenantContext } from '../tenancy/tenant-context.decorator';
import { ImportProductsDto } from './dto/import-products.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { CreateProductImagesDto } from './dto/product-image.dto';
import { ProductLookupQueryDto } from './dto/product-lookup-query.dto';
import { ProductQueryDto } from './dto/product-query.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductsService } from './products.service';
import {
  PublicRateLimitGuard,
  RateLimit,
} from '../security/public-rate-limit.guard';

@Controller('products')
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get('lookup')
  @Roles(Role.Admin, Role.Vendedor)
  @UseGuards(JwtAuthGuard, RolesGuard, BranchContextGuard)
  @RequireTenantContext({ requireBranch: true })
  lookup(
    @Req() req: Request,
    @Query() query: ProductLookupQueryDto,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.lookupForPos(
      req.user,
      query,
      selectedBranchId,
      devContextMode,
    );
  }

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  findAll(
    @Req() req: Request,
    @Query() query: ProductQueryDto,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.findAll(
      req.user,
      query,
      selectedBranchId,
      devContextMode,
    );
  }

  @Get('import/capabilities')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard, BranchContextGuard)
  @RequireTenantContext({
    requireBranch: true,
    writable: true,
    allowedRoles: [Role.Admin],
  })
  importCapabilities() {
    return { firebird: hasFirebirdReader() };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @UseGuards(OptionalJwtAuthGuard)
  findOne(
    @Req() req: Request,
    @Param('id') id: string,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.findOne(
      req.user,
      id,
      selectedBranchId,
      devContextMode,
    );
  }

  @Get(':id/images/:imageId/url')
  @UseGuards(OptionalJwtAuthGuard)
  async resolveImageUrl(
    @Req() req: Request,
    @Res() reply: CompatibleReply,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Query('branchId') branchId: string | undefined,
    @Headers('x-nextstock-dev-context') devContextMode: string | undefined,
  ) {
    const url = await this.productsService.resolveImageUrl(
      req.user,
      id,
      imageId,
      branchId,
      devContextMode,
    );
    return reply.header('location', url).code(302).send();
  }

  @Post('import/firebird')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard, BranchContextGuard, PublicRateLimitGuard)
  @RequireTenantContext({
    requireBranch: true,
    writable: true,
    allowedRoles: [Role.Admin],
  })
  @RateLimit({ max: 12, windowMs: 60_000 })
  @UseInterceptors(
    FastifyFileInterceptor('file', {
      limits: { fileSize: FIREBIRD_IMPORT_MAX_BYTES, files: 1 },
    }),
  )
  inspectFirebirdFile(
    @UploadedFile() file: { buffer: Buffer },
    @Query('table') table?: string,
  ) {
    return inspectFirebird(file?.buffer, table);
  }

  @Post('import/sqlite')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard, BranchContextGuard, PublicRateLimitGuard)
  @RequireTenantContext({
    requireBranch: true,
    writable: true,
    allowedRoles: [Role.Admin],
  })
  @RateLimit({ max: 20, windowMs: 60_000 })
  @UseInterceptors(
    FastifyFileInterceptor('file', {
      limits: { fileSize: SQLITE_IMPORT_MAX_BYTES, files: 1 },
    }),
  )
  inspectSqlite(
    @UploadedFile() file: { buffer: Buffer },
    @Query('table') table?: string,
  ) {
    return inspectProductSqlite(file?.buffer, table);
  }

  @Post('import')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard, BranchContextGuard)
  @RequireTenantContext({ requireBranch: true })
  importBatch(
    @Req() req: Request,
    @Body() body: ImportProductsDto,
    @Headers('idempotency-key') idempotencyKey: string,
    @Headers('x-nextstock-branch-id') branchId?: string,
  ) {
    return this.productsService.importBatch(
      req.user,
      body,
      idempotencyKey,
      branchId,
    );
  }

  @Post()
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard)
  create(
    @Req() req: Request,
    @Body() body: CreateProductDto,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.create(
      req.user,
      body,
      selectedBranchId,
      devContextMode,
    );
  }

  @Patch(':id')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard)
  update(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateProductDto,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.update(
      req.user,
      id,
      body,
      selectedBranchId,
      devContextMode,
    );
  }

  @Delete(':id')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard)
  remove(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.remove(
      req.user,
      id,
      selectedBranchId,
      devContextMode,
    );
  }

  @Post(':id/images')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard)
  addImages(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateProductImagesDto,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.addImages(
      req.user,
      id,
      body,
      selectedBranchId,
      devContextMode,
    );
  }

  @Post(':id/images/batch')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard, PublicRateLimitGuard)
  @RateLimit({ max: 20, windowMs: 60_000 })
  async uploadImageBatch(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    const request = req as Request & {
      parts(options: object): AsyncIterable<{
        type: string;
        fieldname: string;
        filename: string;
        mimetype: string;
        toBuffer(): Promise<Buffer>;
      }>;
    };
    const files: Array<{
      key: string;
      file: {
        buffer: Buffer;
        size: number;
        mimetype: string;
        originalname: string;
      };
    }> = [];
    for await (const part of request.parts({
      limits: {
        files: 3,
        fields: 0,
        parts: 3,
        fileSize:
          Number(process.env.PRODUCT_IMAGE_MAX_SIZE_MB || 5) * 1024 * 1024,
      },
    })) {
      if (part.type !== 'file')
        throw new BadRequestException('Envie somente imagens.');
      const buffer = await part.toBuffer();
      files.push({
        key: part.fieldname,
        file: {
          buffer,
          size: buffer.length,
          mimetype: part.mimetype,
          originalname: part.filename,
        },
      });
    }
    return this.productsService.uploadImageBatch(
      req.user,
      id,
      files,
      selectedBranchId,
      devContextMode,
    );
  }

  @Post(':id/images/upload')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @UseGuards(PublicRateLimitGuard)
  @RateLimit({ max: 20, windowMs: 60_000 })
  @UseInterceptors(
    FastifyFileInterceptor('file', {
      limits: {
        fileSize:
          Number(process.env.PRODUCT_IMAGE_MAX_SIZE_MB || 5) * 1024 * 1024,
        files: 1,
      },
    }),
  )
  uploadImage(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: any,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('idempotency-key') uploadKey?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.uploadImage(
      req.user,
      id,
      file,
      selectedBranchId,
      devContextMode,
      uploadKey,
    );
  }

  @Delete(':id/images/:imageId')
  @Roles(Role.Admin)
  @UseGuards(JwtAuthGuard, RolesGuard)
  removeImage(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @Headers('x-nextstock-branch-id') selectedBranchId?: string,
    @Headers('x-nextstock-dev-context') devContextMode?: string,
  ) {
    return this.productsService.removeImage(
      req.user,
      id,
      imageId,
      selectedBranchId,
      devContextMode,
    );
  }
}
