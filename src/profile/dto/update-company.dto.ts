import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class UpdateCompanyDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(30, {
    message: 'O nome do negócio deve ter no máximo 30 caracteres.',
  })
  empresa?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  cnpj?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== '')
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== '')
  @IsString()
  @MinLength(10)
  @MaxLength(40)
  contato?: string;
}
