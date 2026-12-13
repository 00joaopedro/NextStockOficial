    const precoCusto = document.getElementById("precoCusto");
    const percentualLucro = document.getElementById("percentualLucro");
    const precoVenda = document.getElementById("precoVenda");
    const produtoForm = document.getElementById("produtoForm");
    const imgInput = document.getElementById("img");
    const imageList = document.getElementById("imageList");

    const btnConsultar = document.getElementById("btnConsultar");
    const btnCadastrar = document.getElementById("btnCadastrar");
    const btnNovo = document.getElementById("btnNovo");
    const btnAtualizar = document.getElementById("btnAtualizar");
    const btnDeletar = document.getElementById("btnDeletar");
    const operacaoAlerta = document.getElementById("operacaoAlerta");

    const consultaModal = document.getElementById("consultaModal");
    const pesquisaProdutoInput = document.getElementById("pesquisaProdutoInput");
    const resultList = document.getElementById("resultList");
    const btnOkConsulta = document.getElementById("btnOkConsulta");
    const btnFecharModal = document.getElementById("btnFecharModal");

    const diagnosticEntries = [];
    let diagnosticOperation = null;
    const diagnosticButton = document.createElement('button');
    diagnosticButton.type = 'button';
    diagnosticButton.className = 'btn';
    diagnosticButton.textContent = 'Baixar diagnóstico do cadastro';
    diagnosticButton.hidden = true;
    document.getElementById('operacaoAlerta')?.after(diagnosticButton);
    diagnosticButton.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ version: 1, entries: diagnosticEntries }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = 'diagnostico-cadastro.json'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    window.addEventListener('nextstock:session-refresh-timing', event => {
      const detail = event.detail;
      if (diagnosticOperation && detail && Number.isFinite(detail.durationMs)) diagnosticOperation.requests.push({
        stage: 'session-refresh', durationMs: detail.durationMs,
        status: Number.isInteger(detail.status) ? detail.status : 0, reused: detail.reused === true
      });
    });
    let imagensSelecionadas = [];
    let produtoSelecionadoConsulta = null;
    let produtoEmEdicaoId = null;
    let produtoSalvoSnapshot = null;
    let produtosConsulta = [];
    let modoSistema = "pendente";
    let usuarioSuperAdmin = sessionStorage.getItem("nextstockIsSuperAdmin") === "true";
    let sessaoAutenticada = false;
    let sessaoValidadaEm = 0;
    let sessaoValidacaoEmAndamento = null;
    let operacaoEmAndamento = false;
    let consultaAbortController = null;
    let consultaDebounceTimer = null;
    let consultaRequisicao = 0;
    let consultaDetalheRequisicao = 0;
    let produtosConsultaCarregadosEm = 0;
    let selectedBranch = lerSelectedBranch();
    let systemTypeAtual = sessionStorage.getItem("nextstockSelectedSystemType") ||
      sessionStorage.getItem("nextstockSystemType") ||
      selectedBranch?.systemType ||
      "padrao";
    const mensagemModoVisualizacao = "Modo visualiza\u00e7\u00e3o: altera\u00e7\u00e3o bloqueada.";
    const mensagemSessaoInvalida = "Sess\u00e3o expirada ou inv\u00e1lida. Fa\u00e7a login novamente.";
    const botoesDeOperacao = [btnCadastrar, btnAtualizar, btnDeletar];

    function mostrarAlertaOperacao(tipo, mensagem) {
      if (!operacaoAlerta) return;
      operacaoAlerta.className = `operation-alert ${tipo}`;
      operacaoAlerta.textContent = mensagem;
      operacaoAlerta.hidden = false;
    }

    function definirOperacaoEmAndamento(emAndamento, textoBotao = "") {
      operacaoEmAndamento = emAndamento;
      botoesDeOperacao.forEach((botao) => {
        if (!botao) return;
        botao.disabled = emAndamento;
        if (botao === btnCadastrar && emAndamento) {
          botao.dataset.textoOriginal = botao.textContent;
          botao.textContent = textoBotao || "Aguarde...";
        } else if (botao === btnCadastrar && !emAndamento && botao.dataset.textoOriginal) {
          botao.textContent = botao.dataset.textoOriginal;
          delete botao.dataset.textoOriginal;
        }
      });
    }

    async function executarAlteracao(textoCarregamento, operacao, mensagemSucesso) {
      if (operacaoEmAndamento) return;

      definirOperacaoEmAndamento(true, "Aguarde...");
      mostrarAlertaOperacao("loading", textoCarregamento);

      try {
        diagnosticOperation = diagnosticButton.hidden ? null : {
          operation: textoCarregamento.startsWith('Atualizando') ? 'update' : 'create',
          startedAt: new Date().toISOString(), started: performance.now(), requests: [],
          imageCount: imagensSelecionadas.filter(i => i.arquivo).length,
        };
        const resultado = await operacao();
        if (diagnosticOperation) diagnosticOperation.outcome = resultado?.partial ? "partial" : "success";
        mostrarAlertaOperacao(resultado?.partial ? "warning" : "success", resultado?.mensagem || mensagemSucesso);
        return resultado;
      } catch (error) {
        if (diagnosticOperation) diagnosticOperation.outcome = "failed";
        const mensagem = error?.message || "Nao foi possivel concluir a operacao.";
        mostrarAlertaOperacao("error", mensagem);
        return null;
      } finally {
        if (diagnosticOperation) {
          diagnosticOperation.totalMs = Math.round(performance.now() - diagnosticOperation.started);
          delete diagnosticOperation.started;
          diagnosticEntries.push(diagnosticOperation);
          if (diagnosticEntries.length > 30) diagnosticEntries.shift();
          diagnosticOperation = null;
        }
        definirOperacaoEmAndamento(false);
      }
    }

    function detectarPreviewExplicito() {
      const params = new URLSearchParams(window.location.search);
      return sessionStorage.getItem("nextstockIsPreview") === "true" ||
        sessionStorage.getItem("nextstockPreviewMode") === "true" ||
        sessionStorage.getItem("nextstockBackendMode") === "preview" ||
        params.get("mode") === "preview";
    }

    function lerSelectedBranch() {
      try {
        return JSON.parse(sessionStorage.getItem("nextstockSelectedBranch") || "null");
      } catch {
        return null;
      }
    }

    function salvarContextoProducao(branch) {
      if (!branch) return;

      selectedBranch = branch;
      systemTypeAtual = branch.systemType || systemTypeAtual || "padrao";
      modoSistema = systemTypeAtual === "petshop" ? "petshop" : "padrao";
      sessionStorage.setItem("nextstockSelectedBranch", JSON.stringify(branch));
      sessionStorage.setItem("nextstockSystemType", systemTypeAtual);
      sessionStorage.setItem("nextstockSelectedSystemType", systemTypeAtual);
      sessionStorage.setItem("nextstockBackendMode", modoSistema === "visualizacao" ? "preview" : "production");
      sessionStorage.setItem("nextstockTenantId", branch.tenantId || "");
      sessionStorage.setItem("nextstockBranchId", branch.id || "");
    }

    function obterMensagemErro(response, data) {
      if (response.status === 401) return mensagemSessaoInvalida;
      if (response.status === 403) return data.message || "Usuario sem permissao para cadastrar produtos.";
      if (Array.isArray(data.message)) return data.message.join(" ");
      return data.message || data.error || "Nao foi possivel concluir a operacao.";
    }

    function normalizarModoApi(mode) {
      if (mode === "visualizacao") return "visualizacao";
      if (mode === "petshop") return "petshop";
      if (mode === "padrao") return "padrao";
      return modoSistema;
    }

    function obterBranchDoPerfil(user) {
      if (!user) return null;
      if (user.selectedBranch) return user.selectedBranch;
      if (user.branch?.id && user.tenantId) {
        return {
          id: user.branch.id,
          name: user.branch.name,
          tenantId: user.tenantId,
          systemType: user.systemType || user.tenant?.systemType || systemTypeAtual
        };
      }
      if (Array.isArray(user.branches) && user.branches.length > 0) {
        return user.branches[0];
      }
      return null;
    }

    async function validarSessaoReal({ forcar = false } = {}) {
      const agora = Date.now();
      if (!forcar && sessaoAutenticada && selectedBranch?.id && agora - sessaoValidadaEm < 30000) {
        return selectedBranch;
      }
      if (sessaoValidacaoEmAndamento) return sessaoValidacaoEmAndamento;

      sessaoValidacaoEmAndamento = (async () => {
        let profile;

        try {
          profile = await apiFetch("/auth/profile");
        } catch {
          sessaoAutenticada = false;
          sessaoValidadaEm = 0;
          window.clearNextStockSessionState?.();
          throw new Error(mensagemSessaoInvalida);
        }

        const user = profile.user || profile;

        usuarioSuperAdmin = isSuperAdminUser(user) || usuarioSuperAdmin;
        sessaoAutenticada = true;
        sessaoValidadaEm = Date.now();
        sessionStorage.setItem("nextstockAuthenticatedUser", JSON.stringify(user));

        if (usuarioSuperAdmin) {
          sessionStorage.setItem("nextstockIsSuperAdmin", "true");
        }

        const branch = profile.selectedBranch || selectedBranch || obterBranchDoPerfil(user);
        if (!branch?.tenantId) {
          throw new Error("Usuario sem tenant/empresa vinculado.");
        }
        if (!branch?.id) {
          throw new Error("Usuario sem filial selecionada.");
        }

        salvarContextoProducao(branch);
        // Context is auxiliary UI state. A transient failure in
        // /api/system/context must not discard a valid JWT/profile and prevent
        // product registration; the API remains the authority for permissions.
        try {
          void carregarContextoSistema().catch(() => undefined);
        } catch (error) {
          console.warn("Falha ao carregar contexto do sistema; continuando com o perfil autenticado.", error);
        }
        return branch;
      })();

      try {
        return await sessaoValidacaoEmAndamento;
      } finally {
        sessaoValidacaoEmAndamento = null;
      }
    }

    async function carregarContextoSistema() {
      const context = await apiFetch("/system/context");
      if (context.systemMode === "PREVIEW") {
        modoSistema = "visualizacao";
        window.setNextStockBackendContext?.(context);
        return context;
      }

      sessaoAutenticada = true;
      modoSistema = systemTypeAtual === "petshop" ? "petshop" : "padrao";
      if (context.tenantType === "PETSHOP") {
        systemTypeAtual = "petshop";
      } else if (context.tenantType === "STANDARD") {
        systemTypeAtual = "padrao";
      }
      sessionStorage.setItem("nextstockBackendMode", "production");
      sessionStorage.setItem("nextstockSystemType", systemTypeAtual);
      sessionStorage.setItem("nextstockSelectedSystemType", systemTypeAtual);
      return context;
    }

    async function inicializarContextoAutenticado() {
      try {
        await validarSessaoReal();
      } catch (error) {
        sessaoAutenticada = false;
        modoSistema = "pendente";
        if (!detectarPreviewExplicito()) window.clearNextStockSessionState?.();
        console.warn(error.message);
      }
    }

    function montarPayloadProduto(dados) {
      return { ...dados };
    }

    /*
      {
        nome: "Camisa Polo Azul",
        precoCusto: "45.00",
        percentualLucro: "30",
        precoVenda: "58.50",
        quantidade: "10",
        marca: "NextWear",
        categoria: "Roupas",
        fornecedor: "Fornecedor Azul",
        sku: "CAM-001",
        codigoBarra: "7891111111111",
        descricao: "Camisa polo masculina azul",
        peso: "300 g",
        altura: "5 cm",
        largura: "20 cm",
        linkExterno: "",
        tamanhoRoupa: "M",
        tamanhoVestimenta: "40",
        imagens: ["camisa-polo-azul.jpg", "camisa-polo-detalhe.jpg"]
      },
      {
        nome: "Tênis Esportivo Preto",
        precoCusto: "120.00",
        percentualLucro: "25",
        precoVenda: "150.00",
        quantidade: "6",
        marca: "MoveFit",
        categoria: "Calçados",
        fornecedor: "Fornecedor Running",
        sku: "TEN-010",
        codigoBarra: "7892222222222",
        descricao: "Tênis esportivo leve",
        peso: "800 g",
        altura: "14 cm",
        largura: "28 cm",
        linkExterno: "",
        tamanhoRoupa: "GG",
        tamanhoVestimenta: "42",
        imagens: ["tenis-preto.jpg"]
      }
    */

    function sanitizarEntrada(valor) {
      return String(valor)
        .replace(/[\0\x08\x09\x1a\n\r"'\\;%]/g, "")
        .replace(/\s+/g, " ")
        .slice(0, 150);
    }

    function normalizarCodigoEscaneavel(valor) {
      return window.NextStockScanCode.normalize(valor);
    }

    function calcularPrecoVenda() {
      const custo = parseFloat(precoCusto.value) || 0;
      const lucro = parseFloat(percentualLucro.value) || 0;
      const valorFinal = custo + (custo * (lucro / 100));
      precoVenda.value = valorFinal.toFixed(2);
    }

    function aplicarSanitizacaoNosInputs() {
      const camposTexto = produtoForm.querySelectorAll('input[type="text"]');

      camposTexto.forEach((campo) => {
        if (campo.id === "codigoBarra") return;
        campo.addEventListener("input", function () {
          this.value = sanitizarEntrada(this.value);
        });
      });
    }

    function renderizarListaImagens() {
      imageList.replaceChildren();

      if (imagensSelecionadas.length === 0) return;

      imagensSelecionadas.forEach((imagem, index) => {
        const item = document.createElement("div");
        item.className = "image-item";

        const name = document.createElement("span");
        name.className = "image-name";
        name.textContent = imagem.nome;

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "remove-image-btn";
        remove.dataset.index = String(index);
        remove.textContent = "X";

        item.append(name, remove);

        imageList.appendChild(item);
      });
    }

    function definirMensagemResultado(mensagem) {
      const item = document.createElement("div");
      item.className = "empty-result";
      item.textContent = mensagem;
      resultList.replaceChildren(item);
    }

    function parseNumero(valor) {
      const numero = Number(String(valor).replace(",", "."));
      return Number.isFinite(numero) ? numero : 0;
    }

    function obterDadosFormulario() {
      return {
        nome: document.getElementById("nome").value.trim(),
        precoCusto: parseNumero(document.getElementById("precoCusto").value),
        percentualLucro: parseNumero(document.getElementById("percentualLucro").value),
        precoVenda: parseNumero(document.getElementById("precoVenda").value),
        quantidade: Number(String(document.getElementById("quantidade").value).replace(",", ".")),
        unit: document.getElementById("unit").value.trim().toUpperCase() || "UN",
        isWeighable: document.getElementById("isWeighable").checked,
        marca: document.getElementById("marca").value.trim(),
        categoria: document.getElementById("categoria").value.trim(),
        fornecedor: document.getElementById("fornecedor").value.trim(),
        sku: document.getElementById("sku").value.trim(),
        codigoBarra: normalizarCodigoEscaneavel(
          document.getElementById("codigoBarra").value
        ),
        descricao: document.getElementById("descricao").value.trim(),
        peso: document.getElementById("peso").value.trim(),
        altura: document.getElementById("altura").value.trim(),
        largura: document.getElementById("largura").value.trim(),
        linkExterno: document.getElementById("linkExterno").value.trim(),
        tamanhoRoupa: document.getElementById("tamanhoRoupa").value,
        tamanhoVestimenta: document.getElementById("tamanhoVestimenta").value.trim()
      };
    }

    function preencherFormulario(produto) {
      document.getElementById("nome").value = produto.nome || "";
      document.getElementById("precoCusto").value = produto.precoCusto || "";
      document.getElementById("percentualLucro").value = produto.percentualLucro || "";
      document.getElementById("precoVenda").value = produto.precoVenda || "";
      document.getElementById("quantidade").value = produto.quantidade || "";
      document.getElementById("unit").value = produto.unidadeVenda || produto.unit || "UN";
      document.getElementById("isWeighable").checked = produto.pesavel === true || produto.isWeighable === true;
      document.getElementById("marca").value = produto.marca || "";
      document.getElementById("categoria").value = produto.categoria || "";
      document.getElementById("fornecedor").value = produto.fornecedor || "";
      document.getElementById("sku").value = produto.sku || "";
      document.getElementById("codigoBarra").value = produto.codigoBarra || "";
      document.getElementById("descricao").value = produto.descricao || "";
      document.getElementById("peso").value = produto.peso || "";
      document.getElementById("altura").value = produto.altura || "";
      document.getElementById("largura").value = produto.largura || "";
      document.getElementById("linkExterno").value = produto.linkExterno || "";
      document.getElementById("tamanhoRoupa").value = produto.tamanhoRoupa || "";
      document.getElementById("tamanhoVestimenta").value = produto.tamanhoVestimenta || "";

      imagensSelecionadas = (produto.imageMetadata || []).map((imagem) => ({
        id: imagem.id,
        nome: imagem.fileName || imagem.nome
      }));

      if (imagensSelecionadas.length === 0) {
        imagensSelecionadas = (produto.imagens || []).map((nome) => ({ nome }));
      }

      renderizarListaImagens();

      produtoEmEdicaoId = produto.id;
      produtoSalvoSnapshot = obterDadosFormulario();
    }

    function limparFormularioCompleto() {
      produtoForm.reset();
      imagensSelecionadas = [];
      renderizarListaImagens();
      produtoEmEdicaoId = null;
      produtoSalvoSnapshot = null;
      produtoSelecionadoConsulta = null;
      imgInput.value = "";
      pesquisaProdutoInput.value = "";
      resultList.replaceChildren();
    }

    async function abrirModalConsulta() {
      consultaModal.classList.add("active");
      pesquisaProdutoInput.value = "";
      produtoSelecionadoConsulta = null;
      definirMensagemResultado("Carregando produtos...");
      try {
        await buscarProdutos("", { forcar: true });
      } catch (error) {
        if (error?.name === "AbortError") return;
        definirMensagemResultado(error.message);
        return;
      }
      renderizarResultadosConsulta();
      pesquisaProdutoInput.focus();
    }

    function fecharModalConsulta() {
      consultaDetalheRequisicao++;
      consultaModal.classList.remove("active");
    }

    async function apiFetch(url, options = {}) {
      const branch = lerSelectedBranch() || selectedBranch;
      const isMultipart = options.body instanceof FormData;
      const headers = {
        ...(!isMultipart && typeof options.body === "string" && options.body.length > 0 ? { "Content-Type": "application/json" } : {}),
        ...(branch?.id ? { "x-nextstock-branch-id": branch.id } : {}),
        ...(options.headers || {})
      };
      const diagnosticStarted = performance.now();
      const response = await fetch(`/api${url}`, {
        credentials: "include",
        ...options,
        headers
      });

      if (url === '/auth/profile') diagnosticButton.hidden = response.headers.get('x-product-diagnostic') !== 'enabled';
      const data = await response.json().catch(() => ({}));
      const diagnosticRequest = {
        stage: url === '/auth/profile' ? 'profile' : url === '/system/context' ? 'context' : (url.includes('/images/upload') || url.includes('/images/batch')) ? 'image-upload' : options.method === 'DELETE' && url.includes('/images/') ? 'image-delete' : options.method === 'DELETE' ? 'product-delete' : 'product',
        method: options.method || 'GET', status: response.status,
        ...(url.includes('/images/batch') ? { batchSummary: { confirmed: data.results?.filter(item => item.image?.id).length || 0, failed: data.results?.filter(item => item.error).length || 0 } } : {}),
        durationMs: Math.round(performance.now() - diagnosticStarted),
        requestId: response.headers.get('x-request-id'),
        serverTiming: response.headers.get('server-timing'),
        errorCode: response.ok ? null : (/^[A-Z0-9_]{1,64}$/.test(data.code || '') ? data.code : `HTTP_${response.status}`),
        selectedBytes: isMultipart ? options.body.get('file')?.size : undefined,
        existingImageCount: Number.isInteger(data.existingImageCount) ? data.existingImageCount : undefined,
        responseBytes: response.headers.get('content-length'),
        resource: (() => {
          const entries = performance.getEntriesByName(response.url).filter(e => e.entryType === 'resource');
          const e = entries[entries.length - 1];
          return e ? { durationMs: Math.round(e.duration), requestToFirstByteMs: Math.round(e.responseStart - e.requestStart), transferMs: Math.round(e.responseEnd - e.responseStart), transferBytes: e.transferSize } : null;
        })(),
      };
      if (diagnosticOperation) diagnosticOperation.requests.push(diagnosticRequest);
      else if (!diagnosticButton.hidden && url.startsWith('/products')) {
        diagnosticEntries.push({operation: options.method === 'DELETE' ? 'delete' : 'consult',
          startedAt: new Date(Date.now() - diagnosticRequest.durationMs).toISOString(),
          totalMs: diagnosticRequest.durationMs, outcome: response.ok ? 'success' : 'failed', requests:[diagnosticRequest]});
        if (diagnosticEntries.length > 30) diagnosticEntries.shift();
      }
      usuarioSuperAdmin = isSuperAdminUser(data.user || data) || usuarioSuperAdmin;

      if (!response.ok) {
        if (response.status === 401) {
          sessaoAutenticada = false;
          sessaoValidadaEm = 0;
        }
        throw new Error(obterMensagemErro(response, data));
      }

      return data;
    }

    function isSuperAdminUser(user) {
      return user?.role === "superAdmin" ||
        user?.roles?.includes?.("superAdmin") === true ||
        user?.isSuperAdmin === true ||
        user?.is_super_admin === true;
    }

    async function buscarProdutos(termo = "", { forcar = false } = {}) {
      const params = new URLSearchParams();
      const pesquisa = sanitizarEntrada(termo);

      if (!pesquisa && !forcar && produtosConsulta.length > 0 && Date.now() - produtosConsultaCarregadosEm < 10000) {
        return produtosConsulta;
      }

      if (pesquisa) params.set("search", pesquisa);

      consultaAbortController?.abort();
      consultaAbortController = new AbortController();
      const data = await apiFetch(`/products${params.toString() ? `?${params}` : ""}`, {
        signal: consultaAbortController.signal
      });
      const modoApi = normalizarModoApi(data.mode);
      if (modoApi !== "visualizacao" || !sessaoAutenticada || detectarPreviewExplicito()) {
        modoSistema = modoApi;
      }
      if (data.isSuperAdmin) usuarioSuperAdmin = true;
      produtosConsulta = data.products || [];
      if (!pesquisa) produtosConsultaCarregadosEm = Date.now();
      return produtosConsulta;
    }

    function alteracaoBloqueadaEmVisualizacao() {
      if (!detectarPreviewExplicito() && modoSistema !== "visualizacao") return false;
      return true;
    }

    function exigirAlteracaoPermitida() {
      if (alteracaoBloqueadaEmVisualizacao()) {
        throw new Error(mensagemModoVisualizacao);
      }
    }

    function validarObrigatorios(dados) {
      return (
        dados.nome &&
        dados.precoCusto >= 0 &&
        dados.percentualLucro >= 0 &&
        dados.precoVenda >= 0 &&
        Number.isFinite(dados.quantidade) &&
        dados.quantidade >= 0 &&
        (dados.isWeighable || Number.isInteger(dados.quantidade)) &&
        (!dados.isWeighable || dados.unit.length > 0)
      );
    }

    async function enviarImagensProduto(productId, somenteNovas = false) {
      const imagensParaUpload = imagensSelecionadas
        .filter((imagem) => imagem.arquivo && !imagem.id)
        .slice(0, 3);

      if (imagensParaUpload.length === 0) return { total: 0, falhas: [] };

      const falhas = [];

      mostrarAlertaOperacao("loading", `Produto salvo. Enviando ${imagensParaUpload.length} imagem(ns)...`);
      const formData = new FormData();
      for (const imagem of imagensParaUpload) {
        imagem.uploadKey ||= crypto.randomUUID();
        formData.append(imagem.uploadKey, imagem.arquivo, imagem.nome);
      }
      try {
        const resultado = await apiFetch(`/products/${productId}/images/batch`, { method: "POST", body: formData });
        for (const imagem of imagensParaUpload) {
          const item = resultado.results?.find(item => item.key === imagem.uploadKey);
          if (item?.image?.id) imagem.id = item.image.id;
          else falhas.push({ nome: imagem.nome, mensagem: "Não foi possível salvar esta imagem. Tente novamente." });
        }
      } catch (error) {
        for (const imagem of imagensParaUpload) falhas.push({ nome: imagem.nome, mensagem: error.message || "Falha no upload." });
      }

      return { total: imagensParaUpload.length, falhas };
    }

    function obterProdutosFiltrados() {
      const termo = sanitizarEntrada(pesquisaProdutoInput.value).toLowerCase();

      if (!termo) {
        return produtosConsulta.map((produto, index) => ({ produto, index }));
      }

      return produtosConsulta
        .map((produto, index) => ({ produto, index }))
        .filter(({ produto }) => produto.nome.toLowerCase().includes(termo));
    }

    function renderizarResultadosConsulta() {
      const resultados = obterProdutosFiltrados();

      if (resultados.length === 0) {
        definirMensagemResultado("Nenhum produto encontrado.");
        return;
      }

      const fragment = document.createDocumentFragment();

      resultados.forEach(({ produto, index }) => {
        const item = document.createElement("div");
        item.className = "result-item";

        if (produtoSelecionadoConsulta === index) {
          item.classList.add("active");
        }

        const name = document.createElement("div");
        name.className = "result-name";
        name.textContent = produto.nome;

        const details = document.createElement("div");
        details.className = "result-sub";
        details.textContent = `SKU: ${produto.sku || "-"} | Código: ${
          produto.codigoBarra || "-"
        } | Estoque: ${produto.quantidade || "0"}`;

        item.addEventListener("click", () => {
          produtoSelecionadoConsulta = index;
          renderizarResultadosConsulta();
        });

        item.append(name, details);
        fragment.appendChild(item);
      });

      resultList.replaceChildren(fragment);
    }

    async function confirmarConsultaProduto() {
      if (produtoSelecionadoConsulta === null || operacaoEmAndamento) return;
      const resumo = produtosConsulta[produtoSelecionadoConsulta];
      if (!resumo?.id) return;
      const requisicao = ++consultaDetalheRequisicao;
      const branch = (lerSelectedBranch() || selectedBranch)?.id;
      const textoOriginal = btnOkConsulta.textContent;
      btnOkConsulta.disabled = true;
      btnOkConsulta.textContent = 'Carregando...';
      try {
        const data = await apiFetch(`/products/${encodeURIComponent(resumo.id)}`, { cache: 'no-store' });
        if (requisicao !== consultaDetalheRequisicao ||
            produtosConsulta[produtoSelecionadoConsulta]?.id !== resumo.id ||
            (lerSelectedBranch() || selectedBranch)?.id !== branch) return;
        if (!data.product || data.product.id !== resumo.id) throw new Error("Não foi possível carregar todos os dados do produto.");
        preencherFormulario(data.product);
        fecharModalConsulta();
      } catch (error) {
        if (requisicao === consultaDetalheRequisicao) mostrarAlertaOperacao('error', error.message || 'Falha ao consultar produto. Tente novamente.');
      } finally {
        btnOkConsulta.disabled = false;
        btnOkConsulta.textContent = textoOriginal;
      }
    }

    async function cadastrarProduto() {
      if (produtoEmEdicaoId) return atualizarProduto();
      await executarAlteracao("Cadastrando produto...", async () => {
        const dados = obterDadosFormulario();
        if (!validarObrigatorios(dados)) {
          throw new Error("Preencha os campos obrigatórios.");
        }

        if (!sessaoAutenticada || !selectedBranch?.id) await validarSessaoReal();
        exigirAlteracaoPermitida();

        const data = await apiFetch("/products", {
          method: "POST",
          body: JSON.stringify(montarPayloadProduto(dados))
        });

        produtoEmEdicaoId = data.product.id;
        produtoSalvoSnapshot = { ...dados };
        let partial = false;
        let mensagem = "Produto cadastrado com sucesso.";
        if (imagensSelecionadas.length > 0) {
          const resultadoUpload = await enviarImagensProduto(data.product.id);

          if (resultadoUpload.falhas.length > 0) {
            partial = true;
            mensagem = `Produto cadastrado com sucesso, mas ${resultadoUpload.falhas.length} imagem(ns) falharam no upload.`;
          }
        }

        if (!partial) limparFormularioCompleto();
        return { mensagem: partial ? mensagem + " Clique em Atualizar para reenviar as imagens pendentes." : mensagem, partial };
      }, "Produto cadastrado com sucesso.");
    }

    function camposProdutoAlterados(dados) {
      // A successful save/consultation is the baseline. Never resend unchanged
      // stock just to retry images: sales can have changed it in the meantime.
      if (!produtoSalvoSnapshot) throw new Error("Consulte o produto novamente antes de atualizar.");
      return Object.fromEntries(Object.entries(dados).filter(([campo, valor]) =>
        valor !== produtoSalvoSnapshot[campo]
      ));
    }

    async function atualizarProduto() {
      await executarAlteracao("Atualizando produto...", async () => {
        if (!produtoEmEdicaoId) {
          throw new Error("Consulte e selecione um produto para atualizar.");
        }

        const dados = obterDadosFormulario();
        if (!validarObrigatorios(dados)) {
          throw new Error("Preencha os campos obrigatórios.");
        }

        if (!sessaoAutenticada || !selectedBranch?.id) await validarSessaoReal();
        exigirAlteracaoPermitida();

        const alteracoes = camposProdutoAlterados(dados);
        if (Object.keys(alteracoes).length > 0) {
          await apiFetch(`/products/${produtoEmEdicaoId}`, {
            method: "PATCH",
            body: JSON.stringify(montarPayloadProduto(alteracoes))
          });
          produtoSalvoSnapshot = { ...dados };
        }

        const resultadoUpload = await enviarImagensProduto(produtoEmEdicaoId, true);

        const mensagem = resultadoUpload.falhas.length > 0
          ? `Produto atualizado com sucesso, mas ${resultadoUpload.falhas.length} imagem(ns) falharam no upload.`
          : "Produto atualizado com sucesso.";
        return { mensagem, partial: resultadoUpload.falhas.length > 0 };
      }, "Produto atualizado com sucesso.");
    }

    async function deletarProduto() {
      if (!produtoEmEdicaoId) {
        alert("Consulte e selecione um produto para deletar.");
        return;
      }

      const confirmar = confirm("Deseja realmente excluir este produto?");
      if (!confirmar) return;

      await executarAlteracao("Excluindo produto...", async () => {
        if (!sessaoAutenticada || !selectedBranch?.id) await validarSessaoReal();
        exigirAlteracaoPermitida();

        await apiFetch(`/products/${produtoEmEdicaoId}`, {
          method: "DELETE"
        });
        limparFormularioCompleto();
        return { mensagem: "Produto excluido com sucesso." };
      }, "Produto excluido com sucesso.");
    }

    function novoProduto() {
      limparFormularioCompleto();
      document.getElementById("nome").focus();
    }

    precoCusto.addEventListener("input", calcularPrecoVenda);
    percentualLucro.addEventListener("input", calcularPrecoVenda);

    const codigoBarraInput = document.getElementById("codigoBarra");
    codigoBarraInput.addEventListener("keydown", (event) => {
      if (!["Enter", "Tab"].includes(event.key)) return;
      event.preventDefault();
      try {
        codigoBarraInput.value = normalizarCodigoEscaneavel(
          codigoBarraInput.value
        );
        document.getElementById("descricao").focus();
      } catch (error) {
        alert(error.message);
      }
    });
    codigoBarraInput.addEventListener("blur", () => {
      try {
        codigoBarraInput.value = normalizarCodigoEscaneavel(
          codigoBarraInput.value
        );
      } catch (error) {
        alert(error.message);
      }
    });

    imgInput.addEventListener("change", function (event) {
      const arquivos = Array.from(event.target.files);
      const totalAntes = imagensSelecionadas.length;

      arquivos.forEach((arquivo) => {
        if (imagensSelecionadas.length >= 3) return;
        imagensSelecionadas.push({ nome: arquivo.name, arquivo });
      });

      if (totalAntes + arquivos.length > 3) {
        alert("Limite maximo de 3 imagens por produto.");
      }

      renderizarListaImagens();
      imgInput.value = "";
    });

    imageList.addEventListener("click", async function (event) {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains("remove-image-btn") || operacaoEmAndamento) return;
      const index = Number(target.dataset.index);
      if (!Number.isInteger(index) || index < 0) return;
      const imagem = imagensSelecionadas[index];
      if (!imagem) return;
      definirOperacaoEmAndamento(true);
      target.disabled = true;
      const productId = produtoEmEdicaoId;
      try {
        if (imagem.id && productId) {
          exigirAlteracaoPermitida();
          await apiFetch(`/products/${productId}/images/${imagem.id}`, { method: 'DELETE' });
        }
        // Remove by identity, not an index that can change while awaiting the API.
        if (produtoEmEdicaoId === productId) {
          imagensSelecionadas = imagensSelecionadas.filter(item => item !== imagem);
          renderizarListaImagens();
        }
      } catch (error) {
        mostrarAlertaOperacao('error', error.message || 'Não foi possível excluir a imagem.');
      } finally {
        definirOperacaoEmAndamento(false);
        target.disabled = false;
      }
    });

    btnConsultar.addEventListener("click", abrirModalConsulta);
    btnFecharModal.addEventListener("click", fecharModalConsulta);
    btnOkConsulta.addEventListener("click", confirmarConsultaProduto);
    pesquisaProdutoInput.addEventListener("input", () => {
      clearTimeout(consultaDebounceTimer);
      const requisicaoAtual = ++consultaRequisicao;
      definirMensagemResultado("Pesquisando...");
      consultaDebounceTimer = setTimeout(async () => {
        try {
          await buscarProdutos(pesquisaProdutoInput.value, { forcar: true });
          if (requisicaoAtual !== consultaRequisicao) return;
          renderizarResultadosConsulta();
        } catch (error) {
          if (error?.name === "AbortError") return;
          if (requisicaoAtual === consultaRequisicao) definirMensagemResultado(error.message);
        }
      }, 250);
    });

    btnCadastrar.addEventListener("click", cadastrarProduto);
    btnNovo.addEventListener("click", novoProduto);
    btnAtualizar.addEventListener("click", atualizarProduto);
    btnDeletar.addEventListener("click", deletarProduto);

    consultaModal.addEventListener("click", function (event) {
      if (event.target === consultaModal) {
        fecharModalConsulta();
      }
    });

    if (window.isNextStockDemoMode?.()) {
      modoSistema = "visualizacao";
      definirMensagemResultado("Modo visualizacao: consultas demonstrativas e alteracoes bloqueadas.");
    } else {
      inicializarContextoAutenticado()
        .catch((error) => console.warn(error.message));
    }
    aplicarSanitizacaoNosInputs();
  
