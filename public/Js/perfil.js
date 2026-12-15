(function () {
  const state = {
    user: null,
    pix: null,
    pixLoaded: false,
    pendingPixOrders: 0,
    storefront: null,
    storefrontLoaded: false,
    selectedBranch: null,
    canManage: false,
    preview: false,
    machines: [],
    selectedMachineId: null,
    busy: false,
    paymentConfig: { connections: [], terminals: [], routes: [] },
    productionTestAvailable: false,
    productionTestRefundAvailable: false,
    productionTestRefundVisible: false,
    productionTestRefundAction: "NONE",
    productionTestRefundDiagnostic: "",
    subscription: null,
    promotionalPlanChangeUnavailable: false,
  };
  const $ = (id) => document.getElementById(id);
  const el = {
    status: $("pageStatus"), name: $("nomeCompleto"), profileEmail: $("profileEmail"),
    company: $("empresa"), cnpj: $("cnpj"), email: $("email"), contact: $("contato"),
    saveProfile: $("saveProfileBtn"), saveCompany: $("saveCompanyBtn"),
    currentPlan: $("currentPlanTitle"), currentBadge: $("currentPlanBadge"),
    details: $("subscriptionDetails"), plans: $("plansGrid"), promotion: $("promotionHandoff"),
    trialExpiredAlert: $("trialExpiredAlert"),
    serverUsagePanel: $("serverUsagePanel"), serverUsageDescription: $("serverUsageDescription"), serverUsageMeter: $("serverUsageMeter"),
    machineList: $("machineList"), addMachine: $("addMachineBtn"),
    saveMachine: $("saveMachineBtn"), deleteMachine: $("deleteMachineBtn"),
    machineName: $("machineName"), machineProvider: $("machineProvider"),
    machineModel: $("machineModel"), machineFee: $("machineFee"),
    machineStatus: $("machineStatus"),
    connectionList: $("paymentConnectionList"), connectionName: $("paymentConnectionName"), connectionProvider: $("paymentConnectionProvider"), accessToken: $("paymentAccessToken"), saveConnection: $("savePaymentConnectionBtn"),
    terminalList: $("paymentTerminalList"), terminalNickname: $("paymentTerminalNickname"), terminalProvider: $("paymentTerminalProvider"), terminalConnection: $("paymentTerminalConnection"), terminalMode: $("paymentTerminalMode"), terminalSerial: $("paymentTerminalSerial"), terminalNotes: $("paymentTerminalNotes"), terminalManufacturer: $("paymentTerminalManufacturer"), terminalModel: $("paymentTerminalModel"), terminalExternalId: $("paymentTerminalExternalId"), saveTerminal: $("savePaymentTerminalBtn"),
    routeList: $("paymentRouteList"), routeMethod: $("paymentRouteMethod"), routeContext: $("paymentRouteContext"), routeConnection: $("paymentRouteConnection"), saveRoute: $("savePaymentRouteBtn"),
    productionTestPanel: $("productionTestCheckoutPanel"),
    productionTestBtn: $("productionTestCheckoutBtn"),
    productionTestRefundPanel: $("productionTestRefundPanel"), productionTestRefundBtn: $("productionTestRefundBtn"), productionTestRefundDescription: $("productionTestRefundDescription"),
    productionTestRefundDiagnosticAccessPanel: $("productionTestRefundDiagnosticAccessPanel"),
    productionTestRefundDiagnosticBtn: $("productionTestRefundDiagnosticBtn"), productionTestRefundDiagnosticPanel: $("productionTestRefundDiagnosticPanel"), productionTestRefundDiagnosticOutput: $("productionTestRefundDiagnosticOutput"), copyProductionTestRefundDiagnosticBtn: $("copyProductionTestRefundDiagnosticBtn"),
    storefrontTitleColor: $("storefrontTitleColor"), storefrontTitlePreview: $("storefrontTitlePreview"),
    storefrontPanel: $("storefrontPanel"), storefrontForm: $("storefrontForm"),
    storefrontName: $("storefrontName"), storefrontSlug: $("storefrontSlug"), storefrontStatus: $("storefrontStatus"),
    storefrontFulfillment: $("storefrontFulfillment"), storefrontSave: $("saveStorefrontBtn"),
    storefrontMessage: $("storefrontStatusMessage"), storefrontLink: $("storefrontLink"),
    storefrontCopy: $("copyStorefrontLinkBtn"), storefrontOpen: $("openStorefrontLink"),
    storefrontDetails: $("storefrontProductDetails"), storefrontProducts: $("storefrontProducts"),
    pixPanel: $("pixSettingsPanel"), pixStatus: $("pixSettingsStatus"), pixSummary: $("pixSettingsSummary"),
    pixForm: $("pixSettingsForm"), pixType: $("pixKeyType"), pixKey: $("pixKey"),
    pixName: $("pixReceiverName"), pixCity: $("pixReceiverCity"),
    pixEdit: $("editPixSettingsBtn"), pixSave: $("savePixSettingsBtn"), pixDelete: $("deletePixSettingsBtn"),
    pixReload: $("reloadPixSettingsBtn"), pixCancel: $("cancelPixSettingsBtn"),
    cancellationPanel: $("subscriptionCancellationPanel"), cancellationTitle: $("subscriptionCancellationTitle"),
    cancellationDescription: $("subscriptionCancellationDescription"), cancelSubscription: $("cancelSubscriptionBtn"),
  };
  const planImages = {
    ouro: "img/trofeu-ouro.png",
    esmeralda: "img/trofeu-esmeralda.png",
    diamante: "img/trofeu-diamante.png",
  };

  function clean(value) { return String(value || "").replace(/\s+/g, " ").trim(); }
  function selectedBranch() {
    try { return JSON.parse(sessionStorage.getItem("nextstockSelectedBranch") || "null"); }
    catch { return null; }
  }
  function headers(extra) {
    const output = { Accept: "application/json", ...(extra || {}) };
    if (state.selectedBranch?.id) output["x-nextstock-branch-id"] = state.selectedBranch.id;
    try {
      const support = JSON.parse(sessionStorage.getItem("nextstockDevSupportContext") || "null");
      if (support?.branchId === state.selectedBranch?.id && support?.mode === "support") {
        output["x-nextstock-dev-context"] = "support";
      }
    } catch {}
    return output;
  }
  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: "include", ...options,
      headers: headers({ ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) }),
    });
    const body = await response.json().catch(() => ({}));
    if (
      response.status === 401 &&
      (path === "/api/auth/profile" ||
        ["SESSION_REVOKED", "SESSION_NOT_FOUND", "SESSION_CLAIMS_INVALID", "SESSION_REFRESH_REQUIRED"].includes(body.code))
    ) {
      window.clearNextStockSessionState?.();
      location.href = "index.html";
      throw new Error("Sessão expirada.");
    }
    if (!response.ok) {
      const error = new Error(Array.isArray(body.message) ? body.message.join(" ") : body.message || "Não foi possível concluir.");
      error.status = response.status; error.code = body.code; throw error;
    }
    return body;
  }
  function message(text, type = "") { el.status.textContent = text; el.status.className = `status ${type}`; }
  function money(cents, currency = "BRL") {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(Number(cents || 0) / 100);
  }
  function date(value) { return value ? new Date(value).toLocaleString("pt-BR") : "—"; }

  function promotionSelection() {
    try {
      const value = JSON.parse(sessionStorage.getItem("nextstockPromotionSelection") || "null");
      if (
        value?.campaignSlug === "lancamento-2026" &&
        /^[a-z0-9-]+$/.test(value.planSlug || "") &&
        [1, 3, 6].includes(Number(value.periodMonths))
      ) return value;
    } catch {}
    return null;
  }
  async function loadPromotionReservation() {
    state.promotionLoaded = false;
    state.promotion = null;
    try {
      const data = await api("/api/promotions/lancamento-2026/reservation");
      if (!Object.hasOwn(data, "reservation")) throw new Error("Resposta da reserva promocional indisponível.");
      state.promotion = data.reservation;
      state.promotionLoaded = true;
    } finally {
      renderPromotionHandoff();
    }
  }
  function promotionReservation() {
    return state.promotion?.status === "RESERVED" ? state.promotion : null;
  }
  function renderPromotionHandoff() {
    const selection = promotionSelection();
    if (!el.promotion) return;
    const failed = new URLSearchParams(location.search).get("promotion") === "reservation-failed";
    if (!state.promotionLoaded) {
      el.promotion.hidden = false;
      el.promotion.textContent = "Não foi possível verificar a reserva promocional. Atualize a página para continuar.";
      return;
    }
    const saved = state.promotion;
    if (saved) {
      el.promotion.hidden = false;
      const offer = saved.offer;
      const planName = offer.planSlug.charAt(0).toUpperCase() + offer.planSlug.slice(1);
      const period = offer.periodMonths === 1 ? "1 mês" : `${offer.periodMonths} meses`;
      const status = saved.checkoutRequiresReview
        ? "A vaga segue reservada. O checkout anterior precisa ser conferido antes de uma nova tentativa."
        : saved.status === "CONVERTED"
        ? "Pagamento confirmado."
        : "Vaga reservada até o pagamento, mesmo após o fim da campanha ou do período grátis.";
      const attribution = saved.hasAffiliate ? " A atribuição do afiliado foi preservada." : "";
      el.promotion.textContent = `Oferta promocional selecionada: Plano ${planName}, período de ${period}. ${status}${attribution}`;
      return;
    }
    if (failed) {
      el.promotion.hidden = false;
      let failure;
      try { failure = JSON.parse(sessionStorage.getItem("nextstockPromotionReservation") || "null"); } catch {}
      const detail = failure?.status === "FAILED" && typeof failure.message === "string" ? failure.message.slice(0, 220) : "";
      const reference = /^[A-Za-z0-9_-]{8,80}$/.test(failure?.requestId || "") ? ` Referência: ${failure.requestId}.` : "";
      el.promotion.textContent = `A reserva promocional não foi concluída. ${detail}${reference}`;
      if (selection) {
        const retry = document.createElement("a");
        const params = new URLSearchParams({ promo: selection.campaignSlug, plan: selection.planSlug, period: String(selection.periodMonths) });
        retry.href = `/index.html?${params.toString()}`;
        retry.textContent = " Entrar com a conta existente para retomar a oferta";
        el.promotion.appendChild(retry);
      }
      return;
    }
    el.promotion.hidden = true;
  }
  function busy(value) { state.busy = value; permissions(); }
  function permissions() {
    const blocked = state.busy || state.preview;
    el.storefrontPanel.hidden = !state.canManage;
    for (const control of el.storefrontForm.elements) control.disabled = blocked || !state.canManage || !state.storefrontLoaded;
    for (const control of (el.storefrontProducts?.querySelectorAll("input") || [])) control.disabled = blocked || !state.canManage;
    el.storefrontCopy.disabled = !state.storefront?.publicSlug;
    el.pixPanel.hidden = !state.canManage;
    const pixBlocked = blocked || !state.canManage || !state.pixLoaded;
    [el.pixType, el.pixKey, el.pixName, el.pixCity, el.pixSave, el.pixEdit].forEach((control) => { control.disabled = pixBlocked; });
    el.pixDelete.disabled = pixBlocked || !state.pix;
    el.pixReload.disabled = state.busy || !state.canManage;
    el.pixCancel.disabled = state.busy;
    el.saveProfile.disabled = blocked;
    el.saveCompany.disabled = blocked || !state.canManage;
    el.addMachine.disabled = blocked || !state.canManage;
    el.saveMachine.disabled = blocked || !state.canManage;
    el.deleteMachine.disabled = blocked || !state.canManage || !state.selectedMachineId;
    [el.saveConnection, el.saveTerminal, el.saveRoute].forEach((button) => { button.disabled = blocked || !state.canManage; });
    if (el.productionTestBtn) {
      el.productionTestBtn.disabled = blocked || !state.productionTestAvailable;
    }
    if (el.productionTestRefundBtn) {
      el.productionTestRefundBtn.disabled = blocked || !state.productionTestRefundAvailable;
    }
    if (el.productionTestRefundDiagnosticBtn) {
      el.productionTestRefundDiagnosticBtn.disabled = blocked || !el.productionTestRefundDiagnosticAccessPanel || el.productionTestRefundDiagnosticAccessPanel.hidden;
    }
    if (el.cancelSubscription) el.cancelSubscription.disabled = blocked || !state.canManage || !canCancelSubscription();
  }

  async function bootstrap() {
    const auth = await api("/api/auth/profile");
    state.user = auth.user;
    state.selectedBranch = selectedBranch() || auth.selectedBranch || state.user?.branch;
    const context = await api("/api/system/context");
    window.setNextStockBackendContext?.(context);
    state.selectedBranch = context.selectedBranch || state.selectedBranch;
    if (!state.selectedBranch?.id) throw new Error("Selecione uma filial válida.");
    state.canManage = state.user?.role === "Admin" || state.user?.isDevSuperAdmin === true;
    state.preview = String(context.systemMode).toUpperCase() === "PREVIEW";
  }
  async function loadProfile() {
    const data = await api("/api/profile/me");
    el.name.value = data.profile?.fullName || "";
    el.profileEmail.value = data.profile?.email || "";
  }
  async function loadCompany() {
    const data = await api("/api/profile/company");
    el.company.value = data.company?.empresa || "";
    el.cnpj.value = data.company?.cnpj || "";
    el.email.value = data.company?.email || "";
    el.contact.value = data.company?.contato || "";
  }
  function renderStorefrontTitlePreview() {
    el.storefrontTitlePreview.textContent = clean(el.storefrontName.value) || "Nome da loja";
    el.storefrontTitlePreview.style.color = /^#[0-9a-f]{6}$/i.test(el.storefrontTitleColor.value) ? el.storefrontTitleColor.value : "#000000";
  }
  function normalizeStorefrontAddress(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  function storefrontLink(slug) {
    const published = state.storefrontPublicUrl;
    return published ? new URL('/loja/' + encodeURIComponent(slug), published).href
      : new URL('/loja/' + encodeURIComponent(slug), location.origin).href;
  }
  function previewStorefrontAddress() {
    const slug = normalizeStorefrontAddress(el.storefrontSlug.value || el.storefrontName.value);
    $('storefrontLinkPreview').textContent = slug ? storefrontLink(slug) : 'Informe o nome da loja para sugerir o endereço.';
  }
  async function loadStorefront() {
    if (!state.canManage) return;
    const data = await api("/api/storefront");
    state.storefront = data.storefront;
    state.storefrontPublicUrl = data.publicUrl || null;
    state.storefrontLoaded = true;
    const store = state.storefront;
    $('storefrontAliases').replaceChildren();
    for (const alias of data.aliases || []) {
      const row = document.createElement('p'); row.textContent = 'Endereço antigo: ' + alias.oldSlug + ' ';
      const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary'; button.textContent = 'Remover endereço antigo'; button.disabled = state.preview;
      button.addEventListener('click', async () => {
        if (state.busy || state.preview || !confirm('Remover este endereço antigo?')) return;
        busy(true); button.disabled = true;
        try { await api('/api/storefront/aliases/' + encodeURIComponent(alias.oldSlug), { method: 'DELETE' }); await loadStorefront(); }
        catch (error) { message(error.message, 'error'); button.disabled = false; }
        finally { busy(false); }
      });
      row.append(button); $('storefrontAliases').append(row);
    }
    el.storefrontName.value = store?.publicName || clean(el.company.value);
    el.storefrontTitleColor.value = /^#[0-9a-f]{6}$/i.test(store?.titleColor || "") ? store.titleColor : "#000000";
    renderStorefrontTitlePreview();
    el.storefrontSlug.value = store?.publicSlug || "";
    previewStorefrontAddress();
    $("deleteStorefrontLink").hidden = !store;
    el.storefrontStatus.value = store?.status || "draft";
    el.storefrontFulfillment.value = store?.pickupEnabled && store?.deliveryEnabled ? "both" : store?.deliveryEnabled ? "delivery" : "pickup";
    el.storefrontLink.value = store ? storefrontLink(store.publicSlug) : "";
    el.storefrontOpen.hidden = !store;
    if (store) el.storefrontOpen.href = el.storefrontLink.value;

    el.storefrontMessage.textContent = store?.status === "active" ? "Loja publicada. Os clientes verão os produtos marcados abaixo." : "A loja pública está em rascunho ou pausada.";
    if (store) { el.storefrontMessage.textContent = data.publicAvailability?.message || el.storefrontMessage.textContent;  }
    permissions();
  }

  async function saveStorefront(event) {
    event.preventDefault();
    if (state.busy || state.preview || !state.canManage || !state.storefrontLoaded) return;
    busy(true);
    try {
      const fulfillment = el.storefrontFulfillment.value;
      const saved = await api("/api/storefront", {
        method: "POST", body: JSON.stringify({
          branchId: state.selectedBranch.id, publicName: clean(el.storefrontName.value), titleColor: el.storefrontTitleColor.value,
          publicSlug: normalizeStorefrontAddress(el.storefrontSlug.value || el.storefrontName.value), status: el.storefrontStatus.value,
          publicDescription: state.storefront?.publicDescription || undefined,
          orderingEnabled: true, pickupEnabled: fulfillment !== "delivery", deliveryEnabled: fulfillment !== "pickup",
        }),
      });
      await loadStorefront();
      const available = saved.publicAvailability?.available;
      message(available ? "Loja salva e disponível para clientes." : "Configuração salva. " + (saved.publicAvailability?.message || "Confira a disponibilidade da loja abaixo."), available ? "success" : "warning");
    } finally { busy(false); }
  }

  function renderPixSettings() {
    const pix = state.pix;
    el.pixForm.hidden = true;
    el.pixEdit.textContent = pix ? "Editar chave Pix" : "Cadastrar chave Pix";
    el.pixType.value = pix?.keyType || "CPF";
    el.pixKey.value = pix?.key || "";
    el.pixName.value = pix?.receiverName || "";
    el.pixCity.value = pix?.receiverCity || "";
    el.pixSummary.textContent = pix ? `${pix.key} · ${pix.receiverName} · ${pix.receiverCity}` : "";
    $("pixBranchLabel").textContent = `Uma chave por filial. Filial atual: ${state.selectedBranch?.name || "selecionada"}.`;
    el.pixStatus.textContent = (pix ? "Chave Pix cadastrada." : "Nenhuma chave Pix cadastrada.") + (state.pendingPixOrders ? ` Há ${state.pendingPixOrders} pedidos Pix pendentes. Eles mantêm a chave original; mantenha essa chave válida no banco até concluir esses pedidos.` : '');
    permissions();
  }

  async function loadPixSettings() {
    if (!state.canManage) return;
    state.pixLoaded = false;
    permissions();
    try {
      const data = await api("/api/profile/pix");
      state.pix = data.pix;
      state.pendingPixOrders = data.pendingPixOrders || 0;
      state.pixLoaded = true;
      renderPixSettings();
    } catch (error) {
      el.pixForm.hidden = true;
      el.pixSummary.textContent = "";
      el.pixStatus.textContent = "Não foi possível carregar a chave Pix. Clique em Atualizar para tentar novamente.";
      throw error;
    }
  }

  async function savePixSettings(event) {
    event.preventDefault();
    if (state.busy || !state.pixLoaded || state.preview || !state.canManage) return;
    if (state.pix && !confirm('A nova chave será usada nos próximos pedidos. Pedidos anteriores mantêm o Pix original. Mantenha a chave antiga válida no banco até concluir os pendentes. Continuar?')) return;
    busy(true);
    try {
      const data = await api("/api/profile/pix", {
        method: "PATCH",
        body: JSON.stringify({
          keyType: el.pixType.value, key: el.pixKey.value.trim(),
          receiverName: clean(el.pixName.value), receiverCity: clean(el.pixCity.value),
          revision: state.pix?.revision || null,
        }),
      });
      state.pix = data.pix;
      renderPixSettings();
      message("Chave Pix salva.", "success");
    } catch (error) {
      if (error.status === 409) await loadPixSettings();
      message(error.message, "error");
      el.pixStatus.textContent = error.message;
    } finally {
      busy(false);
    }
  }

  async function deletePixSettings() {
    if (state.busy || !state.pixLoaded || !state.pix || state.preview || !state.canManage) return;
    if (!confirm("Excluir a chave Pix desta filial? Novos pedidos não oferecerão Pix. Pedidos já criados mantêm a chave original; mantenha-a válida no banco enquanto houver pagamentos pendentes.")) return;
    busy(true);
    try {
      await api("/api/profile/pix", { method: "DELETE", body: JSON.stringify({ revision: state.pix.revision }) });
      state.pix = null;
      renderPixSettings();
      message("Chave Pix excluída.", "success");
    } catch (error) {
      if (error.status === 409) await loadPixSettings();
      message(error.message, "error");
      el.pixStatus.textContent = error.message;
    } finally {
      busy(false);
    }
  }

  async function loadProductionTestCapability() {
    if (!el.productionTestPanel) return;
    const data = await api("/api/billing/production-test-capability");
    state.productionTestAvailable = data.enabled === true;
    el.productionTestPanel.hidden = !state.productionTestAvailable;
    renderProductionTestRefundDiagnosticAvailability();
    permissions();
  }
  function renderProductionTestRefundDiagnosticAvailability() {
    if (!el.productionTestRefundDiagnosticAccessPanel) return;
    el.productionTestRefundDiagnosticAccessPanel.hidden = !(
      state.productionTestAvailable || state.productionTestRefundVisible
    );
  }
  async function loadProductionTestRefundCapability() {
    if (!el.productionTestRefundPanel) return;
    const data = await api("/api/billing/production-test-refund-capability");
    state.productionTestRefundAvailable = data.enabled === true;
    state.productionTestRefundVisible = data.visible === true;
    state.productionTestRefundAction = data.action || "NONE";
    el.productionTestRefundPanel.hidden = data.visible !== true;
    renderProductionTestRefundDiagnosticAvailability();
    if (el.productionTestRefundDescription) {
      const descriptions = {
        REQUEST: "Disponível apenas para a validação técnica. O estorno cancela a renovação e suspende o acesso após a confirmação do Mercado Pago.",
        RETRY: "A tentativa anterior não foi concluída pelo Mercado Pago. Você pode tentar novamente com segurança; nenhuma renovação futura será criada.",
        RECONCILE: "O resultado da solicitação anterior ainda não pôde ser confirmado. Verifique o status antes de qualquer nova cobrança.",
        NONE: data.refundState === "FAILED_FINAL"
          ? "O Mercado Pago recusou o estorno do teste. A renovação já foi cancelada; não será feita nova tentativa automática."
          : "O estorno do teste está sendo processado. Aguarde a confirmação do Mercado Pago.",
      };
      const resolutionDescriptions = {
        PAYMENT_RESOLVED_REFUND_UNCONFIRMED: "A cobrança foi identificada, mas o resultado do estorno anterior ainda precisa ser confirmado no Mercado Pago. Nenhum novo estorno será enviado.",
        PAYMENT_RESOLUTION_NOT_FOUND: "Não foi encontrada uma cobrança elegível de R$ 1,00 para esta assinatura. Nenhum estorno adicional será enviado.",
        PAYMENT_RESOLUTION_AMBIGUOUS: "Foram encontradas cobranças que não podem ser diferenciadas com segurança. Nenhum estorno adicional será enviado.",
        PAYMENT_RESOLUTION_VALIDATION_FAILED: "A cobrança localizada não passou nas validações de assinatura, valor, moeda ou referência. Nenhum estorno será enviado.",
        PAYMENT_RESOLUTION_ALREADY_RECORDED: "A cobrança já foi registrada por outra confirmação. Nenhum novo estorno será enviado automaticamente.",
      };
      el.productionTestRefundDescription.textContent = resolutionDescriptions[data.diagnostic]
        || descriptions[state.productionTestRefundAction]
        || descriptions.NONE;
    }
    if (el.productionTestRefundBtn) {
      el.productionTestRefundBtn.textContent = state.productionTestRefundAction === "RETRY"
        ? "Tentar estorno novamente — R$ 1,00"
        : state.productionTestRefundAction === "RECONCILE"
          ? "Verificar status do estorno"
          : "Solicitar estorno do teste — R$ 1,00";
    }
    permissions();
  }

  async function loadBilling() {
    const data = await api("/api/billing/subscription");
    const subscription = data.subscription;
    state.subscription = subscription || null;
    state.promotionalPlanChangeUnavailable = Boolean(data.promotionalPlanChangeUnavailable);
    state.pendingPlanChange = data.pendingPlanChange || null;
    const entitlement = data.entitlement || {};
    const plan = subscription?.plan;
    state.ownerManagedPlan = ["SPECIAL_PLAN", "OWNER_ACCESS_REVOKED", "OWNER_ACCESS_PENDING"].includes(entitlement.reason);
    if (state.ownerManagedPlan) {
      const special = entitlement.reason === "SPECIAL_PLAN";
      el.currentPlan.textContent = special ? "Plano especial" : "Acesso administrado";
      el.currentBadge.textContent = special ? "Ativo" : entitlement.reason === "OWNER_ACCESS_PENDING" ? "Em análise" : "Cancelado";
      el.details.textContent = "Acesso administrado pelo responsável do NextStock.";
      renderTrialExpiredAlert(entitlement);
      renderCancellation(null);
      updatePlanActionsForCancellation();
      return;
    }
    el.currentPlan.textContent = plan ? `Plano atual: ${plan.name}` : "Período gratuito";
    el.currentBadge.textContent = subscription?.status || entitlement.reason || "Sem assinatura";
    const details = [];
    if (subscription?.trialEndsAt) details.push(`Trial termina em ${date(subscription.trialEndsAt)} (${data.trialDaysRemaining || 0} dia(s) restante(s)).`);
    if (subscription?.currentPeriodEndsAt) details.push(`Período pago até ${date(subscription.currentPeriodEndsAt)}.`);
    if (state.pendingPlanChange) {
      const change = state.pendingPlanChange;
      const when = change.effectiveAt ? date(change.effectiveAt) : "a próxima renovação";
      details.push(`Mudança para ${change.planName} (${money(change.priceCents, change.currency)}) solicitada para ${when}. ${change.state === "awaiting_payment" ? "Aguardando pagamento da renovação." : "Aguardando confirmação do Mercado Pago."}`);
    }
    if (subscription?.status === "canceled" && subscription?.cancelAtPeriodEnd && subscription?.currentPeriodEndsAt) details.push("A renovação foi cancelada; seu acesso permanece ativo até essa data.");
    if (entitlement.reason === "TRIAL_EXPIRED") details.push("Seu período de teste terminou.");
    el.details.textContent = details.join(" ");
    renderTrialExpiredAlert(entitlement);
    renderCancellation(subscription);
    updatePlanActionsForCancellation();
  }
  async function loadServerUsage() {
    if (!state.canManage || !el.serverUsagePanel) return;
    const data = await api("/api/billing/subscription/server-usage");
    const usage = data.usage || {};
    el.serverUsagePanel.hidden = false;
    if (!usage.available) {
      el.serverUsageDescription.textContent = "Estimativa de uso do servidor temporariamente indisponível. Nenhum percentual é exibido até que a fonte de medição esteja configurada e atualizada.";
      el.serverUsageMeter.className = "usage-meter";
      el.serverUsageMeter.firstElementChild.style.width = "0%";
      return;
    }
    const displayed = Math.max(0, Math.min(100, Number(usage.percentage || 0)));
    const actual = Number(usage.actualPercentage || 0);
    const label = actual > 100 ? `${actual}% do limite estimado` : `${displayed}% de uso estimado`;
    el.serverUsageDescription.textContent = `Uso estimado do servidor: ${label}. Atualizado em ${date(usage.updatedAt)}.`;
    el.serverUsageMeter.className = `usage-meter${usage.status === "LIMIT_REACHED" ? " limit" : usage.status === "ATTENTION" ? " attention" : ""}`;
    el.serverUsageMeter.firstElementChild.style.width = `${displayed}%`;
  }
  function renderTrialExpiredAlert(entitlement) {
    if (!el.trialExpiredAlert) return;
    const trialExpired = entitlement?.reason === "TRIAL_EXPIRED";
    el.trialExpiredAlert.hidden = !trialExpired;
    if (!trialExpired) {
      el.trialExpiredAlert.textContent = "";
      return;
    }
    el.trialExpiredAlert.textContent = state.canManage
      ? "Seu período de teste terminou. Escolha um plano abaixo para continuar usando o NextStock."
      : "O período de teste terminou. Peça a um administrador da empresa para escolher um plano e concluir a assinatura.";
  }
  function cancellationPeriodActive() {
    return Boolean(state.subscription?.status === "canceled" && state.subscription?.cancelAtPeriodEnd && state.subscription?.currentPeriodEndsAt && new Date(state.subscription.currentPeriodEndsAt) > new Date());
  }
  function updatePlanActionsForCancellation() {
    if (!state.ownerManagedPlan && !cancellationPeriodActive()) return;
    el.plans.querySelectorAll("button[data-billing-plan-action]").forEach((button) => {
      button.disabled = true;
      button.title = state.ownerManagedPlan ? "Acesso administrado pelo responsável do NextStock." : "A renovação foi cancelada. Um novo checkout poderá ser criado após o fim do período já pago.";
    });
  }
  function canCancelSubscription() {
    return Boolean(!state.ownerManagedPlan && state.subscription && !["canceled", "expired", "suspended"].includes(state.subscription.status));
  }
  function renderCancellation(subscription) {
    if (!el.cancellationPanel) return;
    const available = canCancelSubscription();
    el.cancellationPanel.hidden = !available;
    if (!available) return;
    const hasPaidPeriod = Boolean(subscription.currentPeriodEndsAt && new Date(subscription.currentPeriodEndsAt) > new Date());
    el.cancellationTitle.textContent = hasPaidPeriod ? "Cancelar renovação" : "Cancelar assinatura";
    el.cancellationDescription.textContent = hasPaidPeriod ? `Nenhuma cobrança futura será feita. Você continuará com acesso até ${date(subscription.currentPeriodEndsAt)}.` : "A assinatura será cancelada e nenhuma cobrança futura será feita.";
    el.cancelSubscription.textContent = hasPaidPeriod ? "Cancelar renovação" : "Cancelar assinatura";
  }
  async function loadPlans() {
    const data = await api("/api/billing/plans");
    el.plans.replaceChildren();
    for (const plan of data.plans || []) {
      const card = document.createElement("article"); card.className = "plan";
      const image = document.createElement("img"); image.src = planImages[plan.slug] || planImages.ouro; image.alt = plan.name;
      const title = document.createElement("strong"); title.textContent = plan.name;
      const description = document.createElement("span"); description.textContent = plan.description || "";
      const price = document.createElement("span"); price.className = "price";
      const action = document.createElement("button");
      const reservation = promotionReservation();
      const selected = reservation?.offer;
      const isPromotionPlan = selected?.planSlug === plan.slug;
      const offer = reservation?.offer;
      const confirmedOffer = isPromotionPlan && offer?.planSlug === plan.slug &&
        offer?.periodMonths === Number(selected.periodMonths);
      const chargeLabel = { 1: "mês", 3: "trimestre", 6: "semestre" }[offer?.chargeIntervalMonths];
      price.textContent = isPromotionPlan
        ? confirmedOffer
          ? offer.chargeIntervalMonths === offer.periodMonths && chargeLabel
            ? `${money(offer.chargeAmountCents, plan.currency)} por ${chargeLabel}`
            : `${money(offer.chargeAmountCents ?? offer.monthlyPriceCents, plan.currency)}/mês · total ${money(offer.totalPriceCents, plan.currency)}`
          : "Preço promocional disponível após confirmar a reserva"
        : money(plan.priceCents, plan.currency);
      const promotionReady = state.promotionLoaded && (!selected ||
        (confirmedOffer && Boolean(reservation?.reservationId) && !reservation.checkoutRequiresReview));
      const scheduledChangeAvailable = Boolean(isCurrentSubscriptionActive() && !state.promotionalPlanChangeUnavailable && state.subscription?.currentPeriodEndsAt && new Date(state.subscription.currentPeriodEndsAt) > new Date() && state.subscription?.plan?.slug !== plan.slug);
      action.textContent = scheduledChangeAvailable
        ? `Mudar para ${plan.name} na próxima renovação`
        : isPromotionPlan
        ? `Continuar com ${plan.name} — ${selected.periodMonths === 1 ? "1 mês" : `${selected.periodMonths} meses`}`
        : "Escolher plano";
      action.dataset.billingPlanAction = "true";
      action.disabled = state.preview || !state.canManage || !plan.checkoutAvailable || !promotionReady || cancellationPeriodActive() || Boolean(state.pendingPlanChange) || Boolean(state.promotionalPlanChangeUnavailable && isCurrentSubscriptionActive());
      if (state.promotionalPlanChangeUnavailable && isCurrentSubscriptionActive()) action.title = "A troca de assinatura promocional ainda não está disponível. O plano atual permanece ativo conforme contratado.";
      if (state.preview) action.title = "Modo visualização: ação bloqueada.";
      if (!plan.checkoutAvailable) action.title = "Checkout ainda não configurado para este plano.";
      if (selected && !promotionReady) action.title = "A oferta promocional ainda não possui uma reserva válida.";
      action.addEventListener("click", run(() => scheduledChangeAvailable ? requestPlanChange(plan.slug, plan.name) : startCheckout(plan.slug)));
      card.append(image, title, description, price, action); el.plans.appendChild(card);
    }
    updatePlanActionsForCancellation();
  }
  function isCurrentSubscriptionActive() {
    const current = state.subscription;
    return current?.status === "active";
  }
  async function requestPlanChange(planSlug, planName) {
    const end = state.subscription?.currentPeriodEndsAt ? date(state.subscription.currentPeriodEndsAt) : "a próxima renovação";
    if (!confirm(`Programar a mudança para ${planName} na próxima renovação? O plano atual continuará ativo até ${end}.`)) return;
    busy(true);
    try {
      const key = idempotencyKeyFor(`nextstockPlanChange:${planSlug}`);
      const result = await api("/api/billing/subscription/plan-change", { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ planSlug }) });
      message(result.pending ? "Mudança solicitada. O plano será atualizado após a confirmação do Mercado Pago." : "Mudança de plano processada.", "success");
      sessionStorage.removeItem(`nextstockPlanChange:${planSlug}`);
      await loadBilling();
      await loadPromotionReservation();
      await loadPlans();
    } finally { busy(false); }
  }
  function idempotencyKeyFor(storageKey) {
    let idempotencyKey = sessionStorage.getItem(storageKey);
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID();
      sessionStorage.setItem(storageKey, idempotencyKey);
    }
    return idempotencyKey;
  }

  async function startProductionTestCheckout() {
    if (!state.productionTestAvailable) return;
    busy(true);
    message("Criando checkout de validação...");
    try {
      const storageKey = "nextstockProductionTestBillingIntent";
      const idempotencyKey = idempotencyKeyFor(storageKey);
      const checkout = await api("/api/billing/production-test-checkout", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
      });
      if (!checkout.checkoutUrl) {
        message("Checkout em processamento. Tente novamente com segurança.");
        return;
      }
      sessionStorage.setItem("nextstockBillingCheckoutId", checkout.checkoutId);
      sessionStorage.removeItem(storageKey);
      location.assign(checkout.checkoutUrl);
    } finally {
      busy(false);
    }
  }
  async function refundProductionTest() {
    if (!state.productionTestRefundAvailable) return;
    const checking = state.productionTestRefundAction === "RECONCILE";
    const retrying = state.productionTestRefundAction === "RETRY";
    const confirmation = checking
      ? "Verificar se o Mercado Pago confirmou o estorno? Nenhuma nova cobrança será criada."
      : retrying
        ? "Tentar novamente o estorno do teste de R$ 1,00? A renovação já está cancelada."
        : "Solicitar o estorno do teste de R$ 1,00? A renovação será cancelada e o acesso será suspenso após a confirmação do Mercado Pago.";
    if (!confirm(confirmation)) return;
    busy(true);
    message(checking ? "Verificando status do estorno..." : "Solicitando estorno do teste...");
    try {
      const result = await api("/api/billing/production-test-refund", { method: "POST", body: JSON.stringify({}) });
      const refundStatus = result.result?.status;
      const diagnostic = result.result?.diagnostic;
      const resultMessage = result.result?.accepted
        ? "Estorno do teste confirmado. O acesso foi suspenso."
        : diagnostic === "PAYMENT_RESOLVED_REFUND_UNCONFIRMED"
          ? "A cobrança foi localizada, mas o estorno anterior ainda não foi confirmado. Nenhum novo estorno foi enviado."
          : diagnostic === "PAYMENT_RESOLUTION_NOT_FOUND"
            ? "Não foi encontrada uma cobrança elegível de R$ 1,00 para esta assinatura. Nenhum estorno foi reenviado."
            : diagnostic === "PAYMENT_RESOLUTION_AMBIGUOUS"
              ? "Existem cobranças que não podem ser diferenciadas com segurança. Nenhum estorno foi reenviado."
            : diagnostic === "PAYMENT_RESOLUTION_VALIDATION_FAILED"
              ? "A cobrança localizada não passou nas validações de segurança. Nenhum estorno foi reenviado."
        : refundStatus === "FAILED_RETRYABLE"
          ? "O Mercado Pago não concluiu o estorno agora. Você poderá tentar novamente com segurança."
          : refundStatus === "FAILED_FINAL"
            ? "O Mercado Pago recusou o estorno. A renovação já foi cancelada; nenhuma nova tentativa será feita automaticamente."
            : "O estorno ainda não foi confirmado pelo Mercado Pago. Verifique o status novamente mais tarde.";
      message(resultMessage, result.result?.accepted ? "success" : "error");
      await Promise.all([loadBilling(), loadProductionTestCapability(), loadProductionTestRefundCapability()]);
    } finally { busy(false); }
  }
  async function loadProductionTestRefundDiagnostic() {
    if (!el.productionTestRefundDiagnosticPanel || !el.productionTestRefundDiagnosticOutput) return;
    busy(true);
    message("Consultando diagnóstico do estorno...");
    try {
      const data = await api("/api/billing/production-test-refund-diagnostic");
      const diagnostic = {
        requestId: data.requestId || null,
        ...(data.diagnostic || {}),
      };
      state.productionTestRefundDiagnostic = JSON.stringify(diagnostic, null, 2);
      el.productionTestRefundDiagnosticOutput.textContent = state.productionTestRefundDiagnostic;
      el.productionTestRefundDiagnosticPanel.hidden = false;
      el.productionTestRefundDiagnosticPanel.open = true;
      if (el.copyProductionTestRefundDiagnosticBtn) el.copyProductionTestRefundDiagnosticBtn.hidden = false;
      message("Diagnóstico carregado. Nenhuma cobrança, cancelamento ou estorno foi executado.", "success");
    } finally { busy(false); }
  }
  async function copyProductionTestRefundDiagnostic() {
    if (!state.productionTestRefundDiagnostic || !navigator.clipboard?.writeText) {
      message("Não foi possível copiar o diagnóstico neste navegador.", "error");
      return;
    }
    await navigator.clipboard.writeText(state.productionTestRefundDiagnostic);
    message("Diagnóstico copiado.", "success");
  }

  async function startCheckout(planSlug) {
    const reservation = promotionReservation();
    if (!state.promotionLoaded || (reservation && (reservation.offer.planSlug !== planSlug || reservation.checkoutRequiresReview))) {
      message("A oferta promocional selecionada ainda não está pronta para o checkout.", "error");
      return;
    }
    if (reservation?.checkout?.checkoutUrl) {
      sessionStorage.setItem("nextstockBillingCheckoutId", reservation.checkout.checkoutId);
      location.assign(reservation.checkout.checkoutUrl);
      return;
    }
    busy(true); message("Criando checkout...");
    try {
      const storageKey = `nextstockBillingIntent:${planSlug}:${reservation?.reservationId || "normal"}`;
      const idempotencyKey = idempotencyKeyFor(storageKey);
      const checkout = await api("/api/billing/checkout", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          planSlug,
          ...(reservation?.reservationId
            ? { promotionReservationId: reservation.reservationId }
            : {}),
        }),
      });
      if (!checkout.checkoutUrl) { message("Checkout em processamento. Tente novamente com segurança."); return; }
      sessionStorage.setItem("nextstockBillingCheckoutId", checkout.checkoutId);
      sessionStorage.removeItem(storageKey);
      location.assign(checkout.checkoutUrl);
    } finally { busy(false); }
  }
  async function cancelSubscription() {
    if (!canCancelSubscription()) return;
    const hasPaidPeriod = Boolean(state.subscription?.currentPeriodEndsAt && new Date(state.subscription.currentPeriodEndsAt) > new Date());
    const confirmation = hasPaidPeriod ? `Cancelar a renovação? Você manterá o acesso até ${date(state.subscription.currentPeriodEndsAt)} e não haverá nova cobrança.` : "Cancelar esta assinatura? Não haverá nova cobrança.";
    if (!confirm(confirmation)) return;
    busy(true);
    try {
      const result = await api("/api/billing/subscription/cancel", { method: "POST", body: JSON.stringify({}) });
      await loadBilling();
      message(result.subscription?.cancelAtPeriodEnd ? `Renovação cancelada. Seu acesso permanece ativo até ${date(result.subscription.currentPeriodEndsAt)}.` : "Assinatura cancelada.", "success");
    } finally { busy(false); }
  }
  async function pollCheckout() {
    const checkoutId = sessionStorage.getItem("nextstockBillingCheckoutId");
    if (!checkoutId) return;
    const result = await api(`/api/billing/checkout/${encodeURIComponent(checkoutId)}/status`);
    if (result.status === "COMPLETED") {
      sessionStorage.removeItem("nextstockBillingCheckoutId");
      message("Pagamento confirmado. Seu acesso foi liberado.", "success");
      await loadBilling();
      await loadPromotionReservation();
      await loadPlans();
    } else {
      message("Pagamento aguardando confirmação segura do gateway. O retorno do checkout não libera acesso.");
    }
  }
  async function saveProfile() {
    busy(true);
    try { await api("/api/profile/me", { method: "PATCH", body: JSON.stringify({ fullName: clean(el.name.value) }) }); message("Perfil salvo.", "success"); }
    finally { busy(false); }
  }
  async function saveCompany() {
    if (!el.company.reportValidity()) return;
    busy(true);
    try {
      await api("/api/profile/company", { method: "PATCH", body: JSON.stringify({
        empresa: clean(el.company.value), cnpj: clean(el.cnpj.value),
        email: clean(el.email.value), contato: clean(el.contact.value),
      }) });
      message("Empresa salva.", "success");
    } finally { busy(false); }
  }
  async function loadMachines() {
    try {
      const data = await api("/api/payment-machines");
      state.machines = data.machines || []; renderMachines();
    } catch (error) {
      if (error.status === 402) el.machineList.textContent = "Maquininhas ficam indisponíveis até a assinatura ser regularizada.";
      else throw error;
    }
  }
  function renderMachines() {
    el.machineList.replaceChildren();
    if (!state.machines.length) { el.machineList.textContent = "Nenhuma maquininha cadastrada."; return; }
    for (const machine of state.machines) {
      const card = document.createElement("article"); card.className = `machine${machine.id === state.selectedMachineId ? " selected" : ""}`;
      card.textContent = [machine.name, machine.model, machine.status].filter(Boolean).join(" · ");
      card.addEventListener("click", () => selectMachine(machine)); el.machineList.appendChild(card);
    }
  }
  function selectMachine(machine) {
    state.selectedMachineId = machine.id; el.machineName.value = machine.name || "";
    el.machineProvider.value = machine.provider || ""; el.machineModel.value = machine.model || "";
    el.machineFee.value = machine.feePercent ?? ""; el.machineStatus.value = machine.status || "ativa";
    renderMachines(); permissions();
  }
  function clearMachine() {
    state.selectedMachineId = null; el.machineName.value = ""; el.machineProvider.value = "";
    el.machineModel.value = ""; el.machineFee.value = ""; el.machineStatus.value = "ativa";
    renderMachines(); permissions();
  }
  async function saveMachine() {
    const name = clean(el.machineName.value);
    if (name.length < 2 || name.length > 120) {
      message("Informe um nome de 2 a 120 caracteres para a maquininha.", "error");
      return;
    }
    if (!el.machineFee.reportValidity()) return;
    const model = clean(el.machineModel.value);
    const body = { name, status: el.machineStatus.value };
    if (state.selectedMachineId) {
      body.provider = el.machineProvider.value || "outro";
      body.model = model;
      body.feePercent = el.machineFee.value === "" ? 0 : el.machineFee.valueAsNumber;
    } else {
      if (el.machineProvider.value) body.provider = el.machineProvider.value;
      if (model) body.model = model;
      if (el.machineFee.value !== "") body.feePercent = el.machineFee.valueAsNumber;
    }
    busy(true);
    try {
      await api(state.selectedMachineId ? `/api/payment-machines/${state.selectedMachineId}` : "/api/payment-machines",
        { method: state.selectedMachineId ? "PATCH" : "POST", body: JSON.stringify(body) });
      clearMachine(); await loadMachines(); message("Maquininha salva.", "success");
    } finally { busy(false); }
  }
  async function deleteMachine() {
    if (!state.selectedMachineId || !confirm("Inativar esta maquininha?")) return;
    busy(true);
    try { await api(`/api/payment-machines/${state.selectedMachineId}`, { method: "DELETE" }); clearMachine(); await loadMachines(); }
    finally { busy(false); }
  }

  async function loadPaymentConfiguration() {
    state.paymentConfig = await api("/api/payments/configuration");
    const pagarmeOption=el.connectionProvider.querySelector('[value="PAGARME"]'); pagarmeOption.disabled=!state.paymentConfig.featureAvailability?.pagarme; pagarmeOption.textContent=state.paymentConfig.featureAvailability?.pagarme?"Pagar.me":"Pagar.me — indisponível";
    const stoneOption=el.terminalProvider.querySelector('[value="STONE"]'); stoneOption.disabled=!state.paymentConfig.featureAvailability?.stone; stoneOption.textContent=state.paymentConfig.featureAvailability?.stone?"Stone — cadastro manual":"Stone — indisponível"; if(stoneOption.disabled) el.terminalProvider.value="MERCADO_PAGO";
    el.connectionList.replaceChildren(); el.terminalList.replaceChildren(); el.routeList.replaceChildren();
    const active = (state.paymentConfig.connections || []).filter((item) => item.status === "ACTIVE");
    for (const connection of state.paymentConfig.connections || []) {
      const card = document.createElement("div"); card.className = "payment-item";
      card.textContent = `${connection.displayName} · ${connection.providerCode} · ${connection.status} · conta ${connection.externalAccountId || "não identificada"}`;
      el.connectionList.appendChild(card);
    }
    if (!state.paymentConfig.connections?.length) el.connectionList.textContent = "Nenhuma conexão configurada.";
    for (const terminal of state.paymentConfig.terminals || []) { const card=document.createElement("div");card.className="payment-item";card.textContent=`${terminal.nickname} · ${terminal.providerCode} · ${terminal.integrationMode === "MANUAL" ? "Cadastrada, não integrada" : terminal.integrationMode} · ${terminal.status}`;el.terminalList.appendChild(card); }
    if (!state.paymentConfig.terminals?.length) el.terminalList.textContent = "Nenhum terminal cadastrado nesta filial.";
    for (const route of state.paymentConfig.routes || []) { const card=document.createElement("div");card.className="payment-item";card.textContent=`${route.method} / ${route.context} → ${route.connection.displayName}`;el.routeList.appendChild(card); }
    if (!state.paymentConfig.routes?.length) el.routeList.textContent = "Nenhuma preferência definida.";
    for (const select of [el.terminalConnection,el.routeConnection]) { select.replaceChildren(); const empty=document.createElement("option");empty.value="";empty.textContent="Selecione";select.appendChild(empty);for(const connection of active){const option=document.createElement("option");option.value=connection.id;option.textContent=connection.displayName;select.appendChild(option);} }
  }
  async function savePaymentConnection() { busy(true); try { await api("/api/payments/connections",{method:"POST",body:JSON.stringify({providerCode:el.connectionProvider.value,displayName:clean(el.connectionName.value),accessToken:el.accessToken.value})}); el.accessToken.value="";await loadPaymentConfiguration();message("Conexão validada e protegida.","success"); } finally { busy(false); } }
  async function savePaymentTerminal() { busy(true); try { await api("/api/payments/terminals",{method:"POST",body:JSON.stringify({nickname:clean(el.terminalNickname.value),providerCode:el.terminalProvider.value,connectionId:el.terminalConnection.value||undefined,integrationMode:el.terminalMode.value,serialNumber:clean(el.terminalSerial.value)||undefined,notes:clean(el.terminalNotes.value)||undefined,manufacturer:clean(el.terminalManufacturer.value)||undefined,model:clean(el.terminalModel.value)||undefined,externalDeviceId:clean(el.terminalExternalId.value)||undefined})});el.terminalSerial.value="";await loadPaymentConfiguration();message("Terminal cadastrada; cadastro manual não significa integração.","success"); } finally { busy(false); } }
  async function savePaymentRoute() { busy(true); try { await api("/api/payments/routing",{method:"POST",body:JSON.stringify({method:el.routeMethod.value,context:el.routeContext.value,connectionId:el.routeConnection.value})});await loadPaymentConfiguration();message("Preferência de processamento salva.","success"); } finally { busy(false); } }

  function run(action) { return () => action().catch((error) => { message(error.message, "error"); busy(false); }); }
  el.storefrontName.addEventListener("input", () => { renderStorefrontTitlePreview(); previewStorefrontAddress(); });
  el.storefrontSlug.addEventListener("input", previewStorefrontAddress);
  $('deleteStorefrontLink').addEventListener('click', async () => {
    if (state.busy || state.preview || !state.canManage || !state.storefront) return;
    if (!confirm('Excluir o link público e seus endereços antigos? Produtos, pedidos e comprovantes serão preservados.')) return;
    busy(true);
    try { await api('/api/storefront', { method: 'DELETE' }); await loadStorefront(); message('Link público excluído.', 'success'); }
    catch (error) { message(error.message, 'error'); }
    finally { busy(false); }
  });
  el.storefrontTitleColor.addEventListener("input", renderStorefrontTitlePreview);
  $("changeStorefrontTitleColor").addEventListener("click", () => { el.storefrontTitleColor.click(); });
  $("resetStorefrontTitleColor").addEventListener("click", () => { el.storefrontTitleColor.value = "#000000"; renderStorefrontTitlePreview(); });
  el.storefrontForm.addEventListener("submit", (event) => { saveStorefront(event).catch((error) => message(error.message, "error")); });
  el.storefrontCopy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(el.storefrontLink.value); message("Link da loja copiado.", "success"); }
    catch { el.storefrontLink.focus(); el.storefrontLink.select(); message("Selecione e copie o link da loja."); }
  });
  el.pixEdit.addEventListener("click", () => {
    if (state.busy || state.preview || !state.canManage || !state.pixLoaded) return;
    el.pixForm.hidden = false;
    el.pixKey.focus();
  });
  el.pixCancel.addEventListener("click", renderPixSettings);
  el.pixForm.addEventListener("submit", (event) => { savePixSettings(event).catch((error) => message(error.message, "error")); });
  el.pixDelete.addEventListener("click", run(deletePixSettings));
  el.pixReload.addEventListener("click", run(loadPixSettings));
  el.saveProfile.addEventListener("click", run(saveProfile)); el.saveCompany.addEventListener("click", run(saveCompany));
  el.addMachine.addEventListener("click", clearMachine); el.saveMachine.addEventListener("click", run(saveMachine));
  el.deleteMachine.addEventListener("click", run(deleteMachine));
  el.saveConnection.addEventListener("click", run(savePaymentConnection)); el.saveTerminal.addEventListener("click", run(savePaymentTerminal)); el.saveRoute.addEventListener("click", run(savePaymentRoute));
  el.productionTestBtn?.addEventListener("click", run(startProductionTestCheckout));
  el.productionTestRefundBtn?.addEventListener("click", run(refundProductionTest));
  el.productionTestRefundDiagnosticBtn?.addEventListener("click", run(loadProductionTestRefundDiagnostic));
  el.copyProductionTestRefundDiagnosticBtn?.addEventListener("click", run(copyProductionTestRefundDiagnostic));
  el.cancelSubscription?.addEventListener("click", run(cancelSubscription));
  (async () => {
    if (window.isNextStockDemoMode?.()) {
      state.preview = true;
      message("Modo visualizacao: perfil, assinatura e pagamentos sao somente demonstrativos.");
      permissions();
      return;
    }
    try {
      await bootstrap();
      const loaders = [
        loadProfile(),
        loadCompany(),
        loadBilling(),
        loadPromotionReservation().then(loadPlans),
        loadMachines(),
        loadPaymentConfiguration(),
        loadProductionTestCapability(),
        loadProductionTestRefundCapability(),
      ];
      const sections = ["perfil", "empresa", "assinatura", "planos", "maquininhas", "configuração de pagamentos", "teste de pagamento", "teste de estorno"];
      if (state.canManage) { loaders.push(loadServerUsage(), loadPixSettings(), loadStorefront()); sections.push("uso do servidor", "chave Pix", "loja pública"); }
      const results = await Promise.allSettled(loaders);
      permissions();
      const failures = results.flatMap((result, index) => result.status === "rejected" ? [{ section: sections[index], error: result.reason }] : []);
      const authFailure = failures.find(({ error }) => error?.status === 401)?.error;
      if (authFailure) throw authFailure;
      const returned = new URLSearchParams(location.search).has("billingReturn");
      if (returned || sessionStorage.getItem("nextstockBillingCheckoutId")) await pollCheckout();
      else if (failures.length) message(`Perfil carregado parcialmente. Dados indisponíveis: ${failures.map(({ section }) => section).join(", ")}. Atualize a página para tentar novamente.`, "error");
      else message(state.preview ? "Modo visualização." : "Dados carregados.");
    } catch (error) { message(error.message, "error"); permissions(); }
  })();
})();
