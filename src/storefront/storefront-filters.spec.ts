import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { catalogBrands } from './storefront-filters';
import { PublicProductsQueryDto } from './dto/storefront-public.dto';

describe('Public catalog brand and price inputs', () => {
  it('groups casing and whitespace variants while retaining exact legacy values', () => {
    const groups = catalogBrands([
      { brand: ' Nike  Sports ' },
      { brand: 'NIKE SPORTS' },
      { brand: 'nike sports' },
      { brand: null },
      { brand: '  ' },
      { brand: 'Nike' },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.value === 'nike sports')?.variants).toEqual([
      ' Nike  Sports ',
      'NIKE SPORTS',
      'nike sports',
    ]);
    expect(groups.find((g) => g.value === 'nike sports')?.label).toBe(
      'Nike Sports',
    );
    expect(groups.find((g) => g.value === 'nike')?.variants).toEqual(['Nike']);
  });
  it.each(['-1', '1.5', 'abc', '2147483648', 'Infinity'])(
    'rejects invalid cents %s at the API boundary',
    async (maxPriceCents) => {
      expect(
        await validate(
          plainToInstance(PublicProductsQueryDto, { maxPriceCents }),
        ),
      ).not.toHaveLength(0);
    },
  );
  it.each(['0', '5000', '2147483647'])(
    'accepts integer cents %s including zero and the supported boundary',
    async (maxPriceCents) => {
      const dto = plainToInstance(PublicProductsQueryDto, {
        maxPriceCents,
        brand: ' NIKE ',
      });
      expect(await validate(dto)).toHaveLength(0);
      expect(dto.maxPriceCents).toBe(Number(maxPriceCents));
    },
  );
});
