import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PixKeyType } from '@prisma/client';

export class PixSettingsRevisionDto {
  @IsOptional()
  @IsUUID()
  revision?: string | null;
}

export class UpdatePixSettingsDto extends PixSettingsRevisionDto {
  @IsEnum(PixKeyType)
  keyType!: PixKeyType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(254)
  key!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(25)
  receiverName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(15)
  receiverCity!: string;
}
