(function () {
  if (window.isNextStockDemoMode?.()) return;

  const itemsPerPage = 10;
  let currentPage = 1;
  let currentOrders = [];
  let totalPages = 0;
  let previewMode = false;
  let isAdmin = false;
  const actions = new Set();
  let loadedDetailOrder = null;

  const ordersContainer = document.getElementById("ordersContainer");
  const pagination = document.getElementById("pagination");
  const emptyOrders = document.getElementById("emptyOrders");
  const searchInput = document.getElementById("searchInput");
  const minPriceInput = document.getElementById("minPriceInput");
  const statusFilter = document.getElementById("statusFilter");
  const orderDetailOverlay = document.getElementById("orderDetailOverlay");
  const closeDetailModal = document.getElementById("closeDetailModal");
  const editOrderButton = document.getElementById("editOrderButton");
  const detailTitle = document.getElementById("detailTitle");
  const productsList = document.getElementById("productsList");
  const printArea = document.getElementById("printArea");
  const resilience = window.NextStockPageResilience;

  const STATUS_LABELS = {
    pending: "Pendente",
    paid: "Pago",
    preparing: "Em preparo",
    delivered: "Entregue",
    canceled: "Cancelado",
    refunded: "Estornado",
  };

  function getSelectedBranch() {
    try {
      return JSON.parse(
        sessionStorage.getItem("nextstockSelectedBranch") || "null",
      );
    } catch {
      return null;
    }
  }

  function getOperationalStorageKey(baseKey) {
    let branch = null;
    let user = null;
    try {
      branch = JSON.parse(
        sessionStorage.getItem("nextstockSelectedBranch") || "null",
      );
      user = JSON.parse(
        sessionStorage.getItem("nextstockAuthenticatedUser") || "null",
      );
    } catch {
      branch = null;
      user = null;
    }
    return [
      baseKey,
      branch?.tenantId || "no-tenant",
      branch?.id || "no-branch",
      user?.id || "anonymous",
    ].join(":");
  }

  function buildHeaders() {
    const headers = { "Content-Type": "application/json" };
    const branch = getSelectedBranch();
    if (branch?.id) headers["x-nextstock-branch-id"] = branch.id;

    try {
      const supportContext = JSON.parse(
        sessionStorage.getItem("nextstockDevSupportContext") || "null",
      );
      if (supportContext?.branchId && supportContext.branchId === branch?.id) {
        headers["x-nextstock-dev-context"] = "support";
      }
    } catch {
      // Ignore invalid local support context; backend remains the source of truth.
    }

    return headers;
  }

  async function apiFetch(path, options = {}) {
    const response = await fetch(`/api${path}`, {
      credentials: "include",
      ...options,
      headers: {
        ...buildHeaders(),
        ...(options.headers || {}),
      },
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error("Sessão expirada ou inválida. Faça login novamente.");
      }
      const error = new Error(data.message || `Erro ${response.status}`);
      error.status = response.status;
      throw error;
    }

    return data;
  }

  async function validateContext() {
    const profile = await apiFetch("/auth/profile");
    const context = await apiFetch("/system/context");
    previewMode = String(context.systemMode).toUpperCase() === "PREVIEW";
    isAdmin = (context.role || profile.user?.role) === "Admin";
    window.setNextStockBackendContext?.(context);
    if (profile.user) {
      sessionStorage.setItem(
        "nextstockAuthenticatedUser",
        JSON.stringify(profile.user),
      );
    }
    if (context.selectedBranch) {
      sessionStorage.setItem(
        "nextstockSelectedBranch",
        JSON.stringify(context.selectedBranch),
      );
    }

    if (!context.selectedBranch?.id) {
      throw new Error("Selecione uma filial valida para acessar pedidos.");
    }
  }

  function formatMoney(value) {
    return Number(value || 0).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });
  }

  function formatDateTime(value) {
    if (!value) return "-";
    return new Date(value).toLocaleString("pt-BR");
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function mapStatusFilter(value) {
    if (value === "entregue") return "delivered";
    if (value === "pendente") return "pending";
    return "";
  }

  function showMessage(message) {
    ordersContainer.innerHTML = "";
    emptyOrders.style.display = "block";
    emptyOrders.textContent = message;
    pagination.innerHTML = "";
  }

  function restoreUrlState() {
    const query = resilience?.readUrlState(["page", "orderSearch", "minTotal", "orderStatus"]) || {};
    const page = Number(query.page);
    currentPage = Number.isInteger(page) && page > 0 ? page : 1;
    searchInput.value = query.orderSearch || "";
    minPriceInput.value = query.minTotal || "";
    statusFilter.value = query.orderStatus || "";
  }

  function syncUrlState() {
    resilience?.writeUrlState({
      page: currentPage,
      orderSearch: searchInput.value.trim(),
      minTotal: minPriceInput.value,
      orderStatus: statusFilter.value,
    });
  }

  async function loadOrders() {
    const params = new URLSearchParams();
    const search = searchInput.value.trim();
    const minTotal = Number(minPriceInput.value || 0);
    const status = mapStatusFilter(statusFilter.value);

    params.set("page", String(currentPage));
    params.set("pageSize", String(itemsPerPage));
    if (search) params.set("search", search);
    if (minTotal > 0) params.set("minTotal", String(minTotal));
    if (status) params.set("status", status);

    syncUrlState();

    showMessage("Carregando pedidos...");
    const data = await apiFetch(`/orders?${params.toString()}`);
    currentOrders = data.items || [];
    totalPages = data.totalPages || 0;
    renderOrders();
  }

  function renderOrders() {
    ordersContainer.innerHTML = "";

    if (!currentOrders.length) {
      showMessage("Nenhum pedido encontrado com os filtros informados.");
      return;
    }

    emptyOrders.style.display = "none";

    currentOrders.forEach((order) => {
      const isDelivered = order.status === "delivered";
      const isCanceled = order.status === "canceled";
      const financial = order.paymentStatus || (order.status === "paid" ? "paid" : "unpaid");
      const expired = !isDelivered && order.reservationExpiresAt && new Date(order.reservationExpiresAt).getTime() <= Date.now();
      const created = new Date(order.createdAt);
      const card = document.createElement("div");
      card.className = "order-card";

      card.innerHTML = `
        <div class="order-info">
          <div class="info-box">
            <span>Nome do comprador</span>
            <strong>${escapeHtml(order.customerName)}</strong>
          </div>
          <div class="info-box">
            <span>Formato de pagamento</span>
            <strong>${escapeHtml(formatPayment(order.paymentMethod))}</strong>
          </div>
          <div class="info-box">
            <span>Data do pedido</span>
            <strong>${created.toLocaleDateString("pt-BR")}</strong>
          </div>
          <div class="info-box">
            <span>Hora que o pedido foi feito</span>
            <strong>${created.toLocaleTimeString("pt-BR")}</strong>
          </div>
          <div class="info-box">
            <span>Pagamento</span><strong>${escapeHtml(paymentLabel(financial))}</strong></div>
          <div class="info-box"><span>Comprovante</span><strong>${order.paymentReceipt ? 'Enviado — conferir recebimento' : 'Não enviado (opcional)'}</strong></div>
          <div class="info-box"><span>Andamento</span>
            <strong class="${isDelivered ? "status-entregue" : "status-pendente"}">
              ${escapeHtml(STATUS_LABELS[order.status] || order.status)}
            </strong>
          </div>
        </div>
        <div class="card-actions">
          <button class="btn success" data-action="delivered" ${previewMode || expired || !["pending", "preparing", "paid"].includes(order.status) ? "disabled" : ""}>
            ${isDelivered ? "Pedido entregue" : "Marcar como entregue"}
          </button>
          <button class="btn cancel" data-action="cancel" ${previewMode || !isAdmin || financial !== "unpaid" || !["pending", "preparing"].includes(order.status) ? "disabled" : ""}>Cancelar pedido</button>
          <button class="btn success" data-action="confirm-payment" ${previewMode || !isAdmin || expired || financial !== 'unpaid' || !['pending','preparing','delivered'].includes(order.status) ? 'disabled' : ''}>${financial === 'paid' ? 'Pagamento confirmado' : 'Confirmar recebimento'}</button>
          ${order.paymentReceipt ? '<button class="btn info" data-action="payment-receipt">Consultar comprovante</button><span class="receipt-link"></span>' : ''}
          ${isAdmin && !order.paymentReceipt ? '<button class="btn info" data-action="attach-receipt">Anexar comprovante</button>' : ''}
          <button class="btn success" data-action="print">Imprimir recibo</button>
          <button class="btn info" data-action="nfe">NF-e</button>
        </div>
      `;

      card.addEventListener("click", () => openOrderDetails(order.id));
      card
        .querySelector('[data-action="delivered"]')
        .addEventListener("click", (event) => {
          event.stopPropagation();
          markAsDelivered(order.id).catch(error => alert(error.message));
        });
      card
        .querySelector('[data-action="cancel"]')
        .addEventListener("click", (event) => {
          event.stopPropagation();
          cancelOrder(order.id).catch(error => alert(error.message));
        });
      card
        .querySelector('[data-action="print"]')
        .addEventListener("click", (event) => {
          event.stopPropagation();
          printReceipt(order.id);
        });
      card
        .querySelector('[data-action="nfe"]')
        .addEventListener("click", (event) => {
          event.stopPropagation();
          sendToNfe(order.id);
        });

      card.querySelector('[data-action="confirm-payment"]').addEventListener('click', event => {
        event.stopPropagation();
        perform(event.currentTarget, order.id, async () => {
          if (!confirm(`Confirma o recebimento de ${formatMoney(order.total)} em ${formatPayment(order.paymentMethod)}? Confira na conta ou no caixa. O comprovante sozinho não confirma o pagamento.`)) return;
          await apiFetch(`/orders/${order.id}/confirm-payment`, { method: 'POST' });
          await loadOrders();
        });
      });
      card.querySelector('[data-action="attach-receipt"]')?.addEventListener('click', event => {
        event.stopPropagation();
        const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf';
        input.addEventListener('change', () => {
          const file = input.files[0]; if (!file) return;
          if (!file.size || file.size > 5 * 1024 * 1024) { alert('Selecione um comprovante de até 5 MB.'); return; }
          perform(event.currentTarget, order.id, async () => {
            const body = new FormData(); body.append('file', file);
            const headers = buildHeaders(); delete headers['Content-Type']; delete headers['content-type'];
            const response = await fetch('/api/orders/' + encodeURIComponent(order.id) + '/payment-receipt', { method: 'POST', credentials: 'include', headers, body });
            const data = await response.json(); if (!response.ok) throw new Error(data.message || 'Não foi possível anexar o comprovante.');
            await loadOrders();
          });
        });
        input.click();
      });
      card.querySelector('[data-action="payment-receipt"]')?.addEventListener('click', event => {
        event.stopPropagation();
        perform(event.currentTarget, order.id, () => downloadProof(order.id, card.querySelector('.receipt-link')));
      });
      card.querySelector('.receipt-link')?.addEventListener('click', event => event.stopPropagation());
      ordersContainer.appendChild(card);
    });

    renderPagination();
  }

  function paymentLabel(status) {
    return { paid: 'Pago', unpaid: 'Não pago', refunded: 'Estornado', reversal_pending: 'Reversão pendente — conferir venda' }[status] || 'Não pago';
  }
  async function perform(button, id, task) {
    if (actions.has(id)) return;
    actions.add(id); button.disabled = true;
    try { await task(); } catch (error) { alert(error.message || 'Não foi possível concluir.'); }
    finally { actions.delete(id); if (button.isConnected) button.disabled = false; }
  }
  async function downloadProof(id, target) {
    const data = await apiFetch(`/orders/${id}/payment-receipt`);
    const link = document.createElement('a');
    link.textContent = 'Baixar comprovante'; link.href = data.url;
    link.target = '_blank'; link.rel = 'noopener noreferrer'; target.replaceChildren(link);
  }
  function renderPagination() {
    pagination.innerHTML = "";
    if (totalPages <= 1) return;

    const prevBtn = document.createElement("button");
    prevBtn.textContent = "Anterior";
    prevBtn.disabled = currentPage === 1;
    prevBtn.addEventListener("click", () => {
      if (currentPage > 1) {
        currentPage -= 1;
        loadOrders();
      }
    });
    pagination.appendChild(prevBtn);

    for (let page = 1; page <= totalPages; page += 1) {
      const btn = document.createElement("button");
      btn.textContent = String(page);
      btn.classList.toggle("active", page === currentPage);
      btn.addEventListener("click", () => {
        currentPage = page;
        loadOrders();
      });
      pagination.appendChild(btn);
    }
  }

  async function openOrderDetails(orderId) {
    const data = await apiFetch(`/orders/${orderId}`);
    const order = data.order;
    loadedDetailOrder = order;
    editOrderButton.disabled = previewMode || order.source === "storefront_guest" || !["pending", "preparing"].includes(order.status);
    const summary = document.getElementById('paymentDetail');
    summary.replaceChildren();
    const label = document.createElement('p');
    label.textContent = `${formatPayment(order.paymentMethod)} · ${paymentLabel(order.paymentStatus)}`;
    summary.append(label);
    if (order.deliveryAddress) {
      const address = document.createElement('p'); const a = order.deliveryAddress;
      address.textContent = `Endereço: ${a.street || ''}, ${a.number || ''} — ${a.neighborhood || ''}, ${a.city || ''}/${a.state || ''}, CEP ${a.postalCode || ''}${a.complement ? ' — ' + a.complement : ''}`;
      summary.append(address);
    }
    if (order.paymentReceipt) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn info'; button.textContent = 'Consultar comprovante';
      const target = document.createElement('span');
      button.addEventListener('click', () => perform(button, order.id, () => downloadProof(order.id, target)));
      summary.append(button, target);
    }
    detailTitle.textContent = `Produtos do pedido - ${order.customerName}`;
    productsList.innerHTML = order.items
      .map(
        (item) => `
      <div class="product-row">
        <div><strong>${escapeHtml(item.name)}</strong></div>
        <div>${item.quantity}</div>
        <div>${formatMoney(item.totalPrice)}</div>
      </div>
    `,
      )
      .join("");
    orderDetailOverlay.classList.add("active");
  }

  async function editLoadedOrder() {
    const order = loadedDetailOrder;
    if (!order) return;

    const quantities = [];
    for (const item of order.items) {
      const answer = prompt(
        `Quantidade de ${item.name} (0 remove):`,
        String(item.quantity),
      );
      if (answer === null) return;
      const quantity = Number(answer);
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 9999) {
        alert("Informe quantidades inteiras entre 0 e 9999.");
        return;
      }
      if (quantity > 0) quantities.push({ productId: item.productId, quantity });
    }
    if (!quantities.length) {
      alert("O pedido deve manter ao menos um produto.");
      return;
    }

    try {
      const result = await apiFetch(`/orders/${order.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: order.version,
          items: quantities,
        }),
      });
      // The server response is the only authority for the next edit revision.
      loadedDetailOrder = result.order;
      await openOrderDetails(order.id);
      await loadOrders();
    } catch (error) {
      if (error.status === 409) {
        loadedDetailOrder = null;
        alert(
          "Este pedido foi alterado em outra sessão. Recarregue o pedido antes de editar novamente.",
        );
        closeOrderDetails();
        await loadOrders();
        return;
      }
      throw error;
    }
  }

  async function markAsDelivered(orderId) {
    await apiFetch(`/orders/${orderId}/deliver`, { method: "PATCH" });
    await loadOrders();
  }

  async function cancelOrder(orderId) {
    const confirmCancel = confirm("Deseja cancelar este pedido?");
    if (!confirmCancel) return;
    const cancellationReason =
      prompt("Motivo do cancelamento (opcional):") || "";
    await apiFetch(`/orders/${orderId}/cancel`, {
      method: "PATCH",
      body: JSON.stringify({ cancellationReason }),
    });
    await loadOrders();
  }

  async function printReceipt(orderId) {
    const data = await apiFetch(`/orders/${orderId}/receipt`);
    if (data.html) {
      const frame = document.createElement("iframe");
      frame.hidden = true;
      document.body.appendChild(frame);
      frame.contentDocument.open();
      frame.contentDocument.write(data.html);
      frame.contentDocument.close();
      window.setTimeout(() => {
        frame.contentWindow.focus();
        frame.contentWindow.print();
        window.setTimeout(() => frame.remove(), 1000);
      }, 50);
      return;
    }
    const order = data.receipt.order;
    const rows = order.items
      .map(
        (item) => `
      <tr>
        <td>${escapeHtml(item.name)}</td>
        <td>${item.quantity}</td>
        <td>${formatMoney(item.totalPrice)}</td>
      </tr>
    `,
      )
      .join("");

    printArea.innerHTML = `
      <div>
        <h2>NextStock - Recibo do Pedido</h2>
        <p><strong>Comprador:</strong> ${escapeHtml(order.customerName)}</p>
        <p><strong>Pagamento:</strong> ${escapeHtml(formatPayment(order.paymentMethod))}</p>
        <p><strong>Data:</strong> ${formatDateTime(order.createdAt)}</p>
        <p><strong>Status:</strong> ${escapeHtml(STATUS_LABELS[order.status] || order.status)}</p>
        <hr>
        <table style="width:100%; border-collapse:collapse;" border="1" cellpadding="8">
          <thead>
            <tr>
              <th>Produto</th>
              <th>Quantidade</th>
              <th>Preço total</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        <hr>
        <p><strong>Total:</strong> ${formatMoney(order.total)}</p>
      </div>
    `;
    printArea.style.display = "block";
    window.print();
    printArea.style.display = "none";
  }

  function sendToNfe(orderId) {
    sessionStorage.setItem(
      getOperationalStorageKey("nextstockPedidoParaNfe"),
      JSON.stringify({ orderId }),
    );
    window.location.href = `ntfe.html?orderId=${encodeURIComponent(orderId)}`;
  }

  function closeOrderDetails() {
    loadedDetailOrder = null;
    orderDetailOverlay.classList.remove("active");
  }

  function formatPayment(value) {
    return (
      {
        pix: "PIX",
        credit_card: "Cartão de crédito",
        debit_card: "Cartão de débito",
        cash: "Dinheiro",
        other: "Outro",
      }[value] ||
      value ||
      "Outro"
    );
  }

  function resetAndLoad() {
    currentPage = 1;
    loadOrders().catch(retryOrders);
  }

  function retryOrders(error) {
    const message = error?.message || "Não foi possível carregar pedidos.";
    if (resilience?.renderRetry) {
      resilience.renderRetry(emptyOrders, message, () => loadOrders().catch(retryOrders));
      pagination.innerHTML = "";
      return;
    }
    showMessage(message);
  }

  searchInput.addEventListener("input", resetAndLoad);
  minPriceInput.addEventListener("input", resetAndLoad);
  statusFilter.addEventListener("change", resetAndLoad);
  closeDetailModal.addEventListener("click", closeOrderDetails);
  editOrderButton.addEventListener("click", () => {
    editLoadedOrder().catch((error) =>
      alert(error.message || "Não foi possível editar o pedido."),
    );
  });
  orderDetailOverlay.addEventListener("click", (event) => {
    if (event.target === orderDetailOverlay) closeOrderDetails();
  });

  validateContext()
    .then(() => {
      restoreUrlState();
      return loadOrders();
    })
    .catch(retryOrders);

  window.addEventListener("popstate", () => {
    restoreUrlState();
    void loadOrders().catch(retryOrders);
  });
})();
