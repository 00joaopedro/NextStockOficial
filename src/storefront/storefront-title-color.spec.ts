import 'reflect-metadata';
import { validate } from 'class-validator';
import { UpsertStorefrontDto } from './dto/storefront-admin.dto';

describe('Public store title color validation', () => {
  it.each(['#000000', '#ffffff', '#12Ab9F', undefined])(
    'accepts safe color %s',
    async (titleColor) => {
      const dto = Object.assign(new UpsertStorefrontDto(), { titleColor });
      expect(
        (await validate(dto)).filter((e) => e.property === 'titleColor'),
      ).toHaveLength(0);
    },
  );
  it.each([
    'red',
    '#fff',
    '#1234567',
    'url(https://bad.test)',
    '<script>',
    '#000000;background:red',
  ])('rejects non-hex input %s', async (titleColor) => {
    const dto = Object.assign(new UpsertStorefrontDto(), { titleColor });
    expect((await validate(dto)).some((e) => e.property === 'titleColor')).toBe(
      true,
    );
  });
});
