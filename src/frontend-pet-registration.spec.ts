import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const source = readFileSync(
  join(__dirname, '../public/Js/clientePet.js'),
  'utf8',
);
const clientCode =
  source.slice(
    source.indexOf('  function getSelectedClient('),
    source.indexOf('  function renderClientes('),
  ) +
  source.slice(
    source.indexOf('  async function loadClientPets('),
    source.indexOf('  function renderAgendamentos('),
  ) + source.slice(source.indexOf('  function deleteSelectedPet('), source.indexOf('  function updateSelectedPet('));

function clientContext() {
  const newClient = { id: 'new-client', name: 'Novo', phone: '123', pets: [] };
  const apiFetch = jest.fn().mockResolvedValue({ client: newClient });
  const fields = Array.from({ length: 7 }, () => ({
    value: '',
    focus: jest.fn(),
  }));
  const oldClient = {
    id: 'old-client',
    nomeCompleto: 'Antigo',
    telefone: '456',
    agendamentos: [{ id: 'old' }],
    animais: [],
  };
  const ctx = {
    apiFetch,
    URLSearchParams,
    clearTimeout,
    searchTimer: undefined,
    clientListRevision: 0,
    appointmentListRevision: 0,
    loadedClientSearch: '',
    selectedClient: null as typeof oldClient | null,
    creatingClient: false,
    selectedPetId: 'pet' as string | null,
    selectedScheduleId: 'schedule' as string | null,
    clientes: [oldClient],
    clientesList: { innerHTML: '' },
    agendamentoList: { innerHTML: '' },
    pesquisaCliente: { value: '' },
    clientProfileFields: fields,
    clientFormBaseline: fields.map((field) => field.value),
    perfilClienteNome: fields[0],
    perfilClienteTelefone: fields[1],
    perfilClienteBairro: fields[2],
    perfilClienteRua: fields[3],
    perfilClienteCep: fields[4],
    perfilClienteBloco: fields[5],
    perfilClienteNumeroCasa: fields[6],
    ensureCanWrite: jest.fn(() => true),
    mutationInFlight: false,
    runMutation: (_: unknown, execute: () => Promise<void>) => execute(),
    renderClientes: jest.fn(),
    renderPets: jest.fn(),
    fillAnimalSelect: jest.fn(),
    renderAgendamentos: jest.fn(),
    setWriteControls: jest.fn(),
    showAlertPopup: jest.fn(),
    showConfirmPopup: jest.fn(),
    window: {},
  };
  runInNewContext(
    clientCode +
      '\nthis.save = saveClientProfile; this.load = loadClientes; this.select = selectClient; this.start = startNewClient; this.removePet = deleteSelectedPet;',
    ctx,
  );
  return ctx as typeof ctx & {
    save: () => Promise<void>;
    load: () => Promise<void>;
    select: (id: string | null, appointments?: boolean) => Promise<void>;
    start: () => Promise<void>;
    removePet: () => void;
  };
}

async function draft(ctx: ReturnType<typeof clientContext>) {
  await ctx.start();
  ctx.perfilClienteNome.value = 'Novo';
  ctx.perfilClienteTelefone.value = '123';
}

it('loads the client list without auto-selecting or requesting appointments', async () => {
  const ctx = clientContext();
  ctx.apiFetch.mockResolvedValueOnce({
    clients: [{ id: 'old-client', name: 'Antigo', pets: [] }],
  });
  await ctx.select(null, false);
  await ctx.load();
  expect(ctx.clientes).toHaveLength(1);
  expect(ctx.selectedClient).toBeNull();
  expect(ctx.creatingClient).toBe(false);
  expect(ctx.clientProfileFields.map((field) => field.value)).toEqual(
    Array(7).fill(''),
  );
  expect(ctx.apiFetch).toHaveBeenCalledTimes(1);
  expect(ctx.apiFetch.mock.calls[0][0]).toContain('/api/pet-clients?');
});

it('Novo confirms unsaved changes and clears every field and related selection only after confirmation', async () => {
  const ctx = clientContext();
  await ctx.select('old-client', false);
  ctx.clientProfileFields.forEach((field) => {
    field.value = 'rascunho';
  });
  ctx.selectedPetId = 'pet';
  ctx.selectedScheduleId = 'schedule';
  await ctx.start();
  expect(ctx.showConfirmPopup).toHaveBeenCalledTimes(1);
  expect(ctx.selectedClient?.id).toBe('old-client');
  expect(ctx.perfilClienteNome.value).toBe('rascunho');
  await ctx.showConfirmPopup.mock.calls[0][2]();
  expect(ctx.creatingClient).toBe(true);
  expect(ctx.selectedClient).toBeNull();
  expect(ctx.selectedPetId).toBeNull();
  expect(ctx.selectedScheduleId).toBeNull();
  expect(ctx.clientProfileFields.map((field) => field.value)).toEqual(
    Array(7).fill(''),
  );
  expect(ctx.perfilClienteNome.focus).toHaveBeenCalledTimes(1);
  expect(ctx.apiFetch).not.toHaveBeenCalled();
});

