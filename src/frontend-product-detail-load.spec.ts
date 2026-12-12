import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';
const script = readFileSync(
  join(__dirname, '../public/Js/csp-extracted/cadastro-inline1.js'),
  'utf8',
);
const code = script.slice(
  script.indexOf('    async function confirmarConsultaProduto()'),
  script.indexOf('    async function cadastrarProduto()'),
);
function fixture() {
  const full = {
    id: 'p',
    descricao: 'complete',
    precoCusto: '12',
    imageMetadata: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
  };
  const ctx = {
    produtoSelecionadoConsulta: 0,
    operacaoEmAndamento: false,
    produtosConsulta: [{ id: 'p', imageMetadata: [{ id: 'a' }] }],
    consultaDetalheRequisicao: 0,
    selectedBranch: { id: 'branch' },
    lerSelectedBranch: () => ({ id: 'branch' }),
    btnOkConsulta: { disabled: false },
    apiFetch: jest.fn().mockResolvedValue({ product: full }),
    preencherFormulario: jest.fn(),
    fecharModalConsulta: jest.fn(),
    mostrarAlertaOperacao: jest.fn(),
    encodeURIComponent,
  };
  runInNewContext(code + '\nthis.confirm = confirmarConsultaProduto;', ctx);
  return {
    ctx,
    full,
    confirm: (ctx as typeof ctx & { confirm: () => Promise<void> }).confirm,
  };
}
describe('consultation loads complete scoped product details', () => {
  it('loads all three images and complete fields instead of the summary', async () => {
    const f = fixture();
    await f.confirm();
    expect(f.ctx.apiFetch).toHaveBeenCalledWith('/products/p', {
      cache: 'no-store',
    });
    expect(f.ctx.preencherFormulario).toHaveBeenCalledWith(f.full);
    expect(f.ctx.fecharModalConsulta).toHaveBeenCalled();
  });
  it('preserves the current form and keeps the modal open on detail failure', async () => {
    const f = fixture();
    f.ctx.apiFetch.mockRejectedValue(new Error('offline'));
    await f.confirm();
    expect(f.ctx.preencherFormulario).not.toHaveBeenCalled();
    expect(f.ctx.fecharModalConsulta).not.toHaveBeenCalled();
    expect(f.ctx.btnOkConsulta.disabled).toBe(false);
  });
  it('ignores a stale response after the selection has changed', async () => {
    const f = fixture();
    f.ctx.apiFetch.mockImplementation(() => {
      f.ctx.produtoSelecionadoConsulta = 1;
      return Promise.resolve({ product: f.full });
    });
    await f.confirm();
    expect(f.ctx.preencherFormulario).not.toHaveBeenCalled();
  });
});

describe('persisted image deletion', () => {
  class Target {
    dataset = { index: '0' };
    classList = { contains: () => true };
    disabled = false;
  }
  function deletion() {
    let handler: (event: { target: Target }) => Promise<void> = () =>
      Promise.resolve();
    const ctx = {
      imageList: {
        addEventListener: (_event: string, fn: typeof handler) => {
          handler = fn;
        },
      },
      HTMLElement: Target,
      operacaoEmAndamento: false,
      produtoEmEdicaoId: 'p',
      imagensSelecionadas: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      definirOperacaoEmAndamento: jest.fn(),
      exigirAlteracaoPermitida: jest.fn(),
      apiFetch: jest
        .fn<Promise<Record<string, never>>, [string, unknown?]>()
        .mockResolvedValue({}),
      renderizarListaImagens: jest.fn(),
      mostrarAlertaOperacao: jest.fn(),
    };
    const start = script.indexOf('    imageList.addEventListener("click"');
    runInNewContext(
      script.slice(
        start,
        script.indexOf('    btnConsultar.addEventListener', start),
      ),
      ctx,
    );
    return { ctx, click: () => handler({ target: new Target() }) };
  }
  it('removes one, two or all three images only after server confirmation', async () => {
    const f = deletion();
    await f.click();
    expect(f.ctx.imagensSelecionadas.map((x) => x.id)).toEqual(['b', 'c']);
    await f.click();
    expect(f.ctx.imagensSelecionadas.map((x) => x.id)).toEqual(['c']);
    await f.click();
    expect(f.ctx.imagensSelecionadas).toEqual([]);
    expect(f.ctx.apiFetch.mock.calls.map((call) => call[0])).toEqual([
      '/products/p/images/a',
      '/products/p/images/b',
      '/products/p/images/c',
    ]);
  });
  it('keeps all images visible after a refused deletion', async () => {
    const f = deletion();
    f.ctx.apiFetch.mockRejectedValue(new Error('denied'));
    await f.click();
    expect(f.ctx.imagensSelecionadas).toHaveLength(3);
    expect(f.ctx.mostrarAlertaOperacao).toHaveBeenCalled();
  });
});
