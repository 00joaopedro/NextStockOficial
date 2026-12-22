import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

function pageSource(root: string, file: string) {
  const html = readFileSync(join(root, 'public', file), 'utf8');
  const extracted = file.replace(/\.html$/, '-inline1.js');
  try {
    return `${html}\n${readFileSync(join(root, 'public', 'Js', 'csp-extracted', extracted), 'utf8')}`;
  } catch {
    return html;
  }
}

describe('frontend auth pages', () => {
  const publicFile = (file: string) => pageSource(join(__dirname, '..'), file);

  it('index.html nao possui selecao manual de filial no login', () => {
    const html = publicFile('index.html');

    expect(html).not.toContain('login' + 'Branch');
    expect(html).not.toContain('branchSelection' + 'Panel');
    expect(html).not.toContain('requires' + 'BranchSelection');
    expect(html).not.toContain('agora selecione' + ' a sua filial');
  });

  it('abre Caixa na visualização de ambos os sistemas sem mudar o modo', () => {
    const html = publicFile('index.html');
    expect(html).toContain('caixa.html?systemType=padrao&mode=preview');
    expect(html).toContain('caixa.html?systemType=petshop&mode=preview');
    expect(html).toContain("persistPreviewContext('padrao')");
    expect(html).toContain("persistPreviewContext('petshop')");
    expect(html.match(/data\.redirectTo \|\| 'perfil\.html'/g)).toHaveLength(2);
    expect(html).toContain('perfil.html?promotionCheckout=1');
    expect(html).toContain('perfil.html?promotion=reservation-failed');
    const caixa = readFileSync(join(__dirname, '..', 'public', 'Js', 'caixa.js'), 'utf8');
    expect(caixa).toContain('window.isNextStockDemoMode?.()');
    expect(caixa).toContain('els.barcodeInput.disabled = true');
    expect(caixa).toContain('els.searchInput.disabled = true');
  });

  it('dev.html abre sistema em production sem definir preview', () => {
    const html = publicFile('dev.html');

    expect(html).toContain("await requestJson('/dev/health')");
    expect(html).toContain('Acesso restrito ao Dev SuperAdmin.');
    expect(html).toContain(
      'Estimativas por atividade registrada, n&atilde;o medi&ccedil;&atilde;o real por usu&aacute;rio',
    );
    expect(html).toContain(
      '<option value="day">Dia atual at&eacute; agora</option>',
    );
    expect(html).toContain('<th>Render estimado</th>');
    expect(html).toContain('<th>Origem do evento</th>');
    expect(html).toContain('<option value="week">Semana</option>');
    expect(html).toContain('<option value="month">M&ecirc;s</option>');
    expect(html).toContain('Carregando uso estimado dos usuarios');
    expect(html).toContain(
      "sessionStorage.setItem('nextstockBackendMode', 'production')",
    );
    expect(html).toContain(
      "sessionStorage.setItem('nextstockSelectedBranch', JSON.stringify(selectedBranch))",
    );
    expect(html).toContain(
      "sessionStorage.setItem('nextstockSelectedSystemType', selectedType)",
    );
    expect(html).toContain(
      "sessionStorage.setItem('nextstockIsDevSuperAdmin', 'true')",
    );
    expect(html).toContain(
      "const workspaceResponse = await requestJson('/dev/workspaces')",
    );
    expect(html).toContain(
      'item.systemType === selectedType && item.isDevWorkspace === true',
    );
    expect(html).toContain('Workspace Dev Pet Shop nao encontrado');
    expect(html).toContain(
      'clientePet.html?systemType=petshop&mode=production',
    );
    expect(html).toContain('produtos.html?systemType=padrao&mode=production');
    expect(html).not.toContain("sessionStorage.setItem('nextstockPreviewMode'");
    expect(html).not.toContain("sessionStorage.setItem('nextstockIsPreview'");
  });

  it('cadastro.html exige sessao real e bloqueia escrita em visualizacao', () => {
    const html = publicFile('cadastro.html');

    expect(html).toContain('/auth/profile');
    expect(html).toContain('/system/context');
    expect(html).toContain('detectarPreviewExplicito');
    expect(html).toContain('Sess\\u00e3o expirada ou inv\\u00e1lida');
    expect(html).toContain('montarPayloadProduto');
    expect(html).toContain('"x-nextstock-branch-id"');
    expect(html).not.toContain('payload.tenantId');
    expect(html).not.toContain('payload.branchId');
    expect(html).toContain('Modo visualiza');
    expect(html).not.toContain('if (usuarioSuperAdmin) return false');
  });

  it('produtos.html consome produtos reais quando backend esta em production', () => {
    const html = publicFile('produtos.html');

    expect(html).toContain('loadProductsFromBackend');
    expect(html).toContain('/api/products');
    expect(html).toContain('"x-nextstock-branch-id"');
    expect(html).toContain('nextstockBackendMode');
    expect(html).toContain('mode") === "production"');
  });

  it('index.html trata erros de auth sem expor detalhes internos', () => {
    const html = publicFile('index.html');

    expect(html).toContain('function extractApiErrorMessage(status, data)');
    expect(html).toContain('status === 401');
    expect(html).toContain('status === 409');
    expect(html).toContain('status === 422');
    expect(html).toContain('status === 503');
    expect(html).toContain('Sistema temporariamente indisponivel');
    expect(html).toContain('Erro interno. Tente novamente em instantes.');
    expect(html).not.toContain('profiles.allowed_system_types');
    expect(html).not.toContain('PrismaClientKnownRequestError');
    expect(html).toContain('authErrorMessages');
    expect(html).toContain('authErrorParams.delete');
    expect(html).toContain('showAuthError');
    expect((html.match(/showAuthError\(\);/g) || [])).toHaveLength(1);
    expect(html.indexOf('function showAuthError')).toBeLessThan(
      html.indexOf('showAuthError();'),
    );
    expect(html).toContain(
      'NÃ£o foi possÃ­vel entrar com o Google. Tente novamente.',
    );
  });

  it('index.html usa cookies HttpOnly e contratos reais para auth', () => {
    const html = publicFile('index.html');

    expect(html).toContain('href="/api/auth/google/start"');
    expect(html).toContain('id="loginForm"');
    expect(html).toContain('id="registerForm"');
    expect(html).toContain('id="resetForm"');
    expect(html).toContain("'/auth/login'");
    expect(html).toContain("'/auth/register'");
    expect(html).toContain("'/auth/forgot-password'");
    expect(html).toContain("'/auth/logout'");
    expect(html).toContain("credentials: 'include'");
    expect(html).not.toMatch(/localStorage\.(getItem|setItem|removeItem)/);
    expect(html).not.toMatch(
      /sessionStorage\.setItem\([^)]*(jwt|token|accessToken)/i,
    );
    expect(html).toContain('id="googleLoginLink"');
    expect(html).toMatch(/id="googleLoginLink"[^>]+hidden/);
    expect(html).toContain('id="googleLoginStatus"');
    expect(html).toContain('/auth/capabilities');
    expect(html).toContain('googleOAuthEnabled === true');
    expect(html).toContain("googleLoginLink.addEventListener('click'");
    expect(html).toContain("event.preventDefault();");
    expect(html).toContain("window.location.assign('/api/auth/google/start');");
    expect(html).toContain('event.defaultPrevented');
    expect(html).toContain('event.button !== 0');
    expect(html).toContain('event.metaKey');
    expect(html).toContain('event.ctrlKey');
    expect(html).toContain('event.shiftKey');
    expect(html).toContain('event.altKey');
    expect(html).not.toContain("fetch('/api/auth/google/start'");
  });

  it('reset-password.html referencia o bundle compilado de reset-password', () => {
    const html = publicFile('reset-password.html');
    const match = html.match(/<script[^>]+src="([^"]+)"[^>]*><\/script>/i);

    expect(match).not.toBeNull();
    const scriptPath = match?.[1];
    expect(scriptPath).toBe('/dist/reset-password.js');

    const bundlePath = join(
      __dirname,
      '..',
      'public',
      scriptPath!.replace(/^\//, ''),
    );
    expect(existsSync(bundlePath)).toBe(true);
  });

  it('reset-password usa no bundle o comportamento de seguranca esperado', () => {
    const html = publicFile('reset-password.html');
    const scriptPath = html.match(
      /<script[^>]+src="([^"]+)"[^>]*><\/script>/i,
    )?.[1];
    expect(scriptPath).toBe('/dist/reset-password.js');
    const bundle = readFileSync(
      join(__dirname, '..', 'public', scriptPath!.replace(/^\//, '')),
      'utf8',
    );
    const source = readFileSync(
      join(__dirname, '..', 'public', 'Js', 'reset-password.ts'),
      'utf8',
    );

    expect(source).toContain("query.get('token')");
    expect(source).toContain("fragment.get('access_token')");
    expect(source).toContain("fragment.get('refresh_token')");
    expect(source).toContain("fragment.get('type')");
    expect(source).toContain("'/api/auth/reset-password/supabase'");
    expect(source).toContain('window.history.replaceState');
    expect(source).toContain("'/api/auth/reset-password'");
    expect(source).toContain('const callbackValid');
    expect(source).toContain('case 400:');
    expect(source).toContain('case 401:');
    expect(source).toContain('case 503:');
    expect(source).toContain('RECOVERY_PASSWORD_POLICY_INVALID');
    expect(html).toContain('minlength="6" maxlength="128"');
    expect(html).toContain('password-policy');
    expect(source).toContain('let isSubmitting = false');
    expect(source).toContain('if (isSubmitting || !callbackValid) return');
    expect(source).toContain("form?.addEventListener('submit'");
    expect(source).toContain("recoveryType: 'recovery'");
    expect(source).toContain('case 422:');
    expect(source).toContain('A senha não atende às regras exigidas.');
    expect(source).toContain('RECOVERY_REQUEST_INVALID');
    expect(source).toContain('RECOVERY_LINK_INVALID');
    expect(source).toContain('PASSWORD_POLICY_REJECTED');
    expect(source).toContain('RECOVERY_PROVIDER_UNAVAILABLE');
    expect(source).toContain('recoveryErrorMessage(response.status, publicCode)');
    expect(source).toContain('response.clone().json()');
    expect(source).toContain(
      'RECOVERY_PASSWORD_UPDATED_SESSION_REVOCATION_PENDING',
    );
    expect(source).toContain('RECOVERY_SESSION_REVOCATION_PENDING');
    expect(source).toContain('RECOVERY_RESPONSE_INVALID');
    expect(source).toContain('Senha atualizada, mas o encerramento das sessões ainda está pendente.');
    expect(source).not.toMatch(/response\.status === 422 \?/);
    expect(source).not.toMatch(/localStorage|sessionStorage/);
    expect(bundle).toContain("query.get('token')");
    expect(bundle).toContain("fragment.get('access_token')");
    expect(bundle).toContain("fragment.get('refresh_token')");
    expect(bundle).toContain("fragment.get('type')");
    expect(bundle).toContain("'/api/auth/reset-password/supabase'");
    expect(bundle).toContain('window.history.replaceState');
    expect(bundle).toContain("'/api/auth/reset-password'");
    expect(bundle).toContain('const callbackValid');
    expect(bundle).toContain('case 400:');
    expect(bundle).toContain('case 401:');
    expect(bundle).toContain('case 503:');
    expect(bundle).toContain('RECOVERY_PASSWORD_POLICY_INVALID');
    expect(bundle).toContain('password.length < 6');
    expect(bundle).toContain('A senha deve ter entre 6 e 128 caracteres');
    expect(bundle).not.toContain('A senha deve ter entre 12 e 128 caracteres');
    expect(bundle).toContain('let isSubmitting = false');
    expect(bundle).toMatch(/if \(isSubmitting \|\| !callbackValid\)/);
    expect(bundle).toContain("form?.addEventListener('submit'");
    expect(bundle).toContain("recoveryType: 'recovery'");
    expect(bundle).toContain('case 422:');
    expect(bundle).toContain('A senha não atende às regras exigidas.');
    expect(bundle).toContain('RECOVERY_REQUEST_INVALID');
    expect(bundle).toContain('RECOVERY_LINK_INVALID');
    expect(bundle).toContain('PASSWORD_POLICY_REJECTED');
    expect(bundle).toContain('RECOVERY_PROVIDER_UNAVAILABLE');
    expect(bundle).toContain('recoveryErrorMessage(response.status, publicCode)');
    expect(bundle).toContain('response.clone().json()');
    expect(bundle).toContain(
      'RECOVERY_PASSWORD_UPDATED_SESSION_REVOCATION_PENDING',
    );
    expect(bundle).toContain('RECOVERY_SESSION_REVOCATION_PENDING');
    expect(bundle).toContain('RECOVERY_RESPONSE_INVALID');
    expect(bundle).not.toMatch(/response\.status === 422 \?/);
    expect(bundle).toContain('window.location.pathname');
    expect(bundle).not.toContain("'/reset-password'");
    expect(bundle).not.toMatch(/localStorage|sessionStorage/);
    for (const code of [
      'RECOVERY_PAGE_READY', 'RECOVERY_CALLBACK_VALID', 'RECOVERY_CALLBACK_MISSING',
      'RECOVERY_TYPE_INVALID', 'RECOVERY_FORM_SUBMIT', 'RECOVERY_PASSWORD_MISMATCH',
      'RECOVERY_REQUEST_STARTED', 'RECOVERY_REQUEST_REJECTED', 'RECOVERY_REQUEST_SUCCEEDED',
      'RECOVERY_NETWORK_FAILED',
    ]) {
      expect(source).toContain(code);
      expect(bundle).toContain(code);
    }
  });

  it('dados locais operacionais sao isolados por usuario, tenant e filial', () => {
    const pages = ['produtos.html', 'caixa.html', 'pedido.html'];

    for (const page of pages) {
      expect(publicFile(page)).toContain('getOperationalStorageKey');
      expect(publicFile(page)).toContain('branch?.tenantId || "no-tenant"');
      expect(publicFile(page)).toContain('branch?.id || "no-branch"');
      expect(publicFile(page)).toContain('user?.id || "anonymous"');
    }

    expect(publicFile('dist/dashboard.js')).toContain('x-nextstock-branch-id');
  });

  it('oferece controles independentes para mostrar cada senha', () => {
    const html = publicFile('reset-password.html');
    const source = readFileSync(join(__dirname, '..', 'public', 'Js', 'reset-password.ts'), 'utf8');
    const bundle = readFileSync(join(__dirname, '..', 'public', 'dist', 'reset-password.js'), 'utf8');

    expect((html.match(/<meta name="viewport"/g) || []).length).toBe(1);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).not.toContain('maximum-scale=1');
    expect(html).not.toContain('user-scalable=no');
    expect(html).not.toContain('#22c55e');
    expect(html).toContain('background: linear-gradient(145deg, #166534 0%, #15803d 100%)');
    expect(html).toContain('color: #fff; line-height: 1.5');
    expect(html).toContain('#message { min-height: 48px; margin: 4px 0 0; color: #fff;');
    expect((html.match(/data-password-toggle/g) || []).length).toBe(2);
    expect(html).toContain('type="button" data-password-toggle aria-controls="password"');
    expect(html).toContain('type="button" data-password-toggle aria-controls="confirmation"');
    expect(html).toContain('class="submit-button" type="submit"');
    for (const code of [
      'setupPasswordToggle',
      "input.type = input.type === 'password' ? 'text' : 'password'",
      "toggle.textContent = visible ? 'Esconder' : 'Mostrar'",
      "toggle.setAttribute('aria-pressed', String(visible))",
      'input.focus()',
      'input.setSelectionRange',
    ]) {
      expect(source).toContain(code);
      expect(bundle).toContain(code);
    }
    expect(source).not.toContain('innerHTML');
    expect(bundle).not.toContain('innerHTML');
  });

  it('sidebar mostra Dev somente com isDevSuperAdmin vindo do backend', () => {
    const source = publicFile('Js/sidebar.ts');
    const dist = publicFile('dist/sidebar.js');

    expect(source).toMatch(
      /\{ label: ['"]Dev['"], href: ['"]dev\.html['"], key: ['"]dev['"], module: ['"]dev['"] \}/,
    );
    expect(source).toContain('function isDevSuperAdminUser');
    expect(source).toContain('if (isDevSuperAdminUser(context))');
    expect(source).toContain('function getRuntimeFallbackContext');
    expect(source).toContain('return FALLBACK_CONTEXT');

    expect(dist).toMatch(
      /\{ label: ['"]Dev['"], href: ['"]dev\.html['"], key: ['"]dev['"], module: ['"]dev['"] \}/,
    );
    expect(dist).toContain('function isDevSuperAdminUser');
    expect(dist).toContain('if (isDevSuperAdminUser(context))');
  });

  it('sidebar registra page_view em modo production sem expor tokens', () => {
    const source = publicFile('Js/sidebar.ts');

    expect(source).toMatch(
      /const PAGE_VIEW_ENDPOINT = ['"]\/api\/usage\/page-view['"]/,
    );
    expect(source).toContain('function recordPageView');
    expect(source).toMatch(/eventType: ['"]page_view['"]/);
    expect(source).not.toContain('RAILWAY_API_TOKEN');
    expect(source).not.toContain('SUPABASE_ACCESS_TOKEN');
  });

  it('sidebar reutiliza snapshot seguro e revalida contexto e billing separadamente', () => {
    const source = publicFile('Js/sidebar.ts');

    expect(source).toContain('function readSidebarSnapshot');
    expect(source).toContain('function writeSidebarSnapshot');
    expect(source).toContain('function clearSidebarSnapshot');
    expect(source).toContain('const SIDEBAR_CACHE_SCHEMA = 1');
    expect(source).toContain('const SIDEBAR_CACHE_TTL_MS = 3 * 60 * 1000');
    expect(source).toContain('raw.length <= 64 * 1024');
    expect(source).toContain('candidate.expiresAt > Date.now()');
    expect(source).toContain('JSON.parse(raw)');
    expect(source).toContain('clearSidebarSnapshot();');

    expect(source).toContain(
      'renderSidebar(container, snapshot.context, snapshot.menu);',
    );
    expect(source).toContain('const snapshot = readSidebarSnapshot();');
    expect(source).toContain(
      'void withTimeout(fetchBilling(context), SIDEBAR_CONTEXT_TIMEOUT_MS).then',
    );
    expect(source).toContain('writeSidebarSnapshot(resolved, menu);');
    expect(source).toContain("data-sidebar-state', 'revalidating'");

    expect(source).toContain('function fetchSystemContext');
    expect(source).toContain('function fetchBilling');
    expect(source).toContain('nextstock-sidebar-context-start');
    expect(source).toContain('nextstock-sidebar-context-ready');
    expect(source).toContain('nextstock-sidebar-billing-start');
    expect(source).toContain('nextstock-sidebar-billing-ready');
    expect(source).toContain('nextstock-sidebar-cache-hit');
    expect(source).toContain('nextstock-sidebar-cache-miss');
    expect(source).toContain('nextstock-sidebar-first-menu');
    expect(source).toContain('nextstock-sidebar-ready');

    expect(source).toContain(
      'if (response.status === 401 || response.status === 403) clearSidebarSnapshot();',
    );
    expect(source).toContain(
      'if (billingResponse.status === 401 || billingResponse.status === 403)',
    );
    expect(source).toContain('renderSidebar(container, context, provisional);');
    expect(source).toContain('billingAllowed: false');
    expect(source).not.toContain('function renderSidebarShell');
    expect(source).not.toContain('const contextResponsePromise = fetch');
    expect(source).not.toContain('const billingResponsePromise = fetch');
    expect(source).not.toContain('await Promise.all([contextResponsePromise');
    expect(source).not.toContain('billingResponsePromise.catch(() => null)');
  });
});