it('creates a client in one HTTP call and opens the committed profile without loading appointments', async () => {
  const ctx = clientContext();
  await draft(ctx);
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
  expect(ctx.selectedClient?.id).toBe('new-client');
  expect(ctx.creatingClient).toBe(false);
  expect(ctx.selectedClient?.animais).toEqual([]);
  expect(ctx.selectedClient?.agendamentos).toEqual([]);
});

it('ignores an older client list response after a successful creation', async () => {
  const ctx = clientContext();
  await draft(ctx);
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
  expect(ctx.selectedClient?.id).toBe('new-client');
});

it('keeps the draft on rejection and on empty search results', async () => {
  const ctx = clientContext();
  await draft(ctx);
  ctx.apiFetch.mockResolvedValueOnce({ clients: [] });
  await ctx.load();
  ctx.apiFetch.mockRejectedValueOnce(new Error('Falha'));
  await expect(ctx.save()).rejects.toThrow('Falha');
  expect(ctx.creatingClient).toBe(true);
  expect(ctx.perfilClienteNome.value).toBe('Novo');
  expect(ctx.perfilClienteTelefone.value).toBe('123');
  expect(ctx.selectedClient).toBeNull();
});

it('preserves the active profile during search and ignores appointments arriving after Novo', async () => {
  const ctx = clientContext();
  let finish!: (value: unknown) => void;
  ctx.apiFetch.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = ctx.select('old-client');
  ctx.apiFetch.mockResolvedValueOnce({ clients: [] });
  await ctx.load();
  expect(ctx.selectedClient?.id).toBe('old-client');
  expect(ctx.perfilClienteNome.value).toBe('Antigo');
  await ctx.start();
  const renders = ctx.renderAgendamentos.mock.calls.length;
  finish({ items: [{ id: 'late' }] });
  await pending;
  expect(ctx.selectedClient).toBeNull();
  expect(ctx.creatingClient).toBe(true);
  expect(ctx.renderAgendamentos).toHaveBeenCalledTimes(renders);
});

it('blocks new creation in read-only mode', async () => {
  const ctx = clientContext();
  ctx.ensureCanWrite.mockReturnValue(false);
  await ctx.start();
  expect(ctx.creatingClient).toBe(false);
  expect(ctx.apiFetch).not.toHaveBeenCalled();
});

it('updates the selected client using the saved response without additional requests', async () => {
  const ctx = clientContext();
  await ctx.select('old-client', false);
  ctx.perfilClienteNome.value = 'Editado';
  ctx.apiFetch.mockResolvedValueOnce({
    client: {
      id: 'old-client',
      name: 'Editado',
      phone: '456',
      pets: [{ id: 'pet' }],
    },
  });
  await ctx.save();
  expect(ctx.apiFetch).toHaveBeenCalledTimes(1);
  expect(ctx.apiFetch).toHaveBeenCalledWith(
    '/api/pet-clients/old-client',
    expect.objectContaining({ method: 'PATCH' }),
  );
  expect(ctx.selectedClient?.nomeCompleto).toBe('Editado');
  expect(ctx.selectedClient?.agendamentos).toEqual([{ id: 'old' }]);
  expect(ctx.selectedClient?.animais).toEqual([
    expect.objectContaining({ id: 'pet' }),
  ]);
});

