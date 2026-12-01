import { buildPixPayload, crc16 } from './pix-payload';

describe('Pix BR Code', () => {
  it('usa o vetor de referência CRC16-CCITT e protege o valor e a referência', () => {
    expect(crc16('123456789')).toBe('29B1');
    const payload = buildPixPayload({
      key: 'pix@example.com',
      receiverName: 'LOJA TESTE',
      receiverCity: 'BELEM',
      totalCents: 125050,
      reference: 'NS-0123456789ABCDEF',
    });
    expect(payload).toContain('54071250.50');
    expect(payload).toContain('br.gov.bcb.pix');
    expect(payload).toContain('NS0123456789ABCDEF');
    expect(payload.slice(-4)).toBe(crc16(payload.slice(0, -4)));
    const fields = new Map<string, string>();
    let position = 0;
    while (position < payload.length) {
      const id = payload.slice(position, position + 2);
      const length = Number(payload.slice(position + 2, position + 4));
      fields.set(id, payload.slice(position + 4, position + 4 + length));
      position += length + 4;
    }
    expect(position).toBe(payload.length);
    expect(fields.get('53')).toBe('986');
    expect(fields.get('59')).toBe('LOJA TESTE');
  });

  it.each([0, -1, 0.5, NaN])('rejeita valor inválido %s', (totalCents) => {
    expect(() =>
      buildPixPayload({
        key: 'test@example.com',
        receiverName: 'LOJA',
        receiverCity: 'BELEM',
        reference: 'NS-TEST',
        totalCents,
      }),
    ).toThrow();
  });
});
