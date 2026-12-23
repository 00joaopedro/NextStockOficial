(function () {
  const API_HEADERS = { Accept: 'application/json' };
  const PREVIEW_MESSAGE = 'Modo visualizacao: alteracao bloqueada.';

  const pesquisaCliente = document.getElementById('pesquisaCliente');
  const clientesList = document.getElementById('clientesList');
  const perfilClienteNome = document.getElementById('perfilClienteNome');
  const perfilClienteTelefone = document.getElementById('perfilClienteTelefone');
  const perfilClienteBairro = document.getElementById('perfilClienteBairro');
  const perfilClienteRua = document.getElementById('perfilClienteRua');
  const perfilClienteCep = document.getElementById('perfilClienteCep');
  const perfilClienteBloco = document.getElementById('perfilClienteBloco');
  const perfilClienteNumeroCasa = document.getElementById('perfilClienteNumeroCasa');
  const btnAtualizarPerfilCliente = document.getElementById('btnAtualizarPerfilCliente');
  const btnApagarPerfilCliente = document.getElementById('btnApagarPerfilCliente');
  const btnSalvarPerfilCliente = document.getElementById('btnSalvarPerfilCliente');
  const agendamentoList = document.getElementById('agendamentoList');
  const petsGrid = document.getElementById('petsGrid');
  const btnCriarCliente = document.getElementById('btnCriarCliente');
  const diagnosticButton = document.getElementById('btnPetDiagnostic');
  const btnCriarAgendamento = document.getElementById('btnCriarAgendamento');
  const btnAtualizarAgendamento = document.getElementById('btnAtualizarAgendamento');
  const btnApagarAgendamento = document.getElementById('btnApagarAgendamento');
  const btnAdicionarAnimal = document.getElementById('btnAdicionarAnimal');
  const btnAtualizarAnimal = document.getElementById('btnAtualizarAnimal');
  const btnApagarAnimal = document.getElementById('btnApagarAnimal');
  const animalModal = document.getElementById('animalModal');
  const modalTitle = document.getElementById('modalTitle');
  const btnFecharModal = document.getElementById('btnFecharModal');
  const btnSalvarAnimal = document.getElementById('btnSalvarAnimal');
  const btnHabilitarEdicao = document.getElementById('btnHabilitarEdicao');
  const agendamentoModal = document.getElementById('agendamentoModal');
  const agendamentoModalTitle = document.getElementById('agendamentoModalTitle');
  const btnSalvarAgendamento = document.getElementById('btnSalvarAgendamento');
  const btnFecharAgendamentoModal = document.getElementById('btnFecharAgendamentoModal');
  const agDia = document.getElementById('agDia');
  const agMes = document.getElementById('agMes');
  const agAno = document.getElementById('agAno');
  const agHora = document.getElementById('agHora');
  const agPreco = document.getElementById('agPreco');
  const agAnimal = document.getElementById('agAnimal');
  const agDescricao = document.getElementById('agDescricao');
  const agDescricaoCounter = document.getElementById('agDescricaoCounter');
  const agAtendente = document.getElementById('agAtendente');
  const animalNome = document.getElementById('animalNome');
  const animalIdade = document.getElementById('animalIdade');
  const animalAltura = document.getElementById('animalAltura');
  const animalLargura = document.getElementById('animalLargura');
  const animalComprimento = document.getElementById('animalComprimento');
  const animalAlimento = document.getElementById('animalAlimento');
  const animalRaca = document.getElementById('animalRaca');
  const animalRemediosTomados = document.getElementById('animalRemediosTomados');
  const animalRemediosPendentes = document.getElementById('animalRemediosPendentes');
  const animalDescricao = document.getElementById('animalDescricao');
  const descricaoCounter = document.getElementById('descricaoCounter');
  const animalFotos = document.getElementById('animalFotos');
  const imageList = document.getElementById('imageList');
  const photoPreviewGrid = document.getElementById('photoPreviewGrid');
  const popupOverlay = document.getElementById('popupOverlay');
  const popupTitle = document.getElementById('popupTitle');
  const popupMessage = document.getElementById('popupMessage');
  const popupActions = document.getElementById('popupActions');

  let clientes = [];
  let clientListRevision = 0;
  let searchTimer;
  let loadedClientSearch = '';
  let diagnosticEnabled = false;
  let activeDiagnostic = null;
  const diagnosticEntries = [];
  const clientProfileFields = [
    perfilClienteNome, perfilClienteTelefone, perfilClienteBairro,
    perfilClienteRua, perfilClienteCep, perfilClienteBloco, perfilClienteNumeroCasa,
  ];
  let clientFormBaseline = clientProfileFields.map(field => field.value);
  let selectedClient = null;
  let creatingClient = false;
  let appointmentListRevision = 0;
  let selectedPetId = null;
  let selectedScheduleId = null;
  let editingPetId = null;
  let editingScheduleId = null;
  let modalMode = 'view';
  let agendamentoMode = 'create';
  let currentPhotos = [];
  let pendingPhotoFiles = [];
  let mutationInFlight = false;
  let authContext = {
    profile: null,
    selectedBranch: null,
    systemType: null,
    systemMode: 'PREVIEW',
    isPreview: true,
    isReady: false,
  };

  function escapeHtml(text) {
    return String(text || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function getStoredSelectedBranch() {
    try {
      return JSON.parse(sessionStorage.getItem('nextstockSelectedBranch') || 'null');
    } catch {
      return null;
    }
  }

  function normalizeSystemType(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizeBranch(branch) {
    if (!branch?.id || !branch?.tenantId) {
      return null;
    }

    const systemType = normalizeSystemType(branch.tenant?.systemType || branch.systemType);

    if (!systemType) {
      return null;
    }

    return {
      id: branch.id,
      name: branch.name,
      tenantId: branch.tenantId,
      systemType,
      isDevWorkspace: branch.isDevWorkspace === true,
      isSupportContext: branch.isSupportContext === true,
    };
  }

  function getProfileBranches(profile, systemContext) {
    const user = profile.user || {};
    const branches = [
      profile.selectedBranch,
      systemContext?.selectedBranch,
      ...(Array.isArray(user.branches) ? user.branches : []),
      ...(Array.isArray(user.devWorkspaces)
        ? user.devWorkspaces.map((workspace) => ({
            ...(workspace.selectedBranch || {}),
            systemType: workspace.systemType || workspace.selectedBranch?.systemType,
            isDevWorkspace: true,
          }))
        : []),
    ];

    return branches.map(normalizeBranch).filter(Boolean);
  }

  function resolvePetShopBranch(profile, systemContext) {
    const user = profile.user || {};
    const storedBranch = normalizeBranch(getStoredSelectedBranch());
    const branches = getProfileBranches(profile, systemContext);
    const isDevUser = user.isDevSuperAdmin === true;
    const supportContext = readSupportContext();

    if (storedBranch?.id) {
      const realStoredBranch = branches.find((branch) => branch.id === storedBranch.id);

      if (
        realStoredBranch?.systemType === 'petshop' &&
        (!isDevUser || realStoredBranch.isDevWorkspace || supportContext?.branchId === realStoredBranch.id)
      ) {
        return {
          ...realStoredBranch,
          isSupportContext: supportContext?.branchId === realStoredBranch.id,
        };
      }
    }

    const backendSelected = branches.find(
      (branch) =>
        branch.systemType === 'petshop' &&
        (!isDevUser || branch.isDevWorkspace || supportContext?.branchId === branch.id),
    );

    return backendSelected
      ? {
          ...backendSelected,
          isSupportContext: supportContext?.branchId === backendSelected.id,
        }
      : null;
  }

  function readSupportContext() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem('nextstockDevSupportContext') || 'null');

      if (parsed?.branchId && parsed?.mode === 'support') {
        return parsed;
      }
    } catch {
      return null;
    }

    return null;
  }

  function persistContext(profile, selectedBranch, systemType) {
    window.setNextStockBackendContext?.({
      systemMode: authContext.systemMode,
      systemType,
      tenantType: systemType === 'petshop' ? 'PETSHOP' : 'STANDARD',
    });
    sessionStorage.setItem('nextstockSystemType', systemType);
    sessionStorage.setItem('nextstockSelectedSystemType', systemType);

    if (selectedBranch) {
      sessionStorage.setItem('nextstockSelectedBranch', JSON.stringify(selectedBranch));
      sessionStorage.setItem('nextstockTenantId', selectedBranch.tenantId || '');
      sessionStorage.setItem('nextstockBranchId', selectedBranch.id || '');
    }

    if (profile?.user?.isSuperAdmin || profile?.user?.is_super_admin) {
      sessionStorage.setItem('nextstockIsSuperAdmin', 'true');
    }
    if (profile?.user?.isDevSuperAdmin) {
      sessionStorage.setItem('nextstockIsDevSuperAdmin', 'true');
    }
  }

  function branchHeader() {
    const branchId = authContext.selectedBranch?.id || sessionStorage.getItem('nextstockBranchId');
    const supportContext = readSupportContext();

    return {
      ...(branchId ? { 'x-nextstock-branch-id': branchId } : {}),
      ...(supportContext?.branchId === branchId
        ? { 'x-nextstock-dev-context': 'support' }
        : {}),
    };
  }

  async function apiFetch(url, options = {}) {
    const started = performance.now();
    const diagnostic = activeDiagnostic;
    const headers = {
      ...API_HEADERS,
      ...branchHeader(),
      ...(options.headers || {}),
    };
    const response = await fetch(url, {
      credentials: 'include',
      ...options,
      headers,
    });
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : null;

    if (url === '/api/auth/profile') {
      diagnosticEnabled = response.headers.get('x-product-diagnostic') === 'enabled';
    }
    const serverTiming = response.headers.get('server-timing');
    if (diagnostic && diagnostic === activeDiagnostic && serverTiming && options.method) {
      diagnostic.requests.push({
        method: options.method || 'GET',
        status: response.status,
        durationMs: Math.round(performance.now() - started),
        serverTiming,
        requestId: response.headers.get('x-request-id'),
      });
    }

    if (!response.ok) {
      const message =
        data?.message ||
        data?.error ||
        (response.status === 401
          ? 'Sessao expirada ou invalida. Faca login novamente.'
          : 'Erro ao comunicar com o backend.');
      throw new Error(Array.isArray(message) ? message.join(', ') : message);
    }

    return data;
  }

  async function loadAuthContext() {
    clientesList.innerHTML = '<div class="list-empty">Validando sessao...</div>';
    if (window.isNextStockDemoMode?.()) {
      authContext = {
        profile: null,
        selectedBranch: null,
        systemType: 'petshop',
        systemMode: 'PREVIEW',
        isPreview: true,
        isReady: true,
      };
      clientesList.innerHTML =
        '<div class="list-empty">Preview publico: entre em um tenant Pet Shop em visualizacao para consultar dados reais.</div>';
      setWriteControls();
      return false;
    }
    const profile = await apiFetch('/api/auth/profile');
    const systemContext = await apiFetch('/api/system/context').catch(() => null);
    const user = profile.user || {};
    const selectedBranch = resolvePetShopBranch(profile, systemContext);
    const systemType =
      selectedBranch?.systemType ||
      user.systemType ||
      (systemContext?.tenantType === 'PETSHOP' ? 'petshop' : 'padrao');
    const isPreview =
      systemContext?.systemMode === 'PREVIEW' ||
      user.mode === 'visualizacao' ||
      sessionStorage.getItem('nextstockIsPreview') === 'true' ||
      sessionStorage.getItem('nextstockPreviewMode') === 'true';

    authContext = {
      profile,
      selectedBranch,
      systemType,
      systemMode: systemContext?.systemMode || (isPreview ? 'PREVIEW' : 'PRODUCTION'),
      isPreview,
      isReady: true,
    };

    persistContext(profile, selectedBranch, systemType);
    setWriteControls();

    if (systemType !== 'petshop') {
      blockPage('Esta pagina e exclusiva do modo Pet Shop.');
      return false;
    }

    if (!selectedBranch?.id || !selectedBranch?.tenantId || selectedBranch.systemType !== 'petshop') {
      blockPage('Selecione uma filial Pet Shop valida antes de abrir esta pagina.');
      return false;
    }

    if (
      user.isDevSuperAdmin === true &&
      !selectedBranch.isDevWorkspace &&
      !selectedBranch.isSupportContext
    ) {
      blockPage('Dev SuperAdmin deve selecionar um workspace Pet Shop ou suporte explicito.');
      return false;
    }

    return true;
  }

  function blockPage(message) {
    clientesList.innerHTML = `<div class="list-empty">${escapeHtml(message)}</div>`;
    clearClientProfile();
    agendamentoList.innerHTML = '<div class="list-empty">Indisponivel.</div>';
    petsGrid.innerHTML = '<div class="list-empty">Indisponivel.</div>';
    disableWriteButtons(true);
    showAlertPopup('Acesso bloqueado', message);
  }

  function disableWriteButtons(disabled) {
    [
      btnCriarCliente,
      btnSalvarPerfilCliente,
      btnAtualizarPerfilCliente,
      btnApagarPerfilCliente,
      btnCriarAgendamento,
      btnAtualizarAgendamento,
      btnApagarAgendamento,
      btnAdicionarAnimal,
      btnAtualizarAnimal,
      btnApagarAnimal,
      btnSalvarAgendamento,
      btnSalvarAnimal,
      btnHabilitarEdicao,
      animalFotos,
      ...clientProfileFields,
    ].forEach((element) => {
      if (element) element.disabled = disabled;
    });
  }

  function setWriteControls() {
    const disabled = !authContext.isReady || authContext.isPreview || mutationInFlight;
    disableWriteButtons(disabled);
    const hasClient = Boolean(selectedClient);
    btnSalvarPerfilCliente.disabled = disabled || (!hasClient && !creatingClient);
    clientProfileFields.forEach(field => {
      field.disabled = disabled || (!hasClient && !creatingClient);
    });
    [
      btnAtualizarPerfilCliente, btnApagarPerfilCliente,
      btnCriarAgendamento, btnAtualizarAgendamento, btnApagarAgendamento,
      btnAdicionarAnimal, btnAtualizarAnimal, btnApagarAnimal,
    ].forEach(button => { button.disabled = disabled || !hasClient; });
  }

  const mutationControls = [
    btnCriarCliente,
    btnSalvarPerfilCliente,
    btnAtualizarPerfilCliente,
    btnApagarPerfilCliente,
    btnAdicionarAnimal,
    btnAtualizarAnimal,
    btnApagarAnimal,
    btnSalvarAnimal,
  ];

  function setMutationBusy(busy, label = '') {
    mutationControls.forEach((button) => {
      if (!button) return;
      if (busy && !button.dataset.originalText) {
        button.dataset.originalText = button.textContent || '';
      }
      button.disabled = busy || button.disabled;
      button.setAttribute('aria-busy', busy ? 'true' : 'false');
      if (busy && label && (button === btnSalvarPerfilCliente || button === btnSalvarAnimal || button === btnApagarPerfilCliente || button === btnApagarAnimal)) {
        button.textContent = label;
      }
      if (!busy && button.dataset.originalText) {
        button.textContent = button.dataset.originalText;
        delete button.dataset.originalText;
      }
    });
  }

  async function runMutation({ loading, success, busyLabel, diagnostic }, action) {
    if (mutationInFlight) return false;
    mutationInFlight = true;
    pesquisaCliente.disabled = true;
    const started = performance.now();
    if (diagnosticEnabled && diagnostic) {
      activeDiagnostic = { operation: diagnostic, requests: [], outcome: 'failed' };
    }
    setMutationBusy(true, busyLabel);
    setWriteControls();
    showAlertPopup('Processando', loading, false);
    try {
      await action();
      if (activeDiagnostic) activeDiagnostic.outcome = 'success';
      showAlertPopup('Sucesso', success);
      return true;
    } catch (error) {
      showAlertPopup('Erro', error?.message || 'Nao foi possivel concluir a acao.');
      return false;
    } finally {
      if (activeDiagnostic?.requests.length) {
        diagnosticEntries.push({
          ...activeDiagnostic,
          totalMs: Math.round(performance.now() - started),
        });
        if (diagnosticEntries.length > 30) diagnosticEntries.shift();
        diagnosticButton.hidden = false;
      }
      activeDiagnostic = null;
      mutationInFlight = false;
      pesquisaCliente.disabled = false;
      setMutationBusy(false);
      setWriteControls();
    }
  }

  function ensureCanWrite() {
    if (!authContext.isReady) {
      showAlertPopup('Sessao invalida', 'Sessao expirada ou invalida. Faca login novamente.');
      return false;
    }

    if (authContext.systemType !== 'petshop') {
      showAlertPopup('Acesso bloqueado', 'Esta pagina e exclusiva do modo Pet Shop.');
      return false;
    }

    if (authContext.isPreview) {
      showAlertPopup('Modo visualizacao', PREVIEW_MESSAGE);
      return false;
    }

    if (!authContext.selectedBranch?.id || !authContext.selectedBranch?.tenantId) {
      showAlertPopup('Filial ausente', 'Selecione uma filial Pet Shop valida.');
      return false;
    }

    return true;
  }

  function getSelectedClient() {
    return selectedClient;
  }

  function findClient(clientId) {
    return selectedClient?.id === clientId
      ? selectedClient
      : clientes.find(cliente => cliente.id === clientId);
  }

  function invalidateClientList() {
    clearTimeout(searchTimer);
    clientListRevision++;
    pesquisaCliente.value = loadedClientSearch;
  }

  async function loadClientes(search = pesquisaCliente.value) {
    const revision = ++clientListRevision;
    clientesList.innerHTML = '<div class="list-empty">Carregando clientes...</div>';
    const params = new URLSearchParams({
      page: '1',
      pageSize: '100',
    });
    if (search?.trim()) params.set('search', search.trim());

    let response;
    try {
      response = await apiFetch(`/api/pet-clients?${params.toString()}`);
    } catch (error) {
      if (revision === clientListRevision) throw error;
      return;
    }
    if (revision !== clientListRevision) return;
    loadedClientSearch = search?.trim() || '';
    clientes = (response.clients || []).map(client =>
      selectedClient?.id === client.id ? selectedClient : normalizeClient(client),
    );

    // Searching updates the list only; the active form may contain unsaved edits.
    renderClientes();
  }

  function normalizeClient(client) {
    return {
      id: client.id,
      nomeCompleto: client.name || '',
      telefone: client.phone || '',
      email: client.email || '',
      documento: client.document || '',
      endereco: {
        bairro: client.address?.bairro || '',
        rua: client.address?.rua || '',
        cep: client.address?.cep || '',
        bloco: client.address?.bloco || '',
        numeroCasa: client.address?.numeroCasa || '',
      },
      agendamentos: [],
      animais: (client.pets || []).map(normalizePet),
    };
  }

  function normalizePet(pet) {
    return {
      id: pet.id,
      nome: pet.name || '',
      especie: pet.species || 'dog',
      idade: pet.ageText || '',
      nascimento: pet.birthDate || '',
      altura: pet.height || '',
      largura: pet.width || '',
      comprimento: pet.length || '',
      peso: pet.weight || '',
      alimentoDia: pet.foodPerDay || '',
      raca: pet.breed || '',
      remediosTomados: pet.vaccinesTaken || '',
      remediosPendentes: pet.vaccinesPending || '',
      descricao: pet.description || '',
      fotos: (pet.photos || []).map((photo) => ({
        id: photo.id,
        name: photo.fileName,
        src: photo.thumbnailUrl || photo.mediumUrl || photo.fileUrl || '',
        storagePath: photo.storagePath || '',
      })),
    };
  }

  function renderClientes() {
    clientesList.innerHTML = '';

    if (!clientes.length) {
      clientesList.innerHTML = '<div class="list-empty">Nenhum cliente encontrado.</div>';
      return;
    }

    clientes.forEach((cliente) => {
      const div = document.createElement('div');
      div.className = 'list-item' + (cliente.id === selectedClient?.id ? ' active' : '');
      div.innerHTML = `
        <div class="client-card-title">${escapeHtml(cliente.nomeCompleto)}</div>
        <div class="client-card-sub">Telefone: ${escapeHtml(cliente.telefone || 'Nao informado')}</div>
      `;
      div.addEventListener('click', () => {
        if (mutationInFlight) return;
        if (cliente.id === selectedClient?.id) {
          if (cliente.petsNeedRefresh) loadClientPets(cliente).catch(error => showAlertPopup('Erro', error.message));
          return;
        }
        confirmDiscardClientChanges(() => selectClient(cliente.id));
      });
      clientesList.appendChild(div);
    });
  }

  // The customer list contains only a summary (up to five pets). Load the
  // complete collection only for the selected customer, using the scoped API.
  async function loadClientPets(cliente) {
    const request = {};
    cliente.petListRequest = request;
    cliente.petsNeedRefresh = true;
    try {
      const response = await apiFetch(`/api/pet-clients/${cliente.id}/pets`, { cache: 'no-store' });
      if (cliente.petListRequest !== request || getSelectedClient() !== cliente) return;
      if (!Array.isArray(response.pets)) throw new Error('Lista de animais indisponível.');
      cliente.animais = response.pets.map(normalizePet);
      cliente.petsNeedRefresh = false;
      if (!cliente.animais.some(item => item.id === selectedPetId)) selectedPetId = null;
      renderPets();
      fillAnimalSelect();
    } catch (error) {
      if (cliente.petListRequest === request && getSelectedClient() === cliente) throw error;
    }
  }

  async function selectClient(clientId, shouldLoadAppointments = true, createNew = false) {
    selectedClient = clientes.find(cliente => cliente.id === clientId) || null;
    creatingClient = createNew;
    appointmentListRevision++;
    selectedPetId = null;
    selectedScheduleId = null;
    renderClientes();
    fillClientProfile();
    renderPets();
    fillAnimalSelect();
    setWriteControls();
    if (selectedClient && shouldLoadAppointments) {
      try {
        const cliente = selectedClient;
        await Promise.all([
          loadAgendamentos(),
          ...(cliente.animais.length >= 5 || cliente.petsNeedRefresh ? [loadClientPets(cliente)] : []),
        ]);
      } catch (error) {
        showAlertPopup('Erro', error.message);
      }
    } else renderAgendamentos();
  }

  function confirmDiscardClientChanges(action) {
    const dirty = clientProfileFields.some((field, index) => field.value !== clientFormBaseline[index]);
    if (dirty) {
      showConfirmPopup('Descartar alterações?', 'Os dados não salvos serão perdidos. Deseja continuar?', action);
    } else {
      return action();
    }
  }

  function startNewClient() {
    if (mutationInFlight || !ensureCanWrite()) return;
    return confirmDiscardClientChanges(async () => {
      await selectClient(null, false, true);
      perfilClienteNome.focus();
    });
  }

  function fillClientProfile() {
    const cliente = getSelectedClient();

    if (!cliente) {
      clearClientProfile();
      return;
    }

    perfilClienteNome.value = cliente.nomeCompleto || '';
    perfilClienteTelefone.value = cliente.telefone || '';
    perfilClienteBairro.value = cliente.endereco?.bairro || '';
    perfilClienteRua.value = cliente.endereco?.rua || '';
    perfilClienteCep.value = cliente.endereco?.cep || '';
    perfilClienteBloco.value = cliente.endereco?.bloco || '';
    perfilClienteNumeroCasa.value = cliente.endereco?.numeroCasa || '';
    clientFormBaseline = clientProfileFields.map(field => field.value);
  }

  function clearClientProfile() {
    clientProfileFields.forEach(field => { field.value = ''; });
    clientFormBaseline = clientProfileFields.map(field => field.value);
  }

  function clientPayloadFromProfile() {
    return {
      name: perfilClienteNome.value.trim(),
      phone: perfilClienteTelefone.value.trim(),
      address: {
        bairro: perfilClienteBairro.value.trim(),
        rua: perfilClienteRua.value.trim(),
        cep: perfilClienteCep.value.trim(),
        bloco: perfilClienteBloco.value.trim(),
        numeroCasa: perfilClienteNumeroCasa.value.trim(),
      },
    };
  }

  async function saveClientProfile() {
    if (!ensureCanWrite() || mutationInFlight) return;
    if (creatingClient) return saveCliente();
    const cliente = getSelectedClient();
    if (!cliente) {
      showAlertPopup('Aviso', 'Selecione um cliente.');
      return;
    }
    const payload = clientPayloadFromProfile();
    if (!payload.name || !payload.phone) {
      showAlertPopup('Aviso', 'Preencha nome completo e telefone.');
      return;
    }
    await runMutation({
      loading: 'Salvando perfil do cliente...',
      success: 'Perfil do cliente salvo com sucesso.',
      busyLabel: 'Salvando...',
    }, async () => {
      const response = await apiFetch(`/api/pet-clients/${cliente.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      invalidateClientList();
      cliente.petListRequest = null;
      const saved = normalizeClient(response.client);
      saved.agendamentos = cliente.agendamentos;
      Object.assign(cliente, saved);
      clientes = clientes.map(item => item.id === cliente.id ? cliente : item);
      fillClientProfile();
      renderClientes();
      renderPets();
      fillAnimalSelect();
      renderAgendamentos();
    });
  }

  function updateClientProfile() {
    if (!ensureCanWrite() || !getSelectedClient()) return;
    showConfirmPopup('Atualizar cliente', 'Deseja atualizar os dados deste cliente?', saveClientProfile);
  }

  function deleteClientProfile() {
    if (!ensureCanWrite()) return;
    const cliente = getSelectedClient();
    if (!cliente) {
      showAlertPopup('Aviso', 'Selecione um cliente.');
      return;
    }
    showConfirmPopup('Apagar perfil', `Deseja realmente apagar o perfil de "${cliente.nomeCompleto}"?`, () => runMutation({
      loading: 'Apagando perfil do cliente...',
      success: 'Perfil do cliente apagado com sucesso.',
      busyLabel: 'Apagando...',
    }, async () => {
      await apiFetch(`/api/pet-clients/${cliente.id}`, { method: 'DELETE' });
      invalidateClientList();
      clientes = clientes.filter(item => item.id !== cliente.id);
      await selectClient(null, false);
    }));
  }

  async function saveCliente() {
    if (!ensureCanWrite() || !creatingClient || mutationInFlight) return;
    const payload = clientPayloadFromProfile();
    if (!payload.name || !payload.phone) {
      showAlertPopup('Aviso', 'Preencha nome completo e numero de telefone.');
      return;
    }
    await runMutation({
      loading: 'Criando perfil do cliente...',
      success: 'Cliente criado com sucesso.',
      busyLabel: 'Criando...',
      diagnostic: 'client-create',
    }, async () => {
      const response = await apiFetch('/api/pet-clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      // A new client has no appointments or animals. Use the persisted response
      // and invalidate any older list request that could overwrite it.
      invalidateClientList();
      const cliente = normalizeClient(response.client);
      clientes = [cliente, ...clientes.filter(item => item.id !== cliente.id)].slice(0, 100);
      await selectClient(cliente.id, false);
    });
  }

  async function loadAgendamentos() {
    const cliente = getSelectedClient();
    const revision = ++appointmentListRevision;
    agendamentoList.innerHTML = '<div class="list-empty">Carregando agendamentos...</div>';
    if (!cliente) {
      renderAgendamentos();
      return;
    }
    const params = new URLSearchParams({
      clientId: cliente.id,
      page: '1',
      pageSize: '100',
    });
    let response;
    try {
      response = await apiFetch(`/api/agenda-pet?${params.toString()}`);
    } catch (error) {
      if (revision === appointmentListRevision && getSelectedClient() === cliente) throw error;
      return;
    }
    if (revision !== appointmentListRevision || getSelectedClient() !== cliente) return;
    cliente.agendamentos = (response.items || response.data || [])
      .map(normalizeAppointment)
      .filter((item) => !item.deletedAt);
    renderAgendamentos();
  }

  function normalizeAppointment(item) {
    const normalized = window.NextStockAgenda?.normalizeAppointment
      ? window.NextStockAgenda.normalizeAppointment(item)
      : item;

    return {
      ...normalized,
      hora: normalized.horaLocal || normalized.hora || '',
      preco: String(normalized.preco ?? ''),
      animalId: normalized.petId || null,
      descricao: normalized.notes || normalized.descricao || '',
      atendente: normalized.atendente || '',
      servico: normalized.servico || normalized.descricao || 'Atendimento Pet',
    };
  }

  function renderAgendamentos() {
    agendamentoList.innerHTML = '';
    const cliente = getSelectedClient();

    if (!cliente || !cliente.agendamentos.length) {
      agendamentoList.innerHTML = cliente
        ? '<div class="list-empty">Este cliente nao possui agendamentos.</div>'
        : '<div class="list-empty">Selecione um cliente para consultar agendamentos.</div>';
      return;
    }

    cliente.agendamentos.forEach((item) => {
      const animal = cliente.animais.find((pet) => pet.id === item.animalId);
      const div = document.createElement('div');
      div.className =
        'list-item' +
        (item.id === selectedScheduleId ? ' active' : '') +
        (item.status === 'canceled' ? ' is-canceled' : '') +
        (item.status === 'completed' ? ' is-completed' : '');
      div.innerHTML = `
        <div class="schedule-title">${escapeHtml(window.NextStockAgenda?.formatDateTime(item) || `${item.dia}/${item.mes}/${item.ano} - ${item.hora}`)}</div>
        <div class="schedule-sub">
          <strong>Status:</strong> ${escapeHtml(item.statusLabel || item.status || 'Agendado')}<br>
          <strong>Servico:</strong> ${escapeHtml(item.servico)}<br>
          <strong>Preco:</strong> R$ ${escapeHtml(item.preco)}<br>
          <strong>Animal:</strong> ${escapeHtml(animal ? animal.nome : 'Nao encontrado')}<br>
          <strong>Atendente:</strong> ${escapeHtml(item.atendente)}<br>
          <strong>Descricao:</strong> ${escapeHtml(item.descricao)}
          ${item.cancellationReason ? `<br><strong>Cancelamento:</strong> ${escapeHtml(item.cancellationReason)}` : ''}
        </div>
      `;
      div.addEventListener('click', () => {
        selectedScheduleId = item.id;
        renderAgendamentos();
      });
      agendamentoList.appendChild(div);
    });
  }

  function renderPets() {
    petsGrid.innerHTML = '';
    const cliente = getSelectedClient();

    if (!cliente || !cliente.animais.length) {
      petsGrid.innerHTML = cliente
        ? '<div class="list-empty">Nenhum animal cadastrado para este cliente.</div>'
        : '<div class="list-empty">Selecione um cliente para consultar animais.</div>';
      return;
    }

    cliente.animais.forEach((animal) => {
      const card = document.createElement('div');
      card.className = 'pet-card' + (animal.id === selectedPetId ? ' active' : '');
      const imageUrl = animal.fotos.length ? animal.fotos[0].src : null;
      card.innerHTML = `
        <div class="pet-card-image">
          ${imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="Foto de ${escapeHtml(animal.nome || 'animal')}" loading="lazy" decoding="async">` : '<span>Sem foto</span>'}
        </div>
        <div class="pet-card-body">
          <div class="pet-card-name">${escapeHtml(animal.nome || 'Sem nome')}</div>
          <div class="pet-card-breed">${escapeHtml(animal.raca || 'Raca nao informada')}</div>
          <div class="pet-card-hint">Clique para ver o perfil</div>
        </div>
      `;
      card.addEventListener('click', () => {
        selectedPetId = animal.id;
        renderPets();
        openAnimalModal('view', animal.id);
      });
      petsGrid.appendChild(card);
    });
  }

  function fillAnimalSelect() {
    const cliente = getSelectedClient();
    const previous = agAnimal.value;
    agAnimal.innerHTML = '<option value="">Selecione o animal</option>';
    if (!cliente) return;
    cliente.animais.forEach((animal) => {
      const option = document.createElement('option');
      option.value = animal.id;
      option.textContent = animal.nome || 'Sem nome';
      agAnimal.appendChild(option);
    });
    if (cliente.animais.some(animal => animal.id === previous)) agAnimal.value = previous;
  }

  function openAgendamentoModal(mode) {
    if (!ensureCanWrite()) return;
    const cliente = getSelectedClient();
    if (!cliente) {
      showAlertPopup('Aviso', 'Selecione um cliente primeiro.');
      return;
    }
    fillAnimalSelect();
    resetAgendamentoForm();
    agendamentoMode = mode;
    agendamentoModalTitle.textContent = mode === 'create' ? 'Criar Agendamento' : 'Atualizar Agendamento';
    if (mode === 'edit') {
      const agendamento = cliente.agendamentos.find((item) => item.id === selectedScheduleId);
      if (!agendamento) {
        showAlertPopup('Aviso', 'Selecione um agendamento para atualizar.');
        return;
      }
      editingScheduleId = agendamento.id;
      agDia.value = agendamento.dia;
      agMes.value = agendamento.mes;
      agAno.value = agendamento.ano;
      agHora.value = agendamento.hora;
      agPreco.value = agendamento.preco;
      agAnimal.value = agendamento.animalId || '';
      agDescricao.value = agendamento.descricao;
      agAtendente.value = agendamento.atendente;
      updateAgDescricaoCounter();
    }
    agendamentoModal.classList.add('active');
  }

  function closeAgendamentoModal() {
    agendamentoModal.classList.remove('active');
    resetAgendamentoForm();
    editingScheduleId = null;
    agendamentoMode = 'create';
  }

  function resetAgendamentoForm() {
    [agDia, agMes, agAno, agHora, agPreco, agAnimal, agDescricao, agAtendente].forEach((field) => {
      field.value = '';
    });
    updateAgDescricaoCounter();
  }

  async function saveAgendamento() {
    if (!ensureCanWrite()) return;
    const cliente = getSelectedClient();
    if (!cliente) return;
    const dia = agDia.value.trim().padStart(2, '0');
    const mes = agMes.value.trim().padStart(2, '0');
    const ano = agAno.value.trim();
    const data = `${ano}-${mes}-${dia}`;
    const hora = agHora.value.trim();
    const startDate = data && hora ? new Date(`${data}T${hora}:00`) : null;
    const editingAgendamento = agendamentoMode === 'edit'
      ? cliente.agendamentos.find((item) => item.id === editingScheduleId)
      : null;

    if (agendamentoMode === 'edit' && !Number.isInteger(editingAgendamento?.version)) {
      showAlertPopup('Aviso', 'Este agendamento foi atualizado. Recarregue a lista antes de editar novamente.');
      await loadAgendamentos();
      return;
    }

    const payload = {
      cliente: cliente.nomeCompleto,
      animal: agAnimal.options[agAnimal.selectedIndex]?.textContent || '',
      atendente: agAtendente.value.trim(),
      servico: agDescricao.value.trim() || 'Atendimento Pet',
      data,
      hora,
      preco: Number(agPreco.value),
      descricao: agDescricao.value.trim(),
      notes: agDescricao.value.trim(),
      startAt: startDate && !Number.isNaN(startDate.getTime()) ? startDate.toISOString() : undefined,
      clientId: cliente.id,
      petId: agAnimal.value || undefined,
      ...(editingAgendamento ? { expectedVersion: editingAgendamento.version } : {}),
    };

    if (!payload.data || !payload.hora || !Number.isFinite(payload.preco) || !payload.petId || !payload.descricao || !payload.atendente || !payload.startAt) {
      showAlertPopup('Aviso', 'Preencha todos os campos do agendamento.');
      return;
    }

    const url = agendamentoMode === 'create'
      ? '/api/agenda-pet'
      : `/api/agenda-pet/${editingScheduleId}`;
    const method = agendamentoMode === 'create' ? 'POST' : 'PATCH';
    await apiFetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    closeAgendamentoModal();
    await loadAgendamentos();
    showAlertPopup('Sucesso', agendamentoMode === 'create' ? 'Agendamento criado com sucesso.' : 'Agendamento atualizado com sucesso.');
  }

  async function deleteSelectedAgendamento() {
    if (!ensureCanWrite()) return;
    if (!selectedScheduleId) {
      showAlertPopup('Aviso', 'Selecione um agendamento para apagar.');
      return;
    }
    showConfirmPopup('Confirmar exclusao', 'Deseja realmente apagar este agendamento?', async () => {
      await apiFetch(`/api/agenda-pet/${selectedScheduleId}`, { method: 'DELETE' });
      selectedScheduleId = null;
      await loadAgendamentos();
      showAlertPopup('Sucesso', 'Agendamento apagado com sucesso.');
    });
  }

  let animalModalRevision = 0;
  let animalDetailsReady = false;
  let modalClientId = null;
  let photoPreviewUrls = [];

  async function openAnimalModal(mode, petId = null) {
    if (mutationInFlight) return;
    const cliente = getSelectedClient();
    if (!cliente) {
      showAlertPopup('Aviso', 'Selecione um cliente primeiro.');
      return;
    }
    if (mode !== 'view' && !ensureCanWrite()) return;
    const revision = ++animalModalRevision;
    modalMode = mode;
    editingPetId = petId;
    modalClientId = cliente.id;
    animalDetailsReady = mode === 'create';
    resetAnimalForm();
    btnHabilitarEdicao.style.display = 'none';
    animalModal.classList.add('active');
    if (mode === 'create') {
      modalTitle.textContent = 'Cadastrar Perfil do Animal';
      setFormEditable(true);
      return;
    }

    setFormEditable(false);
    modalTitle.textContent = 'Carregando perfil do animal…';
    try {
      const response = await apiFetch(`/api/pets/${petId}`, { cache: 'no-store' });
      if (revision !== animalModalRevision) return;
      if (response?.pet?.clientId !== cliente.id || response.pet.id !== petId) {
        throw new Error('Animal indisponível para este cliente.');
      }
      animalDetailsReady = true;
      setFormEditable(mode === 'edit');
      fillAnimalForm(normalizePet(response.pet));
      updateAnimalInClient(cliente.id, response.pet);
      btnHabilitarEdicao.style.display = mode === 'view' && !authContext.isPreview ? 'inline-block' : 'none';
      modalTitle.textContent = mode === 'view' ? 'Perfil do Animal' : 'Atualizar Perfil do Animal';
    } catch (error) {
      if (revision !== animalModalRevision) return;
      closeAnimalModal();
      showAlertPopup('Erro', error.message || 'Não foi possível carregar o animal.');
    }
  }

  function closeAnimalModal(force = false) {
    if (mutationInFlight && force !== true) return;
    ++animalModalRevision;
    animalModal.classList.remove('active');
    resetAnimalForm();
    animalDetailsReady = false;
    modalClientId = null;
    editingPetId = null;
    modalMode = 'view';
  }

  function setFormEditable(canEdit) {
    [
      animalNome,
      animalIdade,
      animalAltura,
      animalLargura,
      animalComprimento,
      animalAlimento,
      animalRaca,
      animalRemediosTomados,
      animalRemediosPendentes,
      animalDescricao,
      animalFotos,
    ].forEach((field) => {
      field.disabled = !canEdit || authContext.isPreview;
    });
    btnSalvarAnimal.style.display = canEdit && !authContext.isPreview ? 'inline-block' : 'none';
  }

  function fillAnimalForm(pet) {
    animalNome.value = pet.nome || '';
    animalIdade.value = pet.idade || '';
    animalAltura.value = pet.altura || '';
    animalLargura.value = pet.largura || '';
    animalComprimento.value = pet.comprimento || '';
    animalAlimento.value = pet.alimentoDia || '';
    animalRaca.value = pet.raca || '';
    animalRemediosTomados.value = pet.remediosTomados || '';
    animalRemediosPendentes.value = pet.remediosPendentes || '';
    animalDescricao.value = pet.descricao || '';
    currentPhotos = pet.fotos ? [...pet.fotos] : [];
    pendingPhotoFiles = [];
    updateDescricaoCounter();
    renderPhotoManager();
  }

  function resetAnimalForm() {
    [
      animalNome,
      animalIdade,
      animalAltura,
      animalLargura,
      animalComprimento,
      animalAlimento,
      animalRaca,
      animalRemediosTomados,
      animalRemediosPendentes,
      animalDescricao,
    ].forEach((field) => {
      field.value = '';
    });
    animalFotos.value = '';
    clearPhotoPreviewUrls();
    currentPhotos = [];
    pendingPhotoFiles = [];
    imageList.innerHTML = '';
    photoPreviewGrid.innerHTML = '';
    updateDescricaoCounter();
  }

  function getAnimalFormData() {
    return {
      name: animalNome.value.trim(),
      ageText: animalIdade.value.trim(),
      height: animalAltura.value.trim(),
      width: animalLargura.value.trim(),
      length: animalComprimento.value.trim(),
      foodPerDay: animalAlimento.value.trim(),
      breed: animalRaca.value.trim(),
      vaccinesTaken: animalRemediosTomados.value.trim(),
      vaccinesPending: animalRemediosPendentes.value.trim(),
      description: animalDescricao.value.trim(),
      ...(modalMode === 'create' ? { species: 'dog' } : {}),
    };
  }

  function updateAnimalInClient(clientId, pet) {
    const cliente = findClient(clientId);
    if (!cliente) return;
    cliente.petListRequest = null; // An older GET must not overwrite a persisted mutation.
    const animal = normalizePet(pet);
    const index = cliente.animais.findIndex(item => item.id === animal.id);
    if (index < 0) cliente.animais.unshift(animal);
    else cliente.animais[index] = animal;
    if (selectedClient?.id === clientId) {
      selectedPetId = animal.id;
      renderPets();
      fillAnimalSelect();
    }
  }

  async function measureAnimalRequest(name, request) {
    const start = performance.now();
    try {
      return await request();
    } finally {
      performance.clearMeasures(name);
      performance.measure(name, { start, end: performance.now() });
    }
  }

  async function saveAnimal() {
    if (!ensureCanWrite() || !animalDetailsReady || modalMode === 'view') return;
    const clientId = modalClientId;
    const data = getAnimalFormData();
    if (!clientId || !data.name) {
      showAlertPopup('Aviso', 'Preencha o nome do animal.');
      return;
    }
    const creating = modalMode === 'create';
    const url = creating ? `/api/pet-clients/${clientId}/pets` : `/api/pets/${editingPetId}`;
    await runMutation({
      loading: creating ? 'Criando perfil do animal...' : 'Salvando perfil do animal...',
      success: creating ? 'Animal cadastrado com sucesso.' : 'Dados do animal atualizados com sucesso.',
      busyLabel: creating ? 'Criando...' : 'Salvando...',
      diagnostic: creating ? 'pet-create' : 'pet-update',
    }, async () => {
      const response = await measureAnimalRequest('nextstock:pet:save', () => apiFetch(url, {
        method: creating ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }));
      // Keep the persisted ID before uploading. A retry updates this animal.
      editingPetId = response.pet.id;
      modalMode = 'edit';
      modalTitle.textContent = 'Atualizar Perfil do Animal';
      const pet = response.pet;
      currentPhotos = normalizePet(pet).fotos;
      updateAnimalInClient(clientId, pet);
      if (pendingPhotoFiles.length) {
        showAlertPopup('Processando', 'Enviando fotos do animal...', false);
        try {
          const uploaded = await uploadPendingPhotos(pet.id);
          pet.photos = [...(pet.photos || []), ...uploaded.photos];
          // After a lost upload response, PATCH may already include replayed photos.
          pet.photos = [...new Map(pet.photos.map(photo => [photo.id, photo])).values()];
          currentPhotos = normalizePet(pet).fotos;
          updateAnimalInClient(clientId, pet);
        } catch (error) {
          renderPhotoManager();
          throw new Error(`Os dados do animal foram salvos. ${error.message}`);
        }
        if (pendingPhotoFiles.length) {
          renderPhotoManager();
          throw new Error('Os dados do animal foram salvos. Há fotos pendentes. Salve novamente para tentar enviá-las.');
        }
      }
      closeAnimalModal(true);
    });
  }

  async function uploadPendingPhotos(petId) {
    const formData = new FormData();
    for (const { file, key } of pendingPhotoFiles) formData.append(key, file, file.name);
    const response = await measureAnimalRequest('nextstock:pet:photo-batch', () =>
      apiFetch(`/api/pets/${petId}/photos/batch`, { method: 'POST', body: formData }),
    );
    const confirmed = new Map((response?.results || [])
      .filter(item => item.photo?.id)
      .map(item => [item.key, item.photo]));
    pendingPhotoFiles = pendingPhotoFiles.filter(item => !confirmed.has(item.key));
    return { photos: [...confirmed.values()] };
  }

  function deleteSelectedPet() {
    if (!ensureCanWrite()) return;
    const cliente = getSelectedClient();
    const pet = cliente?.animais.find((item) => item.id === selectedPetId);
    if (!pet) {
      showAlertPopup('Aviso', 'Selecione um animal para apagar.');
      return;
    }
    showConfirmPopup('Confirmar exclusao', `Deseja realmente apagar o animal "${pet.nome || 'Sem nome'}"?`, () => runMutation({
      loading: 'Apagando perfil do animal...',
      success: 'Animal apagado com sucesso.',
      busyLabel: 'Apagando...',
    }, async () => {
      if (getSelectedClient() !== cliente) throw new Error('Selecione o cliente novamente.');
      await apiFetch(`/api/pets/${pet.id}`, { method: 'DELETE' });
      cliente.petListRequest = null;
      selectedPetId = null;
      cliente.animais = cliente.animais.filter(item => item.id !== pet.id);
      renderPets();
      fillAnimalSelect();
      try {
        await Promise.all([loadClientPets(cliente), loadAgendamentos()]);
      } catch {
        // Deletion already succeeded; do not imply it can be safely repeated.
        throw new Error('Animal apagado. Não foi possível atualizar a lista/agenda. Selecione novamente o cliente ou recarregue a página para consultar.');
      }
    }));
  }

  function updateSelectedPet() {
    if (!selectedPetId) {
      showAlertPopup('Aviso', 'Selecione um animal para atualizar.');
      return;
    }
    openAnimalModal('edit', selectedPetId);
  }

  function clearPhotoPreviewUrls() {
    photoPreviewUrls.forEach(url => URL.revokeObjectURL(url));
    photoPreviewUrls = [];
  }

  function renderPhotoManager() {
    clearPhotoPreviewUrls();
    imageList.innerHTML = '';
    photoPreviewGrid.innerHTML = '';
    const allPhotos = [
      ...currentPhotos,
      ...pendingPhotoFiles.map(({ file }, index) => {
        const src = URL.createObjectURL(file);
        photoPreviewUrls.push(src);
        return { name: file.name, src, pendingIndex: index };
      }),
    ];
    if (!allPhotos.length) return;
    allPhotos.forEach((photo, index) => {
      const item = document.createElement('div');
      item.className = 'image-item';
      item.innerHTML = `
        <span class="image-name">${escapeHtml(photo.name)}</span>
        ${!animalFotos.disabled ? `<button type="button" class="remove-image-btn" data-index="${index}">x</button>` : ''}
      `;
      imageList.appendChild(item);
      const preview = document.createElement('div');
      preview.className = 'photo-preview-item';
      preview.innerHTML = `
        ${photo.src ? `<img src="${escapeHtml(photo.src)}" alt="Foto ${index + 1}" loading="lazy" decoding="async">` : ''}
        <div>${escapeHtml(photo.name)}</div>
      `;
      photoPreviewGrid.appendChild(preview);
    });
    imageList.querySelectorAll('.remove-image-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (mutationInFlight || !animalDetailsReady || !ensureCanWrite()) return;
        const index = Number(btn.dataset.index);
        const photo = allPhotos[index];
        if (photo?.id && editingPetId) {
          await runMutation({ loading: 'Removendo foto…', success: 'Foto removida.' }, async () => {
            await apiFetch(`/api/pets/${editingPetId}/photos/${photo.id}`, { method: 'DELETE' });
            currentPhotos = currentPhotos.filter(item => item.id !== photo.id);
            const animal = findClient(modalClientId)?.animais.find(item => item.id === editingPetId);
            if (animal) animal.fotos = [...currentPhotos];
            renderPets();
          });
        } else if (photo?.pendingIndex !== undefined) {
          pendingPhotoFiles.splice(photo.pendingIndex, 1);
        }
        renderPhotoManager();
      });
    });
  }

  function handlePhotoUpload(files) {
    if (mutationInFlight || !animalDetailsReady || !ensureCanWrite()) return;
    const selectedFiles = Array.from(files || []);
    if (!selectedFiles.length) return;

    const invalidFile = selectedFiles.find(
      (file) => !file.type.startsWith('image/'),
    );
    if (invalidFile) {
      showAlertPopup(
        'Imagem invalida',
        'Selecione apenas arquivos de imagem.',
      );
      animalFotos.value = '';
      return;
    }

    if (currentPhotos.length + pendingPhotoFiles.length + selectedFiles.length > 3) {
      showAlertPopup('Limite excedido', 'E permitido adicionar no maximo 3 fotos por animal.');
      animalFotos.value = '';
      return;
    }
    pendingPhotoFiles.push(...selectedFiles.map(file => ({ file, key: crypto.randomUUID() })));
    animalFotos.value = '';
    renderPhotoManager();
  }

  function updateDescricaoCounter() {
    descricaoCounter.textContent = `${animalDescricao.value.length} / 300`;
  }

  function updateAgDescricaoCounter() {
    agDescricaoCounter.textContent = `${agDescricao.value.length} / 500`;
  }

  function showAlertPopup(title, message, withConfirmation = true) {
    popupTitle.textContent = title;
    popupMessage.textContent = message;
    popupActions.innerHTML = withConfirmation
      ? '<button type="button" class="btn btn-save" id="popupOkBtn">OK</button>'
      : '<span class="popup-loading" role="status" aria-live="polite">Aguarde...</span>';
    popupOverlay.classList.add('active');
    document.getElementById('popupOkBtn')?.addEventListener('click', closePopup);
  }

  function showConfirmPopup(title, message, onConfirm) {
    popupTitle.textContent = title;
    popupMessage.textContent = message;
    popupActions.innerHTML = `
      <button type="button" class="btn btn-delete" id="popupConfirmBtn">Confirmar</button>
      <button type="button" class="btn btn-cancel" id="popupCancelBtn">Cancelar</button>
    `;
    popupOverlay.classList.add('active');
    document.getElementById('popupConfirmBtn').addEventListener('click', async () => {
      closePopup();
      try {
        await onConfirm();
      } catch (error) {
        showAlertPopup('Erro', error.message || 'Nao foi possivel concluir a acao.');
      }
    });
    document.getElementById('popupCancelBtn').addEventListener('click', closePopup);
  }

  function closePopup() {
    popupOverlay.classList.remove('active');
    popupActions.innerHTML = '';
  }

  function bindEvents() {
    diagnosticButton.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ version: 1, entries: diagnosticEntries }, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'diagnostico-cadastro-pet.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    pesquisaCliente.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (mutationInFlight) return;
        loadClientes(pesquisaCliente.value).catch((error) => showAlertPopup('Erro', error.message));
      }, 300);
    });
    btnCriarCliente.addEventListener('click', startNewClient);
    btnSalvarPerfilCliente.addEventListener('click', () => showConfirmPopup('Salvar perfil', 'Deseja salvar o perfil deste cliente?', saveClientProfile));
    btnAtualizarPerfilCliente.addEventListener('click', updateClientProfile);
    btnApagarPerfilCliente.addEventListener('click', deleteClientProfile);
    btnCriarAgendamento.addEventListener('click', () => openAgendamentoModal('create'));
    btnAtualizarAgendamento.addEventListener('click', () => openAgendamentoModal('edit'));
    btnApagarAgendamento.addEventListener('click', deleteSelectedAgendamento);
    btnFecharAgendamentoModal.addEventListener('click', closeAgendamentoModal);
    btnSalvarAgendamento.addEventListener('click', () => showConfirmPopup('Salvar agendamento', 'Deseja salvar este agendamento?', saveAgendamento));
    btnAdicionarAnimal.addEventListener('click', () => openAnimalModal('create'));
    btnAtualizarAnimal.addEventListener('click', updateSelectedPet);
    btnApagarAnimal.addEventListener('click', deleteSelectedPet);
    btnFecharModal.addEventListener('click', closeAnimalModal);
    btnSalvarAnimal.addEventListener('click', () => showConfirmPopup('Salvar alteracoes', 'Deseja salvar os dados do animal?', saveAnimal));
    btnHabilitarEdicao.addEventListener('click', () => {
      if (mutationInFlight || !animalDetailsReady || !ensureCanWrite() || !editingPetId) return;
      modalMode = 'edit';
      modalTitle.textContent = 'Atualizar Perfil do Animal';
      setFormEditable(true);
      renderPhotoManager();
      showAlertPopup('Edicao liberada', 'Agora voce pode atualizar os dados do animal e salvar as alteracoes.');
    });
    animalFotos.addEventListener('change', (event) => {
      if (animalFotos.disabled) return;
      handlePhotoUpload(event.target.files);
    });
    animalDescricao.addEventListener('input', updateDescricaoCounter);
    agDescricao.addEventListener('input', updateAgDescricaoCounter);
    animalModal.addEventListener('click', (event) => {
      if (event.target === animalModal) closeAnimalModal();
    });
    agendamentoModal.addEventListener('click', (event) => {
      if (event.target === agendamentoModal) closeAgendamentoModal();
    });
    popupOverlay.addEventListener('click', (event) => {
      if (event.target === popupOverlay) closePopup();
    });
  }

  async function init() {
    bindEvents();
    disableWriteButtons(true);
    updateDescricaoCounter();
    updateAgDescricaoCounter();
    try {
      const canLoad = await loadAuthContext();
      if (canLoad) {
        await selectClient(null, false);
        await loadClientes();
        setWriteControls();
      }
    } catch (error) {
      blockPage(error.message || 'Sessao expirada ou invalida. Faca login novamente.');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    void init();
  }
})();
