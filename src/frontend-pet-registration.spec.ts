import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const source = readFileSync(
  join(__dirname, '../public/Js/clientePet.js'),
  'utf8',
);
const saveCode = source.slice(
  source.indexOf('  async function saveCliente('),
  source.indexOf('  async function loadAgendamentos('),
);
const listCode = source.slice(
  source.indexOf('  async function loadClientes('),
  source.indexOf('  function normalizeClient('),
);

function clientContext() {
  const newClient = { id: 'new-client', name: 'Novo', phone: '123', pets: [] };
  const apiFetch = jest.fn().mockResolvedValue({ client: newClient });
  const ctx = {
    apiFetch,
    URLSearchParams,
    clearTimeout,
    searchTimer: undefined,
    clientListRevision: 0,
    loadedClientSearch: '',
    selectedClientId: 'old-client',
    clientes: [
      { id: 'old-client', agendamentos: [{ id: 'old' }], animais: [] },
    ],
    clientesList: { innerHTML: '' },
    pesquisaCliente: { value: '' },
    normalizeClient: (client: { id: string; pets: unknown[] }) => ({
      id: client.id,
      animais: client.pets,
      agendamentos: [],
    }),
    ensureCanWrite: () => true,
    clientPayloadFromModal: () => ({ name: 'Novo', phone: '123' }),
    runMutation: (_: unknown, execute: () => Promise<void>) => execute(),
    closeClienteModal: jest.fn(),
    selectClient: jest.fn(),
    renderClientes: jest.fn(),
  };
  runInNewContext(
    listCode +
      saveCode +
      '\nthis.save = saveCliente; this.load = loadClientes;',
    ctx,
  );
  return ctx as typeof ctx & {
    save: () => Promise<void>;
    load: () => Promise<void>;
  };
}

it('creates a client in one HTTP call and opens the committed profile without loading appointments', async () => {
  const ctx = clientContext();
  await ctx.save();
  expect(ctx.apiFetch).toHaveBeenCalledTimes(1);
  expect(ctx.apiFetch).toHaveBeenCalledWith(
    '/api/pet-clients',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(ctx.clientes.map((client) => client.id)).toEqual([
    'new-client',
    'old-client',
  ]);
  expect(ctx.clientes[0]).toEqual({
    id: 'new-client',
    animais: [],
    agendamentos: [],
  });
  expect(ctx.selectClient).toHaveBeenCalledWith('new-client', false);
  expect(ctx.closeClienteModal).toHaveBeenCalledTimes(1);
});

it('ignores an older client list response after a successful creation', async () => {
  const ctx = clientContext();
  let finish!: (value: unknown) => void;
  ctx.apiFetch.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const oldList = ctx.load();
  await ctx.save();
  finish({ clients: [{ id: 'old-client', pets: [] }] });
  await oldList;
  expect(ctx.clientes.map((client) => client.id)).toEqual([
    'new-client',
    'old-client',
  ]);
  expect(ctx.selectClient).toHaveBeenCalledTimes(1);
});

it('leaves the old list and form intact if the server rejects creation', async () => {
  const ctx = clientContext();
  ctx.apiFetch.mockRejectedValueOnce(new Error('Falha'));
  await expect(ctx.save()).rejects.toThrow('Falha');
  expect(ctx.clientes.map((client) => client.id)).toEqual(['old-client']);
  expect(ctx.closeClienteModal).not.toHaveBeenCalled();
  expect(ctx.selectClient).not.toHaveBeenCalled();
});

it('keeps one mutation in flight and captures a single restricted diagnostic', async () => {
  const code = source.slice(
    source.indexOf('  async function runMutation('),
    source.indexOf('  function ensureCanWrite('),
  );
  const ctx = {
    mutationInFlight: false,
    pesquisaCliente: { disabled: false },
    performance,
    diagnosticEnabled: true,
    activeDiagnostic: null as null | { requests: unknown[] },
    diagnosticEntries: [] as unknown[],
    diagnosticButton: { hidden: true },
    setMutationBusy: jest.fn(),
    setWriteControls: jest.fn(),
    showAlertPopup: jest.fn(),
  };
  runInNewContext(code + '\nthis.run = runMutation;', ctx);
  const run = (
    ctx as typeof ctx & {
      run: (options: object, execute: () => Promise<void>) => Promise<boolean>;
    }
  ).run;
  let finish!: () => void;
  const action = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const options = {
    loading: 'Criando',
    success: 'Salvo',
    diagnostic: 'client-create',
  };
  const pending = run(options, action);
  expect(ctx.mutationInFlight).toBe(true);
  expect(ctx.pesquisaCliente.disabled).toBe(true);
  await expect(run(options, action)).resolves.toBe(false);
  expect(action).toHaveBeenCalledTimes(1);
  ctx.activeDiagnostic!.requests.push({ status: 201, durationMs: 10 });
  finish();
  await expect(pending).resolves.toBe(true);
  expect(ctx.diagnosticEntries).toEqual([
    expect.objectContaining({
      operation: 'client-create',
      outcome: 'success',
      totalMs: expect.any(Number),
    }),
  ]);
  expect(ctx.diagnosticButton.hidden).toBe(false);
  expect(ctx.mutationInFlight).toBe(false);
  expect(ctx.pesquisaCliente.disabled).toBe(false);
});

it('renders a newly created client without reloading the empty appointment list', async () => {
  const code = source.slice(
    source.indexOf('  async function selectClient('),
    source.indexOf('  function fillClientProfile('),
  );
  const ctx = {
    selectedClientId: 'previous',
    selectedPetId: 'old-pet',
    selectedScheduleId: 'old-schedule',
    renderClientes: jest.fn(),
    fillClientProfile: jest.fn(),
    renderPets: jest.fn(),
    fillAnimalSelect: jest.fn(),
    loadAgendamentos: jest.fn(),
    renderAgendamentos: jest.fn(),
  };
  runInNewContext(code + '\nthis.select = selectClient;', ctx);
  const select = (
    ctx as typeof ctx & {
      select: (id: string, load: boolean) => Promise<void>;
    }
  ).select;
  await select('new', false);
  expect(ctx.selectedClientId).toBe('new');
  expect(ctx.selectedPetId).toBeNull();
  expect(ctx.selectedScheduleId).toBeNull();
  expect(ctx.renderAgendamentos).toHaveBeenCalledTimes(1);
  expect(ctx.loadAgendamentos).not.toHaveBeenCalled();
});
