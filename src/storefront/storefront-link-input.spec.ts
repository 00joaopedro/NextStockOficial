import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpsertStorefrontDto } from './dto/storefront-admin.dto';
import { normalizePublicSlug } from './storefront-slug';
describe('Friendly public addresses', () => {
  it.each(['Maximus 4', 'MAXIMUS-4', 'Máximus_4'])(
    'normalizes %s before DTO validation',
    async (input) => {
      const dto = plainToInstance(UpsertStorefrontDto, { publicSlug: input });
      expect(dto.publicSlug).toBe('maximus-4');
      expect(
        (await validate(dto)).some((e) => e.property === 'publicSlug'),
      ).toBe(false);
    },
  );
  it('keeps normalization idempotent', () => {
    expect(normalizePublicSlug(normalizePublicSlug('Minha Loja 2'))).toBe(
      'minha-loja-2',
    );
  });
});
