(() => {
  'use strict';
  const { uniqueOrderEntries, createRefreshQueue } = window.NextStockStorefrontUI;
  const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).at(-1) || '');
  const scope = `nextstock:storefront:${slug}`;
  const cartKey = scope + ':cart:v1';
  const tokenKey = scope + ':tokens:v1';
  const attemptKey = scope + ':checkout:v1';
  const $ = id => document.getElementById(id);
  const money = cents => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
  let cart = read(cartKey, {});
  let tokens = uniqueOrderEntries(read(tokenKey, []));
  let attempt = read(attemptKey, null);
  let store = null;
  let currentPage = 1;
  let filters = { q: '', brand: '', maxPriceCents: null };
  let totalPages = 0;
  let catalogRequest = 0;
  let customerReady = false;
  let orderIntentShown = false;
  let knownActiveOrders = 0;
  let quantityProduct = null;
  let detailProduct = null;
  let detailImage = 0;
  let currentPayment = null;
  let busy = false;
  let uploadBusy = false;
  let paymentRequest = 0;
  let selectedReceipt = null;
  let receiptOwner = null;
  let receiptPreviewRequest = 0;

  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') || fallback; }
    catch { return fallback; }
  }
  function persist(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { throw new Error('Não foi possível salvar o acompanhamento neste dispositivo. Libere espaço e tente novamente.'); }
  }
  function text(tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    return node;
  }
  function setMessage(value, error = false, id = 'message') {
    $(id).textContent = value;
    $(id).className = error ? 'error' : '';
  }
  async function api(path, options = {}) {
    const multipart = options.body instanceof FormData;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    let response;
    let data;
    try { response = await fetch(`/api/public/storefronts/${encodeURIComponent(slug)}${path}`, {
      credentials: 'omit', cache: 'no-store', ...options, signal: controller.signal,
      headers: { ...(!multipart ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
    });
      data = await response.json().catch(error => { if (controller.signal.aborted) throw error; return {}; });
    } catch (error) {
      throw new Error(error.name === 'AbortError' ? 'A conexão demorou demais. Tente novamente.' : 'Não foi possível conectar à loja. Tente novamente.');
    } finally { clearTimeout(timeout); }
    if (!response.ok) {
      const detail = Array.isArray(data.message) ? data.message.join(' ') : data.message || 'Não foi possível concluir.';
      const reference = String(data.requestId || response.headers.get('x-request-id') || '');
      const error = new Error(detail + (/^[a-zA-Z0-9_-]{1,80}$/.test(reference) ? ' Código de atendimento: ' + reference : ''));
      error.status = response.status;
      throw error;
    }
    return data;
  }
  function orderApi(entry, suffix, options = {}) {
    return api(`/orders/${encodeURIComponent(entry.reference)}${suffix}`, {
      ...options, headers: { 'x-storefront-order-token': entry.token, ...(options.headers || {}) },
    });
  }
  function saveCart() {
    persist(cartKey, cart);
    renderCart();
  }
  async function load(reset = true) {
    if (reset) currentPage = 1;
    const requestId = ++catalogRequest;
    setMessage('Carregando produtos…');
    try {
      const query = new URLSearchParams({ page: String(currentPage) });
      if (filters.q) query.set('q', filters.q);
      if (filters.brand) query.set('brand', filters.brand);
      if (filters.maxPriceCents !== null) query.set('maxPriceCents', String(filters.maxPriceCents));
      const data = await api('/products?' + query);
      if (requestId !== catalogRequest) return;
      if (data.totalPages && currentPage > data.totalPages) { currentPage = data.totalPages; return load(false); }
      store = data.store;
      renderBrandOptions(data.brands || []);
      $('retryStore').hidden = true;
      $('storeName').textContent = store.name;
      $('storeName').style.color = /^#[0-9a-f]{6}$/i.test(store.titleColor || '') ? store.titleColor : '#000000';
      $('storeDescription').textContent = store.description || '';
      document.title = store.name + ' — Produtos';
      $('products').replaceChildren();
      data.products.forEach(renderProduct);
      totalPages = data.totalPages || 0;
      $('catalogPagination').hidden = totalPages <= 1;
      $('pageInfo').textContent = `Página ${currentPage} de ${Math.max(1, totalPages)}`;
      $('previousPage').disabled = currentPage <= 1;
      $('nextPage').disabled = currentPage >= totalPages;
      const allowed = store.fulfillmentOptions;
      for (const option of $('fulfillment').options) option.disabled = !allowed.includes(option.value);
      if (!allowed.includes($('fulfillment').value)) $('fulfillment').value = allowed[0] || '';
      $('paymentMethod').querySelector('[value="pix"]').disabled = !store.paymentMethods?.includes('pix');
      if (!store.paymentMethods?.includes($('paymentMethod').value)) $('paymentMethod').value = 'cash';
      updateAddress();
      renderCart();
      setMessage(data.products.length ? '' : (filters.q || filters.brand || filters.maxPriceCents !== null ? 'Nenhum produto encontrado com esses filtros. Ajuste ou limpe os filtros.' : 'Nenhum produto publicado.'));
      if (!orderIntentShown && store.orderingEnabled && !document.querySelector('dialog[open]')) {
        orderIntentShown = true;
        $('orderIntentDialog').showModal();
      }
    } catch (error) { if (requestId !== catalogRequest) return; $('storeName').textContent = store?.name || 'Loja indisponível'; setMessage(error.message, true); $('retryStore').hidden = false; }
  }
  function renderBrandOptions(brands) {
    const select = $('brandFilter');
    select.replaceChildren(new Option(brands.length ? 'Todas as marcas' : 'Nenhuma marca cadastrada', ''));
    for (const brand of brands) select.add(new Option(brand.label, brand.value));
    if (filters.brand && !brands.some(brand => brand.value === filters.brand)) select.add(new Option(filters.brand + ' (não disponível)', filters.brand));
    select.value = filters.brand;
    select.disabled = !brands.length && !filters.brand;
  }
  function applyFilters(event) {
    event.preventDefault();
    const input = $('maxPriceFilter');
    const value = input.value.trim();
    input.setCustomValidity('');
    let cents = null;
    if (value) {
      if (!/^\d+(?:[.,]\d{1,2})?$/.test(value)) {
        input.setCustomValidity('Informe um preço válido, por exemplo 50,00.');
      } else {
        const [whole, fraction = ''] = value.replace(',', '.').split('.');
        cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
        if (!Number.isSafeInteger(cents) || cents > 2147483647) input.setCustomValidity('O preço informado ultrapassa o limite permitido.');
      }
      if (!input.reportValidity()) return;
    }
    filters = { q: $('search').value.trim(), brand: $('brandFilter').value, maxPriceCents: cents };
    load(true);
  }
  function renderProduct(product) {
    const card = text('article', '', 'product');
    if (product.images?.[0]) {
      const image = document.createElement('img');
      image.src = product.images[0];
      image.alt = product.name;
      image.loading = 'lazy';
      card.append(image);
    }
    card.append(text('h2', product.name), text('p', money(product.priceCents), 'price'));
    card.append(text('p', 'Estoque: ' + (product.stock ?? product.maximumOrderQuantity ?? 0) + ' ' + (product.unit || 'UN')));
    if (product.description) card.append(text('p', product.description));
    const details = text('button', 'Ver detalhes'); details.type = 'button'; details.addEventListener('click', () => openProductDetails(product)); card.append(details);
    const image = card.querySelector('img');
    if (image) { image.tabIndex = 0; image.setAttribute('role', 'button'); image.setAttribute('aria-label', 'Ver detalhes de ' + product.name); image.addEventListener('click', () => openProductDetails(product)); image.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openProductDetails(product); } }); }
    const add = text('button', product.available ? 'Adicionar ao carrinho' : 'Indisponível');
    add.type = 'button';
    add.disabled = !product.available;
    add.addEventListener('click', () => {
      if (!customerReady) { openCustomerDetails(); setMessage('Confirme os dados do cliente antes de adicionar produtos.', false, 'checkoutMessage'); return; }
      if (attempt) { setMessage('Retome a confirmação do pedido antes de alterar o carrinho.', true); return; }
      const max = (product.maximumOrderQuantity ?? 9999) - (cart[product.slug]?.quantity || 0);
      if (max < product.minimumOrderQuantity) { setMessage('O limite deste produto já está no carrinho.', true); return; }
      quantityProduct = product;
      $('quantityProduct').textContent = product.name;
      $('quantity').step = String(product.quantityStep || 1);
      $('quantity').min = String(product.minimumOrderQuantity);
      $('quantity').max = String(max);
      $('quantity').value = String(product.minimumOrderQuantity);
      $('quantityLimit').textContent = `De ${product.minimumOrderQuantity} até ${max} ${product.unit || 'unidades'}.`;
      $('quantityDialog').showModal();
    });
    card.append(add);
    card.addEventListener('click', event => { if (!event.target.closest('button') && event.target.tagName !== 'IMG') openProductDetails(product); });
    $('products').append(card);
  }
  function openProductDetails(product) {
    detailProduct = product;
    detailImage = 0;
    $('productDetailTitle').textContent = product.name;
    $('productDetailInfo').replaceChildren();
    for (const [label, value] of [['Preço', money(product.priceCents)], ['Estoque', (product.stock ?? product.maximumOrderQuantity ?? 0) + ' ' + (product.unit || 'UN')], ['Descrição', product.description], ['Código', product.code], ['Marca', product.brand], ['Categoria', product.category], ['Tamanho', product.size], ['Peso', product.weight], ['Altura', product.height]]) {
      if (value !== undefined && value !== null && value !== '') $('productDetailInfo').append(text('p', label + ': ' + value));
    }
    renderProductImage();
    $('productDialog').showModal();
  }
  function renderProductImage() {
    const images = (detailProduct?.images || []).slice(0, 3);
    $('productDetailImage').hidden = !images.length;
    if (images.length) { $('productDetailImage').src = images[detailImage]; $('productDetailImage').alt = detailProduct.name + ' — imagem ' + (detailImage + 1); }
    else $('productDetailImage').removeAttribute('src');
    $('productImagePosition').textContent = images.length ? (detailImage + 1) + ' de ' + images.length : 'Sem imagem';
    $('productImagePrevious').disabled = images.length < 2;
    $('productImageNext').disabled = images.length < 2;
  }
  $('productImagePrevious').addEventListener('click', () => { detailImage = (detailImage - 1 + Math.min(3, detailProduct.images.length)) % Math.min(3, detailProduct.images.length); renderProductImage(); });
  $('productImageNext').addEventListener('click', () => { detailImage = (detailImage + 1) % Math.min(3, detailProduct.images.length); renderProductImage(); });
  function openCustomerDetails() {
    orderIntentShown = true;
    $('cartDialog').classList.add('customer-entry');
    $('cartTitle').textContent = 'Dados do cliente';
    renderCart();
    if (!$('cartDialog').open) $('cartDialog').showModal();
    $('checkoutForm').elements.customerEmail.focus();
  }
  function openCart() {
    orderIntentShown = true;
    $('cartDialog').classList.remove('customer-entry');
    $('cartTitle').textContent = 'Seu carrinho';
    renderCart();
    if (!$('cartDialog').open) $('cartDialog').showModal();
  }
  function renderCart() {
    $('cartItems').replaceChildren();
    let count = 0;
    let total = 0;
    for (const item of Object.values(cart)) {
      count += item.quantity;
      total += Math.round(item.priceCents * item.quantity);
      const row = text('div', '', 'cart-row');
      row.append(text('strong', item.name), text('span', `${item.quantity} × ${money(item.priceCents)}`));
      const actions = text('div', '', 'cart-actions');
      for (const [label, delta] of [['−', -1], ['+', 1]]) {
        const button = text('button', label);
        button.type = 'button';
        button.setAttribute('aria-label', (delta < 0 ? 'Diminuir ' : 'Aumentar ') + item.name);
        button.disabled = busy || !!attempt || (delta > 0 && item.quantity >= item.max);
        button.addEventListener('click', () => {
          item.quantity = Math.round((item.quantity + delta * (item.step || 1)) * 1000) / 1000;
          if (item.quantity < item.min) delete cart[item.slug];
          saveCart();
        });
        actions.append(button);
      }
      row.append(actions);
      $('cartItems').append(row);
    }
    $('cartCount').textContent = String(count);
    $('activeOrderCount').textContent = `Pedidos ativos acompanhados neste dispositivo: ${knownActiveOrders}/3. O limite por telefone é confirmado pela loja.`;
    $('cartTotal').textContent = 'Total estimado: ' + money(total);
    $('checkoutButton').disabled = busy || !!attempt || !customerReady || knownActiveOrders >= 3 || !count || !store?.orderingEnabled;
    $('resumeCheckout').hidden = !attempt;
    $('resumeCheckout').disabled = busy;
    for (const control of $('checkoutForm').elements) {
      if (!['checkoutButton', 'resumeCheckout'].includes(control.id)) control.disabled = busy || !!attempt;
    }
  }
  function updateAddress() {
    $('address').hidden = false;
    for (const input of $('address').querySelectorAll('input')) input.required = !$('address').hidden && input.name !== 'complement';
  }
  function checkoutPayload() {
    const form = new FormData($('checkoutForm'));
    const payload = {
      customerName: String(form.get('customerName') || ''),
      customerPhone: String(form.get('customerPhone') || ''),
      fulfillmentType: String(form.get('fulfillmentType')),
      paymentMethod: String(form.get('paymentMethod')),
      items: Object.values(cart).map(item => ({ productSlug: item.slug, quantity: item.quantity })),
    };
    const email = String(form.get('customerEmail') || '').trim();
    const notes = String(form.get('notes') || '').trim();
    if (email) payload.customerEmail = email;
    if (notes) payload.notes = notes;
    {
      payload.deliveryAddress = {};
      for (const field of ['postalCode', 'street', 'number', 'complement', 'neighborhood', 'city', 'state']) {
        const value = String(form.get(field) || '').trim();
        if (value || field !== 'complement') payload.deliveryAddress[field] = field === 'state' ? value.toUpperCase() : value;
      }
    }
    return payload;
  }
  async function confirmCustomerDetails() {
    if (busy || !$('checkoutForm').reportValidity()) return;
    await loadOrders();
    customerReady = true;
    $('cartDialog').close();
    renderCart();
    setMessage('Dados confirmados. Escolha seus produtos.');
  }
  async function checkout(event) {
    event?.preventDefault();
    // Enter in the identification form confirms data; it never places an order.
    if ($('cartDialog').classList.contains('customer-entry')) return confirmCustomerDetails();
    if (busy || (!attempt && !Object.keys(cart).length)) return;
    try {
      if (!attempt) {
        attempt = { id: crypto.randomUUID(), payload: checkoutPayload(), createdAt: Date.now() };
        persist(attemptKey, attempt);
      }
      busy = true;
      renderCart();
      setMessage('Confirmando pedido…', false, 'checkoutMessage');
      const data = await api('/orders', {
        method: 'POST', headers: { 'Idempotency-Key': attempt.id }, body: JSON.stringify(attempt.payload),
      });
      const entry = { token: data.order.trackingToken, reference: data.order.reference, phone: String(attempt.payload.customerPhone).replace(/\D/g, ''), createdAt: Date.now() };
      tokens = [entry, ...tokens.filter(item => item.reference !== entry.reference)].slice(0, 30);
      persist(tokenKey, tokens);
      persist(cartKey, {});
      persist(attemptKey, null);
      cart = {};
      attempt = null;
      $('cartDialog').close();
      setMessage('Pedido registrado. Confira o pagamento e acompanhe a situação abaixo.');
      await showPayment(entry).catch(error => setMessage(error.message + ' Você pode reabrir o pedido em Meus pedidos.', true, 'paymentStatus'));
      await loadOrders();
    } catch (error) {
      // HTTP validation errors confirm that no new order was accepted. Network failures retain the same attempt.
      if (error.status >= 400 && error.status < 500 && error.status !== 429) {
        attempt = null;
        persist(attemptKey, null);
        load(true);
      }
      setMessage(error.message + (attempt ? ' Use Retomar confirmação para repetir com segurança.' : ''), true, 'checkoutMessage');
    } finally { busy = false; renderCart(); }
  }
  function statusLabel(data) {
    if (data.paymentStatus === 'paid' || (!data.paymentStatus && data.status === 'paid')) return data.status === 'delivered' ? 'Pago · Entregue' : 'Pago';
    if (data.paymentStatus === 'refunded') return 'Estornado';
    if (data.paymentStatus === 'reversal_pending') return 'Pagamento em revisão — consulte a loja';
    if (data.status === 'canceled') return 'Cancelado';
    if (data.status === 'delivered') return 'Entregue · Não pago';
    if (data.expiresAt && new Date(data.expiresAt).getTime() <= Date.now()) return 'Expirado';
    return 'Não pago — aguardando confirmação da loja';
  }
  const refreshOrders = createRefreshQueue(async isCurrent => {
        const entries = uniqueOrderEntries(tokens);
        const results = await Promise.allSettled(entries.map(entry => orderApi(entry, '/payment')));
        // A newer refresh may include a newly created order. Only draw the
        // final snapshot; all callers share this one in-flight operation.
        if (!isCurrent()) return;
        tokens = uniqueOrderEntries(tokens);
        try { persist(tokenKey, tokens); } catch { /* Display still works when local storage is unavailable. */ }
        const phone = $('checkoutForm').elements.customerPhone.value.replace(/\D/g, '');
        knownActiveOrders = results.filter((r, i) => entries[i].phone === phone && r.status === 'fulfilled' && ['pending', 'preparing', 'paid'].includes(r.value.status) && !(r.value.status !== 'paid' && r.value.expiresAt && new Date(r.value.expiresAt).getTime() <= Date.now())).length;
        renderCart();
        const fragment = document.createDocumentFragment();
        if (!entries.length) fragment.append(text('p', 'Nenhum pedido salvo neste dispositivo.'));
        results.forEach((result, index) => {
          const entry = entries[index];
          const card = text('article', '', 'order');
          card.append(text('strong', entry.reference));
          if (result.status === 'fulfilled') {
            card.append(text('p', `${statusLabel(result.value)} · ${money(result.value.totalCents)}`));
            const view = text('button', result.value.method === 'pix' ? 'Ver pedido e Pix' : 'Ver pedido');
            view.type = 'button';
            view.addEventListener('click', () => showPayment(entry).catch(error => setMessage(error.message, true)));
            card.append(view);
          } else card.append(text('p', 'Pedido temporariamente indisponível. Tente atualizar.'));
          fragment.append(card);
        });
        $('orders').replaceChildren(fragment);
  }, loading => {
    $('loadOrders').disabled = loading;
    $('ordersButton').disabled = loading;
    $('loadOrders').textContent = loading ? 'Atualizando…' : 'Atualizar pedidos';
    if (loading) $('orders').setAttribute('aria-busy', 'true');
    else $('orders').removeAttribute('aria-busy');
  });
  function loadOrders() {
    $('ordersPanel').hidden = false;
    return refreshOrders();
  }
  function clearSelectedReceipt() {
    receiptPreviewRequest++;
    selectedReceipt = null;
    receiptOwner = null;
    $('receiptImage').value = '';
    $('receiptPdf').value = '';
    $('receiptPreview').removeAttribute('src');
    $('receiptPreview').hidden = true;
    $('receiptSelection').hidden = true;
    $('receiptFileName').textContent = '';
    renderReceiptControls();
  }
  function renderReceiptControls() {
    for (const id of ['pickReceiptImage', 'pickReceiptPdf', 'clearReceipt']) $(id).disabled = uploadBusy;
    $('uploadReceipt').disabled = uploadBusy || !selectedReceipt || receiptOwner !== currentPayment?.reference;
  }
  function selectReceipt(file) {
    if (!file || !currentPayment || uploadBusy) return;
    const inferred = /\.pdf$/i.test(file.name) ? 'application/pdf' : /\.png$/i.test(file.name) ? 'image/png' : /\.jpe?g$/i.test(file.name) ? 'image/jpeg' : '';
    const type = file.type || inferred;
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(type)) { setMessage('Escolha uma imagem JPG/PNG ou um arquivo PDF.', true, 'receiptStatus'); return; }
    if (!file.size || file.size > 5 * 1024 * 1024) { setMessage('O comprovante deve ter conteúdo e até 5 MB.', true, 'receiptStatus'); return; }
    clearSelectedReceipt();
    selectedReceipt = file.type ? file : new File([file], file.name, { type });
    receiptOwner = currentPayment.reference;
    $('receiptFileName').textContent = file.name + ' · ' + Math.max(1, Math.ceil(file.size / 1024)) + ' KB';
    $('receiptSelection').hidden = false;
    if (type.startsWith('image/')) {
      const previewRequest = ++receiptPreviewRequest;
      const reader = new FileReader();
      const preview = $('receiptPreview');
      const failed = () => {
        if (previewRequest !== receiptPreviewRequest) return;
        preview.hidden = true;
        preview.removeAttribute('src');
        setMessage('Não foi possível mostrar a prévia desta imagem. Você pode selecionar outra ou enviar o arquivo selecionado.', true, 'receiptStatus');
      };
      reader.onload = () => {
        if (previewRequest !== receiptPreviewRequest) return;
        preview.onload = () => {
          if (previewRequest === receiptPreviewRequest) preview.hidden = false;
        };
        preview.onerror = failed;
        preview.src = String(reader.result);
      };
      reader.onerror = failed;
      reader.readAsDataURL(selectedReceipt);
    }
    setMessage('Arquivo selecionado. Confira e toque em Enviar comprovante.', false, 'receiptStatus');
    renderReceiptControls();
  }
  async function showPayment(entry) {
    if (receiptOwner && receiptOwner !== entry.reference) clearSelectedReceipt();
    currentPayment = entry;
    renderReceiptControls();
    if (!$('paymentDialog').open) $('paymentDialog').showModal();
    const requestId = ++paymentRequest;
    $('paymentTitle').textContent = 'Pedido ' + entry.reference;
    setMessage('Carregando pagamento…', false, 'paymentStatus');
    $('pixPanel').hidden = true;
    $('cashInstructions').hidden = true;
    $('cancelOrder').hidden = true;
    $('paymentSummary').textContent = '';
    $('paymentExpiry').textContent = '';
    $('receiptStatus').textContent = '';
    $('receiptForm').hidden = true;
    $('receiptActions').replaceChildren();
    const data = await orderApi(entry, '/payment');
    if (requestId !== paymentRequest) return;
    $('paymentSummary').textContent = money(data.totalCents) + ' · ' + (data.method === 'pix' ? 'Pix' : 'Dinheiro');
    setMessage(statusLabel(data), false, 'paymentStatus');
    $('paymentExpiry').textContent = data.canPay && data.expiresAt ? 'Pedido disponível até ' + new Date(data.expiresAt).toLocaleString('pt-BR') + '.' : '';
    $('pixPanel').hidden = !data.pix;
    if (data.pix) {
      $('pixReceiver').textContent = 'Recebedor: ' + data.pix.receiverName;
      $('pixQrCode').src = data.pix.qrCode;
      $('pixCopyPaste').value = data.pix.copyPaste;
    }
    $('cashInstructions').hidden = data.method !== 'cash' || !data.canPay;
    $('receiptForm').hidden = data.method !== 'pix' || !!data.receipt || (!data.canPay && data.paymentStatus !== 'paid' && data.status !== 'paid');
    $('cancelOrder').hidden = !data.canCancel;
    if (data.receipt) clearSelectedReceipt();
    $('receiptStatus').textContent = data.receipt ? 'Comprovante enviado. O recebimento será conferido pela loja.' : '';
    if (data.receipt?.scanStatus === 'PENDING') {
      $('receiptStatus').textContent += ' A verificação automática do arquivo ainda não foi concluída.';
    }
    if (data.receipt && !['INFECTED', 'REJECTED'].includes(data.receipt.scanStatus)) {
      const view = text('button', 'Consultar comprovante');
      view.type = 'button';
      view.addEventListener('click', async () => {
        try {
          const result = await orderApi(entry, '/receipt');
          const link = text('a', 'Baixar comprovante', 'receipt-link');
          link.href = result.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          $('receiptActions').replaceChildren(link);
        } catch (error) { setMessage(error.message, true, 'receiptStatus'); }
      });
      $('receiptActions').append(view);
    }
  }
  async function uploadReceipt(event) {
    event.preventDefault();
    if (uploadBusy || !currentPayment) return;
    const file = receiptOwner === currentPayment.reference ? selectedReceipt : null;
    if (!file) { setMessage('Selecione o comprovante que deseja enviar.', true, 'receiptStatus'); return; }
    if (file.size > 5 * 1024 * 1024) { setMessage('O comprovante deve ter até 5 MB.', true, 'receiptStatus'); return; }
    const body = new FormData();
    body.append('file', file);
    uploadBusy = true;
    renderReceiptControls();
    const entry = currentPayment;
    try {
      await orderApi(entry, '/receipt', { method: 'POST', body });
      if (receiptOwner === entry.reference) clearSelectedReceipt();
      if (currentPayment === entry) await showPayment(entry);
    } catch (error) { if (currentPayment === entry) setMessage(error.message, true, 'receiptStatus'); }
    finally { uploadBusy = false; renderReceiptControls(); }
  }

  $('quantityForm').addEventListener('submit', event => {
    event.preventDefault();
    const quantity = $('quantity').valueAsNumber;
    if (!quantityProduct || !Number.isFinite(quantity) || quantity < Number($('quantity').min) || quantity > Number($('quantity').max)) return;
    const product = quantityProduct;
    const current = cart[product.slug]?.quantity || 0;
    cart[product.slug] = { slug: product.slug, name: product.name, priceCents: product.priceCents, quantity: Math.round((current + quantity) * 1000) / 1000, min: product.minimumOrderQuantity, step: product.quantityStep || 1, max: product.maximumOrderQuantity ?? 9999 };
    saveCart();
    $('quantityDialog').close();
  });
  $('copyPix').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('pixCopyPaste').value); setMessage('Código Pix copiado.', false, 'paymentStatus'); }
    catch { $('pixCopyPaste').focus(); $('pixCopyPaste').select(); setMessage('Selecione e copie o código no campo Pix Copia e Cola.', false, 'paymentStatus'); }
  });
  $('cancelOrder').addEventListener('click', async () => {
    if (!currentPayment || !confirm('Cancelar este pedido? Se você já transferiu um Pix, entre em contato com a loja para tratar a devolução.')) return;
    const entry = currentPayment;
    try { await orderApi(entry, '', { method: 'DELETE' }); await showPayment(entry); await loadOrders(); }
    catch (error) { setMessage(error.message, true, 'paymentStatus'); }
  });
  $('refreshPayment').addEventListener('click', () => {
    if (currentPayment) showPayment(currentPayment).catch(error => setMessage(error.message, true, 'paymentStatus'));
  });
  $('receiptForm').addEventListener('submit', uploadReceipt);
  $('pickReceiptImage').addEventListener('click', () => { $('receiptImage').value = ''; $('receiptImage').click(); });
  $('pickReceiptPdf').addEventListener('click', () => { $('receiptPdf').value = ''; $('receiptPdf').click(); });
  $('receiptImage').addEventListener('change', () => selectReceipt($('receiptImage').files[0]));
  $('receiptPdf').addEventListener('change', () => selectReceipt($('receiptPdf').files[0]));
  $('clearReceipt').addEventListener('click', clearSelectedReceipt);
  $('startOrder').addEventListener('click', () => { $('orderIntentDialog').close(); openCustomerDetails(); });
  $('browseProducts').addEventListener('click', () => $('orderIntentDialog').close());
  $('identifyCustomer').addEventListener('click', openCustomerDetails);
  $('closeCustomer').addEventListener('click', () => $('cartDialog').close());
  $('confirmCustomer').addEventListener('click', confirmCustomerDetails);
  for (const input of $('customerDetails').querySelectorAll('input')) input.addEventListener('input', () => { customerReady = false; knownActiveOrders = 0; renderCart(); });
  $('checkoutForm').addEventListener('submit', checkout);
  $('resumeCheckout').addEventListener('click', () => checkout());
  $('cartButton').addEventListener('click', openCart);
  $('ordersButton').addEventListener('click', () => { loadOrders().catch(error => setMessage(error.message, true)); $('ordersPanel').scrollIntoView({ behavior: 'smooth' }); });
  $('loadOrders').addEventListener('click', () => loadOrders().catch(error => setMessage(error.message, true)));
  $('retryStore').addEventListener('click', () => load(true));
  $('catalogFilters').addEventListener('submit', applyFilters);
  $('maxPriceFilter').addEventListener('input', () => $('maxPriceFilter').setCustomValidity(''));
  $('clearFilters').addEventListener('click', () => { $('catalogFilters').reset(); $('maxPriceFilter').setCustomValidity(''); filters = { q: '', brand: '', maxPriceCents: null }; load(true); });
  $('previousPage').addEventListener('click', () => { if (currentPage > 1) { currentPage--; load(false); } });
  $('nextPage').addEventListener('click', () => { if (currentPage < totalPages) { currentPage++; load(false); } });
  $('fulfillment').addEventListener('change', updateAddress);
  $('paymentDialog').addEventListener('close', () => { currentPayment = null; paymentRequest++; clearSelectedReceipt(); });
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  }
  window.addEventListener('beforeunload', event => {
    if (!busy && !uploadBusy) return;
    event.preventDefault();
    event.returnValue = '';
  });
  renderCart();
  load();
  if (tokens.length) loadOrders().catch(error => setMessage(error.message, true));
})();
