import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsDefined,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MinLength,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { FulfillmentType, OrderPaymentMethod } from '@prisma/client';
import { IsStorefrontPhone } from '../storefront-phone.validator';

export class PublicProductsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page?: number;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsString() @MaxLength(80) category?: string;
  @IsOptional() @IsString() @MaxLength(100) brand?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2147483647) maxPriceCents?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(40) limit?: number;
  @IsOptional() @IsString() @MaxLength(200) cursor?: string;
}
class GuestOrderItemDto {
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  @MaxLength(80)
  productSlug!: string;
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(9999)
  quantity!: number;
}
export class DeliveryAddressDto {
  @IsString() @MinLength(1) @MaxLength(12) postalCode!: string;
  @IsString() @MinLength(1) @MaxLength(120) street!: string;
  @IsString() @MinLength(1) @MaxLength(20) number!: string;
  @IsOptional() @IsString() @MaxLength(80) complement?: string;
  @IsString() @MinLength(1) @MaxLength(80) neighborhood!: string;
  @IsString() @MinLength(1) @MaxLength(80) city!: string;
  @IsString() @Matches(/^[A-Za-z]{2}$/) state!: string;
}
export class CreateGuestOrderDto {
  @IsOptional()
  @IsEnum({ cash: OrderPaymentMethod.cash, pix: OrderPaymentMethod.pix })
  paymentMethod?: 'cash' | 'pix';

  @IsString() @MinLength(1) @MaxLength(120) customerName!: string;
  @IsString() @IsStorefrontPhone() customerPhone!: string;
  @IsOptional() @IsEmail() @MaxLength(160) customerEmail?: string;
  @IsEnum(FulfillmentType) fulfillmentType!: FulfillmentType;
  @ValidateIf(
    (value: CreateGuestOrderDto) =>
      value.fulfillmentType === FulfillmentType.delivery ||
      value.deliveryAddress !== undefined,
  )
  @IsDefined()
  @ValidateNested()
  @Type(() => DeliveryAddressDto)
  deliveryAddress?: DeliveryAddressDto;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => GuestOrderItemDto)
  items!: GuestOrderItemDto[];
}
