// @ts-check
// Controlador de la vista independiente en pantalla completa del Centro de Control
// (sistema/centro-control.html). Reutiliza la sesión Admin de Supabase del POS,
// consulta /api/system-status con auto-refresco cada 60s e integra el chat IA.

(function initStandaloneSystemControl() {
    const AUTO_INTERVAL_SEC = 60;
    let autoRefreshOn = true;
    let countdownSec = AUTO_INTERVAL_SEC;
    let countdownTimer = null;
    let latestStatusData = null;
    let isLoadingStatus = false;

    const rootEl = document.getElementById('cc-fs-root');
    const authView = document.getElementById('cc-fs-auth-view');
    const dashView = document.getElementById('cc-fs-dashboard-view');
    const loginForm = document.getElementById('cc-fs-login-form');
    const usernameInput = /** @type {HTMLInputElement | null} */ (document.getElementById('cc-fs-username'));
    const passwordInput = /** @type {HTMLInputElement | null} */ (document.getElementById('cc-fs-password'));
    const authErrorEl = document.getElementById('cc-fs-auth-error');
    const loginSubmitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('cc-fs-login-submit'));
    const refreshBtn = document.getElementById('cc-fs-refresh-btn');
    const autoBtn = document.getElementById('cc-fs-auto-btn');
    const autoLabel = document.getElementById('cc-fs-auto-label');
    const progressBar = document.getElementById('cc-fs-progress-bar');
    const fullscreenBtn = document.getElementById('cc-fs-fullscreen-btn');
    const logoutBtn = document.getElementById('cc-fs-logout-btn');

    const aiDrawer = document.getElementById('cc-fs-ai-drawer');
    const aiBackdrop = document.getElementById('cc-fs-drawer-backdrop');
    const aiToggleBtn = document.getElementById('cc-fs-ai-toggle');
    const aiCloseBtn = document.getElementById('cc-fs-ai-close');
    const aiMessages = document.getElementById('cc-fs-ai-messages');
    const aiForm = document.getElementById('cc-fs-ai-form');
    const aiInput = /** @type {HTMLInputElement | null} */ (document.getElementById('cc-fs-ai-input'));
    const aiSendBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('cc-fs-ai-send'));

    function safeEscape(str) {
        if (typeof escapeHtml === 'function') return escapeHtml(str);
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function formatAiText(rawText) {
        const escaped = safeEscape(rawText || '');
        return escaped
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            .replace(/\n/g, '<br>');
    }

    function showAuth(message) {
        stopAutoTimer();
        setDrawerOpen(false);
        if (typeof window.stopSystemControlClock === 'function') window.stopSystemControlClock();
        if (dashView) dashView.classList.add('hidden');
        if (authView) authView.classList.remove('hidden');
        if (logoutBtn) logoutBtn.classList.add('hidden');
        if (autoBtn) autoBtn.classList.add('hidden');
        if (refreshBtn) refreshBtn.classList.add('hidden');
        if (aiToggleBtn) aiToggleBtn.classList.add('hidden');
        if (authErrorEl) {
            if (message) {
                authErrorEl.textContent = message;
                authErrorEl.classList.remove('hidden');
            } else {
                authErrorEl.textContent = '';
                authErrorEl.classList.add('hidden');
            }
        }
    }

    function showDashboard() {
        if (authView) authView.classList.add('hidden');
        if (dashView) dashView.classList.remove('hidden');
        if (logoutBtn) logoutBtn.classList.remove('hidden');
        if (autoBtn) autoBtn.classList.remove('hidden');
        if (refreshBtn) refreshBtn.classList.remove('hidden');
        if (aiToggleBtn) aiToggleBtn.classList.remove('hidden');
    }

    function setDrawerOpen(open) {
        if (!aiDrawer || !aiBackdrop) return;
        aiDrawer.classList.toggle('open', open);
        aiBackdrop.classList.toggle('open', open);
        aiDrawer.setAttribute('aria-hidden', open ? 'false' : 'true');
        aiBackdrop.setAttribute('aria-hidden', open ? 'false' : 'true');
        if (open && aiInput) {
            setTimeout(() => aiInput.focus(), 180);
        }
    }

    function appendAiBubble(role, htmlContent) {
        if (!aiMessages) return null;
        const wrap = document.createElement('div');
        wrap.className = `cc-fs-msg ${role}`;
        const bubble = document.createElement('div');
        bubble.className = 'cc-fs-msg-bubble';
        bubble.innerHTML = htmlContent;
        wrap.appendChild(bubble);
        aiMessages.appendChild(wrap);
        aiMessages.scrollTop = aiMessages.scrollHeight;
        return bubble;
    }

    function buildTelemetryPrompt(question) {
        const d = latestStatusData || {};
        const sb = d.supabase || {};
        const vc = d.vercel || {};
        const gh = d.github || {};
        const tg = d.telegram || {};
        const negNames = Array.isArray(sb.negativeStock)
            ? sb.negativeStock.map(p => `${p.name} (${p.stock})`).join(', ')
            : 'ninguno';
        const kitchenNames = Array.isArray(sb.pendingKitchen) && sb.pendingKitchen.length
            ? sb.pendingKitchen.join(', ')
            : 'ninguno';

        return [
            'Eres el asistente de operaciones de Casa Lucenzo (panadería venezolana de pastelitos). Responde en español, claro y breve.',
            'Estado real del sistema ahora mismo:',
            `- Versión POS: v${d.version || 'local'} | Entorno Vercel: ${vc.env || 'local'} (${vc.region || 'local'}) | Commit Vercel: ${vc.commitSha || 'n/a'}`,
            `- GitHub main: ${gh.latestSha || 'n/a'} | Sincronizado: ${gh.inSync === true ? 'Sí' : gh.inSync === false ? 'No' : 'N/A'}`,
            `- Supabase: ${sb.ok ? `OK (${sb.latencyMs || 0} ms)` : 'Sin conexión'} | Ventas hoy: $${Number(sb.todaySalesUsd || 0).toFixed(2)} (${sb.todaySalesCount || 0} ops) | Facturas hoy: ${sb.todayInvoicesCount || 0} | Alertas de precio: ${sb.priceAlertsCount || 0}`,
            `- Inventario: ${sb.negativeStockCount || 0} productos en negativo (${negNames}) | ${sb.zeroCostCount || 0} sin costo | Cocina pendiente de conteo: ${kitchenNames}`,
            `- Bot Telegram: ${tg.username || '@CasaLucenzo_Bot'} (${tg.ok ? 'Activo' : 'Revisar'}, ${tg.pendingUpdates || 0} pendientes)`,
            '',
            `Consulta del administrador: ${question}`
        ].join('\n');
    }

    async function getActiveAccessToken() {
        if (!window.SupabaseManager) return null;
        try {
            if (typeof window.SupabaseManager.getCurrentSession === 'function') {
                const session = await window.SupabaseManager.getCurrentSession();
                if (session?.access_token) return session.access_token;
            }
            if (typeof window.SupabaseManager.getClient === 'function') {
                const client = window.SupabaseManager.getClient();
                if (client?.auth?.getSession) {
                    const { data } = await client.auth.getSession();
                    return data?.session?.access_token || null;
                }
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    async function askAiInDrawer(question) {
        const trimmed = (question || '').trim();
        if (!trimmed) return;
        setDrawerOpen(true);
        appendAiBubble('user', safeEscape(trimmed));
        const pendingBubble = appendAiBubble('bot', '<em><i class="fa-solid fa-sparkles"></i> Analizando telemetría en vivo…</em>');

        if (aiSendBtn) aiSendBtn.disabled = true;
        try {
            const token = await getActiveAccessToken();
            if (!token) {
                pendingBubble.innerHTML = 'Necesitas una sesión activa de Administrador para consultar al Asistente IA en vivo.';
                return;
            }
            const resp = await fetch('/api/gemini', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ prompt: buildTelemetryPrompt(trimmed) })
            });
            const json = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                let errMsg = json.error || 'error del servidor';
                if (typeof errMsg === 'string' && errMsg.trim().startsWith('{')) {
                    try {
                        const nested = JSON.parse(errMsg);
                        errMsg = nested?.error?.message || errMsg;
                    } catch (e) {}
                }
                pendingBubble.innerHTML = resp.status === 503
                    ? '⏳ Gemini tiene un pico temporal de demanda. Intenta de nuevo en unos segundos.'
                    : `No se pudo consultar a Gemini (${resp.status}): ${safeEscape(errMsg)}`;
                return;
            }
            pendingBubble.innerHTML = formatAiText(json.text || 'Sin respuesta del asistente.');
        } catch (e) {
            pendingBubble.innerHTML = `Error de red al consultar IA: ${safeEscape(e.message)}`;
        } finally {
            if (aiSendBtn) aiSendBtn.disabled = false;
            if (aiMessages) aiMessages.scrollTop = aiMessages.scrollHeight;
        }
    }

    function updateProgressUi() {
        if (autoLabel) {
            autoLabel.textContent = autoRefreshOn ? `Auto ${countdownSec}s` : 'Auto pausado';
        }
        if (autoBtn) {
            autoBtn.classList.toggle('active', autoRefreshOn);
        }
        if (progressBar) {
            const pct = autoRefreshOn ? Math.max(0, Math.min(100, (countdownSec / AUTO_INTERVAL_SEC) * 100)) : 0;
            progressBar.style.width = `${pct}%`;
        }
    }

    function stopAutoTimer() {
        if (countdownTimer) {
            clearInterval(countdownTimer);
            countdownTimer = null;
        }
    }

    function startAutoTimer() {
        stopAutoTimer();
        countdownSec = AUTO_INTERVAL_SEC;
        updateProgressUi();
        countdownTimer = setInterval(() => {
            if (!autoRefreshOn) return;
            countdownSec -= 1;
            if (countdownSec <= 0) {
                countdownSec = AUTO_INTERVAL_SEC;
                loadStatus({ silent: true });
            }
            updateProgressUi();
        }, 1000);
    }

    function buildLocalDemoStatus() {
        const appVer = '__APP_VERSION__';
        return {
            ok: true,
            localFallback: true,
            version: appVer === '__APP_' + 'VERSION__' ? 'local' : appVer,
            checkedAt: new Date().toISOString(),
            supabase: {
                ok: false,
                configured: false,
                latencyMs: 0,
                todaySalesCount: 0,
                todaySalesUsd: 0,
                todayInvoicesCount: 0,
                priceAlertsCount: 0,
                negativeStockCount: 0,
                negativeStock: [],
                zeroCostCount: 0,
                pendingKitchenCount: 0,
                pendingKitchen: []
            },
            vercel: { ok: true, env: 'local', region: 'local', branch: 'main', commitSha: null },
            github: { ok: false, repo: 'casaluccenzo/casa-luccenzo', branch: 'main', latestSha: null, inSync: null },
            telegram: { ok: false, configured: false, username: '@CasaLucenzo_Bot' },
            flags: {}
        };
    }

    async function loadStatus(opts = {}) {
        if (isLoadingStatus || !rootEl) return;
        isLoadingStatus = true;
        if (refreshBtn) refreshBtn.classList.add('spinning');
        if (!opts.silent && typeof window.renderSystemControlLoading === 'function') {
            window.renderSystemControlLoading(rootEl);
        }

        try {
            const isTestMode = window.location.search.includes('test=true');
            const token = opts.token || await getActiveAccessToken();

            if (!token) {
                if (isTestMode) {
                    latestStatusData = buildLocalDemoStatus();
                    showDashboard();
                    if (typeof window.renderSystemControlPanel === 'function') {
                        window.renderSystemControlPanel(rootEl, latestStatusData, { onAskAgent: askAiInDrawer });
                    }
                    startAutoTimer();
                    return;
                }
                showAuth('');
                return;
            }

            const resp = await fetch('/api/system-status', {
                method: 'GET',
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (resp.status === 401 || resp.status === 403) {
                showAuth('Tu sesión actual no tiene permisos de Administrador o expiró. Inicia sesión con una cuenta Admin.');
                return;
            }

            if (!resp.ok) {
                throw new Error(`HTTP ${resp.status}`);
            }

            const data = await resp.json();
            latestStatusData = data;
            showDashboard();
            if (typeof window.renderSystemControlPanel === 'function') {
                window.renderSystemControlPanel(rootEl, data, { onAskAgent: askAiInDrawer });
            }
            countdownSec = AUTO_INTERVAL_SEC;
            if (!countdownTimer) startAutoTimer();
            updateProgressUi();
        } catch (e) {
            console.warn('Centro de Control pantalla completa:', e.message);
            if (!latestStatusData) {
                latestStatusData = buildLocalDemoStatus();
                showDashboard();
                if (typeof window.renderSystemControlPanel === 'function') {
                    window.renderSystemControlPanel(rootEl, latestStatusData, { onAskAgent: askAiInDrawer });
                }
            }
            if (!countdownTimer) startAutoTimer();
        } finally {
            isLoadingStatus = false;
            if (refreshBtn) refreshBtn.classList.remove('spinning');
        }
    }

    // Eventos UI
    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => {
            countdownSec = AUTO_INTERVAL_SEC;
            updateProgressUi();
            loadStatus({ silent: false });
        });
    }

    if (autoBtn) {
        autoBtn.addEventListener('click', () => {
            autoRefreshOn = !autoRefreshOn;
            if (autoRefreshOn && !countdownTimer) startAutoTimer();
            updateProgressUi();
        });
    }

    if (fullscreenBtn) {
        fullscreenBtn.addEventListener('click', () => {
            try {
                if (!document.fullscreenElement) {
                    if (document.documentElement.requestFullscreen) {
                        document.documentElement.requestFullscreen();
                    }
                } else if (document.exitFullscreen) {
                    document.exitFullscreen();
                }
            } catch (e) {
                console.warn('Fullscreen no disponible:', e.message);
            }
        });
        document.addEventListener('fullscreenchange', () => {
            const icon = fullscreenBtn.querySelector('i');
            if (!icon) return;
            icon.className = document.fullscreenElement ? 'fa-solid fa-compress' : 'fa-solid fa-expand';
        });
    }

    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            if (window.SupabaseManager && typeof window.SupabaseManager.signOutUser === 'function') {
                await window.SupabaseManager.signOutUser();
            }
            latestStatusData = null;
            showAuth('');
        });
    }

    if (aiToggleBtn) aiToggleBtn.addEventListener('click', () => setDrawerOpen(!aiDrawer.classList.contains('open')));
    if (aiCloseBtn) aiCloseBtn.addEventListener('click', () => setDrawerOpen(false));
    if (aiBackdrop) aiBackdrop.addEventListener('click', () => setDrawerOpen(false));

    if (aiForm) {
        aiForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const q = aiInput ? aiInput.value : '';
            if (aiInput) aiInput.value = '';
            askAiInDrawer(q);
        });
    }

    if (loginForm) {
        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!window.SupabaseManager || typeof window.SupabaseManager.signInUser !== 'function') {
                showAuth('Supabase no está disponible en este entorno.');
                return;
            }
            if (loginSubmitBtn) {
                loginSubmitBtn.disabled = true;
                loginSubmitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Verificando…';
            }
            if (authErrorEl) authErrorEl.classList.add('hidden');
            try {
                const { session, profile, error } = await window.SupabaseManager.signInUser(
                    usernameInput ? usernameInput.value : '',
                    passwordInput ? passwordInput.value : ''
                );
                if (error) {
                    showAuth('Usuario o contraseña incorrectos.');
                    return;
                }
                if (profile && profile.role !== 'admin') {
                    await window.SupabaseManager.signOutUser();
                    showAuth('Acceso restringido: solo cuentas con rol Administrador pueden ver el Centro de Control.');
                    return;
                }
                if (passwordInput) passwordInput.value = '';
                await loadStatus({ silent: false, token: session?.access_token || null });
            } finally {
                if (loginSubmitBtn) {
                    loginSubmitBtn.disabled = false;
                    loginSubmitBtn.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i> Entrar al Centro de Control';
                }
            }
        });
    }

    // Arranque
    if (window.SupabaseManager && typeof window.SupabaseManager.init === 'function') {
        window.SupabaseManager.init();
    }
    loadStatus({ silent: false });
})();
