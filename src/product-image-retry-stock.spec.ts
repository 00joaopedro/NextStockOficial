import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';
const source = readFileSync(
  join(__dirname, '../public/Js/csp-extracted/cadastro-inline1.js'),
  'utf8',
);
function functionSource(name: string, next: string) {
  return source.slice(
    source.indexOf(`    ${name}`),
    source.indexOf(`    ${next}`, source.indexOf(`    ${name}`)),
  );
}
describe('image retry preserves concurrent stock changes', () => {
  async function run(edited: Record<string, unknown> = {}, patchFails = false) {
    const baseline = { nome: 'Original', quantidade: 10, descricao: 'Old' };
    let stock = 9; // One unit was sold after the form was saved.
    const apiFetch = jest.fn((_path: string, request: { body: string }) => {
      if (patchFails) return Promise.reject(new Error('offline'));
      const patch = JSON.parse(request.body) as { quantidade?: number };
      if (patch.quantidade !== undefined) stock = patch.quantidade;
      return Promise.resolve({});
    });
    const upload = jest.fn().mockResolvedValue({ falhas: [] });
    const ctx = {
      produtoEmEdicaoId: 'product',
      produtoSalvoSnapshot: { ...baseline },
      obterDadosFormulario: () => ({ ...baseline, ...edited }),
      executarAlteracao: (_label: string, work: () => Promise<unknown>) =>
        work(),
      validarObrigatorios: () => true,
      sessaoAutenticada: true,
      selectedBranch: { id: 'branch' },
      exigirAlteracaoPermitida: () => undefined,
      montarPayloadProduto: (value: unknown) => value,
      apiFetch,
      enviarImagensProduto: upload,
    };
    runInNewContext(
      functionSource(
        'function camposProdutoAlterados',
        'async function atualizarProduto',
      ) +
        functionSource(
          'async function atualizarProduto',
          'async function deletarProduto',
        ) +
        '\nthis.update = atualizarProduto;',
      ctx,
    );
    const update = (ctx as typeof ctx & { update: () => Promise<unknown> })
      .update;
    if (patchFails) await expect(update()).rejects.toThrow('offline');
    else await update();
    return { stock, apiFetch, upload, ctx };
  }
  it('uploads pending images without PATCH or restoring sold stock', async () => {
    const result = await run();
    expect(result.stock).toBe(9);
    expect(result.apiFetch).not.toHaveBeenCalled();
    expect(result.upload).toHaveBeenCalledWith('product', true);
  });
  it('PATCHes only an edited description and leaves stock untouched', async () => {
    const result = await run({ descricao: 'New' });
    expect(JSON.parse(result.apiFetch.mock.calls[0][1].body)).toEqual({
      descricao: 'New',
    });
    expect(result.stock).toBe(9);
  });
  it('still permits an explicit quantity edit', async () => {
    const result = await run({ quantidade: 8 });
    expect(result.stock).toBe(8);
  });
  it('does not advance the baseline or upload images after a failed PATCH', async () => {
    const result = await run({ descricao: 'New' }, true);
    expect(result.ctx.produtoSalvoSnapshot.descricao).toBe('Old');
    expect(result.upload).not.toHaveBeenCalled();
  });
});
