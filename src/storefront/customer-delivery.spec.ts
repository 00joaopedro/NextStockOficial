import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateOrderDto } from '../orders/dto/create-order.dto';
import { CreateGuestOrderDto } from './dto/storefront-public.dto';
const address = {
  postalCode: '68500-000',
  state: 'PA',
  city: 'Maraba',
  neighborhood: 'Centro',
  street: 'Rua A',
  number: '10',
  complement: '',
};
describe('Customer address persistence contract', () => {
  it('validates the private address and allows optional complement', async () => {
    const dto = plainToInstance(CreateOrderDto, { deliveryAddress: address });
    expect(
      (await validate(dto)).filter((e) => e.property === 'deliveryAddress'),
    ).toHaveLength(0);
  });
  it('validates public pickup contact address when present', async () => {
    const dto = plainToInstance(CreateGuestOrderDto, {
      fulfillmentType: 'pickup',
      deliveryAddress: { ...address, state: 'INVALID' },
    });
    expect(
      (await validate(dto)).some((e) => e.property === 'deliveryAddress'),
    ).toBe(true);
  });
  it('rejects missing delivery address', async () => {
    const dto = plainToInstance(CreateGuestOrderDto, {
      fulfillmentType: 'delivery',
    });
    expect(
      (await validate(dto)).some((e) => e.property === 'deliveryAddress'),
    ).toBe(true);
  });
});
