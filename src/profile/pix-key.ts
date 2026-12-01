import { BadRequestException } from '@nestjs/common';
import { PixKeyType } from '@prisma/client';
import { isEmail, isUUID } from 'class-validator';

function validDocument(value: string, weights: number[]) {
  if (/^(\d)\1+$/.test(value)) return false;
  const calculate = (digits: string, factors: number[]) => {
    const sum = factors.reduce(
      (total, factor, index) => total + Number(digits[index]) * factor,
      0,
    );
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const base = value.slice(0, -2);
  const first = calculate(base, weights);
  const second = calculate(base + first, [weights[0] + 1, ...weights]);
  return value.endsWith(String(first) + second);
}

export function normalizePixKey(type: PixKeyType, value: string): string {
  let key = value.trim();
  let valid = false;
  switch (type) {
    case PixKeyType.CPF:
      key = key.replace(/[.\-]/g, '');
      valid =
        /^\d{11}$/.test(key) &&
        validDocument(key, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
      break;
    case PixKeyType.CNPJ:
      key = key.replace(/[.\/\-]/g, '');
      valid =
        /^\d{14}$/.test(key) &&
        validDocument(key, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
      break;
    case PixKeyType.EMAIL:
      key = key.toLowerCase();
      valid = isEmail(key) && key.length <= 77;
      break;
    case PixKeyType.PHONE:
      key = key.replace(/[()\s\-]/g, '');
      valid = /^\+[1-9]\d{1,14}$/.test(key);
      break;
    case PixKeyType.RANDOM:
      key = key.toLowerCase();
      valid = isUUID(key, '4');
      break;
  }
  if (!valid)
    throw new BadRequestException(
      'Chave Pix inválida para o tipo selecionado.',
    );
  return key;
}

export function normalizePixReceiver(value: string, maxLength: number): string {
  const cleaned = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  if (
    !cleaned ||
    cleaned.length > maxLength ||
    !/^[A-Z0-9 .\-]+$/.test(cleaned)
  ) {
    throw new BadRequestException('Nome ou cidade do recebedor inválidos.');
  }
  return cleaned;
}
