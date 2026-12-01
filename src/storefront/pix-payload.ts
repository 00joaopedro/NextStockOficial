import { BadRequestException } from '@nestjs/common';

function field(id: string, value: string) {
  const length = Buffer.byteLength(value, 'utf8');
  if (length > 99) throw new BadRequestException('Dados Pix excedem o limite.');
  return id + String(length).padStart(2, '0') + value;
}

export function crc16(value: string) {
  let crc = 0xffff;
  for (const byte of Buffer.from(value, 'utf8')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function buildPixPayload(input: {
  key: string;
  receiverName: string;
  receiverCity: string;
  totalCents: number;
  reference: string;
}) {
  if (!Number.isSafeInteger(input.totalCents) || input.totalCents <= 0) {
    throw new BadRequestException('Valor do pedido inválido para Pix.');
  }
  const txid = input.reference.replace(/[^A-Za-z0-9]/g, '');
  if (!txid || txid.length > 25)
    throw new BadRequestException('Referência Pix inválida.');
  const payload = [
    field('00', '01'),
    field('01', '11'),
    field('26', field('00', 'br.gov.bcb.pix') + field('01', input.key)),
    field('52', '0000'),
    field('53', '986'),
    field('54', (input.totalCents / 100).toFixed(2)),
    field('58', 'BR'),
    field('59', input.receiverName),
    field('60', input.receiverCity),
    field('62', field('05', txid)),
    '6304',
  ].join('');
  return payload + crc16(payload);
}
