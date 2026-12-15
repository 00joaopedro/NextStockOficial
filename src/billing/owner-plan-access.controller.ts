import {
  Body,
  Controller,
  Header,
  Post,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Request } from '../common/http-types';
import { CsrfOriginGuard } from '../security/csrf-origin.guard';
import { BillingExempt } from './billing-exempt.decorator';
import { OwnerPlanAccessGuard } from './owner-plan-access.guard';
import { OwnerPlanAccessService } from './owner-plan-access.service';

class LookupOwnerPlanDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

class ChangeOwnerPlanDto extends LookupOwnerPlanDto {
  @IsUUID()
  profileId!: string;

  @IsUUID()
  tenantId!: string;

  @IsIn(['grant', 'revoke'])
  action!: 'grant' | 'revoke';

  @IsInt()
  @Min(0)
  revision!: number;

  @ValidateIf(
    ({ subscriptionVersion }: ChangeOwnerPlanDto) =>
      subscriptionVersion !== null,
  )
  @IsString()
  @MaxLength(64)
  subscriptionVersion!: string | null;
}

@Controller('owner/plan-access')
@BillingExempt()
@UseGuards(JwtAuthGuard, OwnerPlanAccessGuard, CsrfOriginGuard)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class OwnerPlanAccessController {
  constructor(private readonly access: OwnerPlanAccessService) {}

  @Post('lookup')
  @Header('Cache-Control', 'no-store')
  lookup(@Body() body: LookupOwnerPlanDto) {
    return this.access.lookup(body.email);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  change(@Req() request: Request, @Body() body: ChangeOwnerPlanDto) {
    return this.access.change(request.user!.id, body);
  }
}
