"use strict";
const NEXTSTOCK_SESSION_KEYS = [
    'nextstock.sidebar.snapshot',
    'nextstockPreviewMode',
    'nextstockIsPreview',
    'nextstockSelectedBranch',
    'nextstockSystemType',
    'nextstockSelectedSystemType',
    'nextstockIsSuperAdmin',
    'nextstockIsDevSuperAdmin',
    'nextstockTenantId',
    'nextstockBranchId',
    'nextstockAuthenticatedUser',
    'nextstockBackendMode',
    'nextstockDevSupportContext',
];
const NEXTSTOCK_OPERATIONAL_CACHE_PREFIXES = [
    'nextstockPedidosCliente',
    'nextstockUltimoPedido',
    'nextstockPedidoParaNfe',
    'nextstockReciboPendente',
    'nextstockNotaFiscalPendente',
    'nextstockUltimaVendaPaga',
    'nextstockDashboard',
    'nextstockCaixa',
    'nextstockProdutos',
    'nextstockAgenda',
    'nextstockDevContext:',
    'nextstockDevSupportContext',
];
function clearNextStockOperationalCache() {
    try {
        for (let index = localStorage.length - 1; index >= 0; index -= 1) {
            const key = localStorage.key(index);
            if (key &&
                NEXTSTOCK_OPERATIONAL_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
                localStorage.removeItem(key);
            }
        }
    }
    catch {
    }
    try {
        for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
            const key = sessionStorage.key(index);
            if (key &&
                NEXTSTOCK_OPERATIONAL_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
                sessionStorage.removeItem(key);
            }
        }
    }
    catch {
    }
}
function clearNextStockSessionState() {
    try {
        NEXTSTOCK_SESSION_KEYS.forEach((key) => sessionStorage.removeItem(key));
    }
    catch {
    }
    clearNextStockOperationalCache();
}
function clearNextStockSidebarSnapshot() {
    try {
        sessionStorage.removeItem('nextstock.sidebar.snapshot');
    }
    catch {
    }
}
function isNextStockDemoMode() {
    const params = new URLSearchParams(window.location.search);
    const previewRequested = sessionStorage.getItem('nextstockIsPreview') === 'true' ||
        sessionStorage.getItem('nextstockPreviewMode') === 'true' ||
        params.get('mode') === 'preview' ||
        params.get('mode') === 'visualizacao';
    const authenticatedUser = sessionStorage.getItem('nextstockAuthenticatedUser');
    return previewRequested && !authenticatedUser;
}
function isNextStockProductionMode() {
    return !isNextStockDemoMode();
}
function getNextStockPublicPreviewContext() {
    if (!isNextStockDemoMode())
        return null;
    const params = new URLSearchParams(window.location.search);
    const requestedType = params.get('systemType');
    const explicitPreview = ['preview', 'visualizacao'].includes(params.get('mode') || '');
    const selected = explicitPreview && (requestedType === 'padrao' || requestedType === 'petshop')
        ? requestedType
        : sessionStorage.getItem('nextstockSelectedSystemType') ||
            sessionStorage.getItem('nextstockSystemType');
    const systemType = selected === 'petshop' ? 'petshop' : 'padrao';
    return {
        systemMode: 'PREVIEW',
        tenantType: systemType === 'petshop' ? 'PETSHOP' : 'STANDARD',
        systemType,
        mode: 'visualizacao',
    };
}
const PREVIEW_BLOCK_CODE = 'PREVIEW_MODE_MUTATION_BLOCKED';
const PREVIEW_BLOCK_MESSAGE = 'Modo visualização: ação bloqueada.';
const AUTHENTICATION_MUTATION_PATHS = new Set([
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/logout',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/auth/reset-password/supabase',
    '/api/auth/session/refresh',
]);
function isNextStockAuthenticationMutation(pathname) {
    return AUTHENTICATION_MUTATION_PATHS.has(pathname);
}
function setNextStockBackendContext(context) {
    const preview = String(context?.systemMode || '').toUpperCase() === 'PREVIEW';
    const systemType = context?.systemType ||
        (String(context?.tenantType || '').toUpperCase() === 'PETSHOP'
            ? 'petshop'
            : 'padrao');
    sessionStorage.setItem('nextstockBackendMode', preview ? 'preview' : 'production');
    sessionStorage.setItem('nextstockSystemType', systemType);
    sessionStorage.setItem('nextstockSelectedSystemType', systemType);
    if (preview) {
        sessionStorage.setItem('nextstockPreviewMode', 'true');
        sessionStorage.setItem('nextstockIsPreview', 'true');
    }
    else {
        sessionStorage.removeItem('nextstockPreviewMode');
        sessionStorage.removeItem('nextstockIsPreview');
    }
    document.documentElement.dataset.systemMode = preview
        ? 'PREVIEW'
        : 'PRODUCTION';
    window.dispatchEvent(new CustomEvent('nextstock:system-context', { detail: context }));
}
function showNextStockPreviewBlocked(message = PREVIEW_BLOCK_MESSAGE) {
    window.dispatchEvent(new CustomEvent('nextstock:preview-blocked', {
        detail: { code: PREVIEW_BLOCK_CODE, message },
    }));
}
Object.assign(window, {
    clearNextStockOperationalCache,
    clearNextStockSessionState,
    clearNextStockSidebarSnapshot,
    isNextStockDemoMode,
    isNextStockProductionMode,
    getNextStockPublicPreviewContext,
    setNextStockBackendContext,
    showNextStockPreviewBlocked,
});
const originalNextStockFetch = window.fetch.bind(window);
const SESSION_REFRESH_TIMEOUT_MS = 11000;
const SESSION_REFRESH_REUSE_MS = 30000;
let nextStockRefreshValidUntil = 0;
let nextStockRefreshPromise = null;
async function refreshNextStockSession(force = false) {
    if (!force && Date.now() < nextStockRefreshValidUntil) {
        window.dispatchEvent(new CustomEvent('nextstock:session-refresh-timing', { detail: { durationMs: 0, status: 204, reused: true } }));
        return new Response(null, { status: 204 });
    }
    if (nextStockRefreshPromise)
        return nextStockRefreshPromise;
    nextStockRefreshPromise = (async () => {
        const started = performance.now();
        let status = 0;
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), SESSION_REFRESH_TIMEOUT_MS);
        try {
            const response = await originalNextStockFetch('/api/auth/session/refresh', {
                method: 'POST',
                credentials: 'include',
                headers: { Accept: 'application/json' },
                signal: controller.signal,
            });
            status = response.status;
            nextStockRefreshValidUntil = response.ok ? Date.now() + SESSION_REFRESH_REUSE_MS : 0;
            if (response.status === 401 && !isNextStockDemoMode()) {
                clearNextStockSessionState();
                if (!window.location.pathname.toLowerCase().endsWith('/index.html')) {
                    window.location.href = '/index.html?auth_error=session_expired';
                }
            }
            return response;
        }
        catch {
            nextStockRefreshValidUntil = 0;
            return null;
        }
        finally {
            window.clearTimeout(timeoutId);
            window.dispatchEvent(new CustomEvent('nextstock:session-refresh-timing', { detail: { durationMs: Math.round(performance.now() - started), status, reused: false } }));
        }
    })();
    try {
        return await nextStockRefreshPromise;
    }
    finally {
        nextStockRefreshPromise = null;
    }
}
window.fetch = async (...args) => {
    const request = args[0];
    const init = args[1];
    const url = typeof request === 'string'
        ? request
        : request instanceof URL
            ? request.href
            : request.url;
    const method = String(init?.method || (request instanceof Request ? request.method : 'GET')).toUpperCase();
    const pathname = new URL(url, window.location.origin).pathname;
    if (pathname.startsWith('/api/auth/') && method !== 'GET')
        nextStockRefreshValidUntil = 0;
    if (isNextStockDemoMode() &&
        pathname.startsWith('/api/') &&
        !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
        !isNextStockAuthenticationMutation(pathname)) {
        showNextStockPreviewBlocked();
        return new Response(JSON.stringify({
            statusCode: 403,
            code: PREVIEW_BLOCK_CODE,
            message: PREVIEW_BLOCK_MESSAGE,
        }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
        });
    }
    const isApiMutation = pathname.startsWith('/api/') &&
        !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
        !isNextStockAuthenticationMutation(pathname);
    if (isApiMutation) {
        const productSequence = pathname === '/api/products' || pathname.startsWith('/api/products/');
        await refreshNextStockSession(!productSequence);
    }
    const publicPreview = isNextStockDemoMode();
    const response = await originalNextStockFetch(...args);
    if (response.status === 401)
        nextStockRefreshValidUntil = 0;
    if (!publicPreview && !isNextStockDemoMode() &&
        response.status === 401 &&
        ['GET', 'HEAD'].includes(method) &&
        pathname.startsWith('/api/') &&
        pathname !== '/api/auth/session/refresh' &&
        !pathname.startsWith('/api/auth/login') &&
        !pathname.startsWith('/api/auth/register')) {
        const refresh = await refreshNextStockSession(true);
        if (refresh?.ok)
            return originalNextStockFetch(...args);
        if (!refresh || refresh.status >= 500) {
            return new Response(JSON.stringify({
                statusCode: 503,
                code: 'SESSION_REFRESH_TEMPORARILY_UNAVAILABLE',
                message: 'Sessão temporariamente indisponível. Tente novamente.',
            }), {
                status: 503,
                headers: { 'Content-Type': 'application/json' },
            });
        }
    }
    if (!publicPreview && !isNextStockDemoMode() &&
        response.status === 402 &&
        !window.location.pathname.toLowerCase().endsWith('/perfil.html')) {
        const body = (await response
            .clone()
            .json()
            .catch(() => null));
        if (body?.code === 'BILLING_ACCESS_REQUIRED') {
            window.location.href = body.redirectTo || '/perfil.html';
        }
    }
    if (response.status === 403) {
        const body = (await response
            .clone()
            .json()
            .catch(() => null));
        if (body?.code === PREVIEW_BLOCK_CODE) {
            showNextStockPreviewBlocked(body.message || PREVIEW_BLOCK_MESSAGE);
        }
    }
    return response;
};