it('enables only appropriate profile controls for idle, new, selected and read-only states', () => {
  const code = source.slice(
    source.indexOf('  function disableWriteButtons('),
    source.indexOf('  const mutationControls'),
  );
  const buttons = [
    'btnCriarCliente',
    'btnSalvarPerfilCliente',
    'btnAtualizarPerfilCliente',
    'btnApagarPerfilCliente',
    'btnCriarAgendamento',
    'btnAtualizarAgendamento',
    'btnApagarAgendamento',
    'btnAdicionarAnimal',
    'btnAtualizarAnimal',
    'btnApagarAnimal',
    'btnSalvarAgendamento',
    'btnSalvarAnimal',
    'btnHabilitarEdicao',
    'animalFotos',
  ];
  const elements = Object.fromEntries(
    buttons.map((name) => [name, { disabled: false }]),
  );
  const ctx = {
    ...elements,
    authContext: { isReady: true, isPreview: false },
    mutationInFlight: false,
    selectedClient: null as object | null,
    creatingClient: false,
    clientProfileFields: [{ disabled: false }],
  };
  runInNewContext(code + '\nthis.apply = setWriteControls;', ctx);
  const apply = (ctx as typeof ctx & { apply: () => void }).apply;
  apply();
  expect(elements.btnCriarCliente.disabled).toBe(false);
  expect(elements.btnSalvarPerfilCliente.disabled).toBe(true);
  expect(ctx.clientProfileFields[0].disabled).toBe(true);
  ctx.creatingClient = true;
  apply();
  expect(elements.btnSalvarPerfilCliente.disabled).toBe(false);
  expect(elements.btnAdicionarAnimal.disabled).toBe(true);
  expect(ctx.clientProfileFields[0].disabled).toBe(false);
  ctx.creatingClient = false;
  ctx.selectedClient = {};
  apply();
  expect(elements.btnAdicionarAnimal.disabled).toBe(false);
  ctx.mutationInFlight = true;
  apply();
  expect(Object.values(elements).every((element) => element.disabled)).toBe(
    true,
  );
  ctx.mutationInFlight = false;
  ctx.authContext.isPreview = true;
  apply();
  expect(Object.values(elements).every((element) => element.disabled)).toBe(
    true,
  );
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

it('loads all six animals of a selected customer and replenishes list and agenda selector after deletion', async () => {
  const ctx = clientContext();
  const all = Array.from({ length: 6 }, (_, i) => ({ id: `pet-${i}`, name: `Pet ${i}` }));
  ctx.clientes[0].animais = all.slice(0, 5) as any;
  ctx.apiFetch.mockImplementation(async (url: string, options?: { method?: string }) => {
    if (url.startsWith('/api/agenda-pet?')) return { items: [] };
    if (options?.method === 'DELETE') return { ok: true };
    if (url.endsWith('/pets')) return { pets: all };
    throw new Error('Unexpected request');
  });
  const renderedLists: string[][] = [];
  const renderedSelectors: string[][] = [];
  const visibleIds = () => ctx.selectedClient?.animais.map((pet: { id: string }) => pet.id) ?? [];
  ctx.renderPets.mockImplementation(() => { renderedLists.push(visibleIds()); });
  ctx.fillAnimalSelect.mockImplementation(() => { renderedSelectors.push(visibleIds()); });

  await ctx.select('old-client');
  expect(visibleIds()).toEqual(all.map(pet => pet.id));
  expect(renderedLists.at(-1)).toEqual(all.map(pet => pet.id));
  expect(renderedSelectors.at(-1)).toEqual(all.map(pet => pet.id));
  expect(ctx.showAlertPopup).not.toHaveBeenCalled();
  expect(ctx.apiFetch).toHaveBeenCalledWith('/api/pet-clients/old-client/pets', { cache: 'no-store' });
  ctx.apiFetch.mockClear();
  ctx.selectedPetId = 'pet-0';
  ctx.apiFetch.mockImplementation(async (url: string, options?: { method?: string }) => {
    if (options?.method === 'DELETE') return { ok: true };
    if (url.endsWith('/pets')) return { pets: all.slice(1) };
    return { items: [] };
  });
  ctx.removePet();
  await ctx.showConfirmPopup.mock.calls[0][2]();
  expect(visibleIds()).toEqual(all.slice(1).map(pet => pet.id));
  expect(renderedLists.at(-1)).toEqual(all.slice(1).map(pet => pet.id));
  expect(renderedSelectors.at(-1)).toEqual(all.slice(1).map(pet => pet.id));
  expect(ctx.showAlertPopup).not.toHaveBeenCalled();
  expect(ctx.apiFetch).toHaveBeenCalledWith('/api/pets/pet-0', { method: 'DELETE' });
  expect(ctx.apiFetch).toHaveBeenCalledWith('/api/pet-clients/old-client/pets', { cache: 'no-store' });
});

it('ignores a stale pet list when the selected client changes', async () => {
  const ctx = clientContext();
  ctx.clientes[0].animais = Array.from({ length: 5 }, (_, i) => ({ id: `pet-${i}` })) as any;
  let finish!: (value: unknown) => void;
  ctx.apiFetch.mockImplementation((url: string) => url.endsWith('/pets')
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({ items: [] }));
  const pending = ctx.select('old-client');
  expect(ctx.apiFetch).toHaveBeenCalledWith('/api/pet-clients/old-client/pets', { cache: 'no-store' });
  expect(finish).toEqual(expect.any(Function));
  await ctx.start();
  const before = ctx.fillAnimalSelect.mock.calls.length;
  const petRenders = ctx.renderPets.mock.calls.length;
  finish({ pets: [{ id: 'late' }] });
  await pending;
  expect(ctx.selectedClient).toBeNull();
  expect(ctx.fillAnimalSelect).toHaveBeenCalledTimes(before);
  expect(ctx.renderPets).toHaveBeenCalledTimes(petRenders);
  expect(ctx.showAlertPopup).not.toHaveBeenCalled();
});
