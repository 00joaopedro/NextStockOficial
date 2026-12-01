import { readFileSync } from 'fs';
import { join } from 'path';
import { runInNewContext } from 'vm';

const script = readFileSync(join(process.cwd(), 'public/Js/perfil.js'), 'utf8');
const pixFunctions = script.slice(
  script.indexOf('  function renderPixSettings()'),
  script.indexOf('  async function loadProductionTestCapability()'),
);
const saved = {
  revision: 'revision-a',
  keyType: 'EMAIL',
  key: 'pix@example.com',
  receiverName: 'LOJA',
  receiverCity: 'BELEM',
};

function setup() {
  const el: any = {};
  for (const name of [
    'pixForm',
    'pixEdit',
    'pixType',
    'pixKey',
    'pixName',
    'pixCity',
    'pixSummary',
    'pixStatus',
  ]) {
    el[name] = { value: '', textContent: '', hidden: false, focus: jest.fn() };
  }
  const state: any = {
    pix: null,
    pixLoaded: false,
    canManage: true,
    selectedBranch: { name: 'Filial A' },
    busy: false,
    preview: false,
  };
  const api = jest.fn();
  const message = jest.fn();
  const permissions = jest.fn();
  const confirm = jest.fn().mockReturnValue(true);
  const busy = (value: boolean) => {
    state.busy = value;
  };
  const runtime: any = {
    el,
    state,
    api,
    message,
    permissions,
    confirm,
    busy,
    $: () => ({ textContent: '' }),
    clean: (s: string) => s.trim(),
  };
  runInNewContext(pixFunctions, runtime);
  return { ...runtime };
}

describe('Perfil Pix frontend', () => {
  it('carrega, permite edição e envia a revisão salva', async () => {
    const app = setup();
    app.api.mockResolvedValueOnce({ pix: saved });
    await app.loadPixSettings();
    expect(app.state.pixLoaded).toBe(true);
    expect(app.el.pixEdit.textContent).toBe('Editar chave Pix');
    expect(app.el.pixKey.value).toBe(saved.key);
    app.el.pixKey.value = 'novo@example.com';
    app.api.mockResolvedValueOnce({
      pix: { ...saved, key: 'novo@example.com', revision: 'revision-b' },
    });
    await app.savePixSettings({ preventDefault() {} });
    expect(JSON.parse(app.api.mock.calls[1][1].body)).toMatchObject({
      revision: 'revision-a',
      key: 'novo@example.com',
    });
    expect(app.state.pix.revision).toBe('revision-b');
    expect(app.el.pixForm.hidden).toBe(true);
    expect(app.state.busy).toBe(false);
  });

  it('bloqueia gravação após falha de leitura e permite tentar novamente', async () => {
    const app = setup();
    app.api.mockRejectedValueOnce(new Error('offline'));
    await expect(app.loadPixSettings()).rejects.toThrow('offline');
    expect(app.state.pixLoaded).toBe(false);
    await app.savePixSettings({ preventDefault() {} });
    expect(app.api).toHaveBeenCalledTimes(1);
    app.api.mockResolvedValueOnce({ pix: null });
    await app.loadPixSettings();
    expect(app.state.pixLoaded).toBe(true);
    expect(app.el.pixEdit.textContent).toBe('Cadastrar chave Pix');
  });

  it('atualiza configuração no conflito e solicita confirmação antes de excluir', async () => {
    const app = setup();
    app.state.pixLoaded = true;
    app.state.pix = saved;
    app.api
      .mockRejectedValueOnce({ status: 409, message: 'Atualize os dados.' })
      .mockResolvedValueOnce({ pix: { ...saved, revision: 'revision-b' } });
    await app.savePixSettings({ preventDefault() {} });
    expect(app.state.pix.revision).toBe('revision-b');
    app.confirm.mockReturnValueOnce(false);
    await app.deletePixSettings();
    expect(app.api).toHaveBeenCalledTimes(2);
    app.api.mockResolvedValueOnce({ pix: null });
    await app.deletePixSettings();
    expect(app.api.mock.calls[2][1].method).toBe('DELETE');
    expect(JSON.parse(app.api.mock.calls[2][1].body)).toEqual({
      revision: 'revision-b',
    });
    expect(app.state.pix).toBeNull();
    expect(app.el.pixKey.value).toBe('');
  });

  it('não grava em visualização nem durante uma gravação em andamento', async () => {
    const app = setup();
    app.state.pixLoaded = true;
    app.state.preview = true;
    await app.savePixSettings({ preventDefault() {} });
    app.state.preview = false;
    app.state.busy = true;
    await app.savePixSettings({ preventDefault() {} });
    expect(app.api).not.toHaveBeenCalled();
  });
});
