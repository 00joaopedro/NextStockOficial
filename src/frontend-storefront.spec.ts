import { readFileSync } from 'fs';
import { join } from 'path';

describe('public storefront frontend isolation', () => {
  const html = readFileSync(join(process.cwd(), 'public', 'loja.html'), 'utf8');
  const script = readFileSync(
    join(process.cwd(), 'public', 'storefront.js'),
    'utf8',
  );

  it('carrega somente o bundle público e não inclui a sessão administrativa', () => {
    expect(html).toContain('/storefront.js');
    expect(html).not.toMatch(/sidebar|session-state|dashboard/i);
    expect(script).toContain("credentials: 'omit'");
  });

  it('envia método e quantidades sem aceitar preço ou escopo do navegador', () => {
    const payload = script.slice(
      script.indexOf('  function checkoutPayload()'),
      script.indexOf('  async function checkout('),
    );
    expect(payload).toContain('productSlug: item.slug');
    expect(payload).toContain('quantity: item.quantity');
    expect(payload).toContain('paymentMethod');
    expect(payload).not.toMatch(/priceCents|totalCents|tenantId|branchId/);
  });

  it('mantém a mesma solicitação para retomar após falha de rede', () => {
    expect(script).toContain('persist(attemptKey, attempt)');
    expect(script).toContain("'Idempotency-Key': attempt.id");
    expect(script).toContain('JSON.stringify(attempt.payload)');
    expect(script).toContain('if (!attempt)');
    expect(html).toContain('id="resumeCheckout"');
  });

  it('mantém comprovante opcional e conteúdo dinâmico sem HTML injetado', () => {
    expect(html).toContain('Anexar comprovante (opcional)');
    expect(html).toContain('Escolher da galeria');
    expect(html).toContain('Escolher arquivo/PDF');
    expect(html).not.toContain(' capture=');
    expect(html).toContain('id="pixCopyPaste" readonly');
    expect(script).toContain('textContent');
    expect(script).not.toContain('innerHTML');
    expect(script).toContain("'x-storefront-order-token': entry.token");
  });
});
