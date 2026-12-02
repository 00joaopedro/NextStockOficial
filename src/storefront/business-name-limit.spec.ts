import 'reflect-metadata';
import { validate } from 'class-validator';
import { RegisterDto } from '../auth/dto/register.dto';
import { UpdateCompanyDto } from '../profile/dto/update-company.dto';
import { UpsertStorefrontDto } from './dto/storefront-admin.dto';

describe('Business name limit across registration and profile', () => {
  it.each([
    [RegisterDto, 'companyName'],
    [UpdateCompanyDto, 'empresa'],
    [UpsertStorefrontDto, 'publicName'],
  ] as const)(
    'validates the 30 character boundary for %s.%s',
    async (Dto, field) => {
      for (const length of [30, 31]) {
        const dto = Object.assign(new Dto(), { [field]: 'A'.repeat(length) });
        const errors = await validate(dto);
        expect(errors.some((error) => error.property === field)).toBe(
          length === 31,
        );
      }
    },
  );
});
