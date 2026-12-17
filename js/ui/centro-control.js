// Centro de Control del Sistema (solo Admin): estado en vivo de Supabase,
// Vercel, GitHub, Telegram y asistencia IA integrada con mapa SVG animado.
//
// Script clásico (no módulo ES): comparte el ámbito global con js/app/ y js/ui/.
// Su orden vive en sistema/index.html y sw.js (verificado por tests/script-order.test.js).

let systemControlClockTimer = null;
let systemControlSelectedNode = 'vercel';
let systemControlStockCat = 'all';

function stopSystemControlClock() {
    if (systemControlClockTimer) {
        clearInterval(systemControlClockTimer);
        systemControlClockTimer = null;
    }
}

function getCaracasClockParts() {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/Caracas',
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        }).formatToParts(new Date());
        const pick = (t) => Number((parts.find(p => p.type === t) || {}).value || 0);
        return { h: pick('hour') % 24, m: pick('minute'), s: pick('second') };
    } catch (e) {
        const d = new Date();
        return { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds() };
    }
}

function renderSystemControlLoading(container) {
    if (!container) return;
    stopSystemControlClock();
    container.innerHTML = `
        <div class="cc-loading">
            <div class="cc-spinner"></div>
            <div class="cc-loading-title">Consultando estado en vivo…</div>
            <div class="cc-loading-sub">Verificando Supabase, Vercel, GitHub y @CasaLucenzo_Bot</div>
        </div>
    `;
}

function buildSystemServiceNodes(data) {
    const sb = data.supabase || {};
    const vc = data.vercel || {};
    const gh = data.github || {};
    const tg = data.telegram || {};
    const flags = data.flags || {};

    const syncText = gh.inSync === true
        ? 'Sincronizado con Vercel'
        : gh.inSync === false
            ? 'Hay commits más nuevos en main'
            : (gh.ok ? 'Rama main consultada' : 'Sin consulta en vivo');

    return [
        {
            id: 'github',
            name: 'GitHub',
            ok: gh.ok !== false,
            badge: gh.inSync === false ? 'Desfasado' : (gh.ok ? 'Al día' : 'Local'),
            metric: gh.latestSha ? `main · ${gh.latestSha}` : 'casaluccenzo',
            summary: gh.repo || 'casaluccenzo/casa-luccenzo',
            rows: [
                ['Rama principal', gh.branch || 'main'],
                ['Último commit', gh.latestSha ? `${gh.latestSha}${gh.latestMessage ? ' — ' + gh.latestMessage : ''}` : 'Modo local'],
                ['Sincronía con Vercel', syncText],
                ['Repositorio', gh.repo || 'casaluccenzo/casa-luccenzo']
            ]
        },
        {
            id: 'vercel',
            name: 'Vercel · POS',
            ok: vc.ok !== false,
            badge: vc.env === 'local' ? 'Local' : 'READY',
            metric: `v${data.version || '—'} · ${vc.env === 'production' ? 'prod' : (vc.env || 'prod')}`,
            summary: `Región ${vc.region || 'iad1'} · Rama ${vc.branch || 'main'}`,
            rows: [
                ['Versión activa', `v${data.version || '—'}`],
                ['Entorno / Región', `${vc.env || 'production'} · ${vc.region || 'iad1'}`],
                ['Commit desplegado', vc.commitSha ? `${vc.commitSha}${vc.commitMessage ? ' — ' + vc.commitMessage : ''}` : 'Ejecución local'],
                ['Crons configurados', `${(vc.crons || []).length} tareas programadas`]
            ]
        },
        {
            id: 'supabase',
            name: 'Supabase',
            ok: Boolean(sb.ok),
            badge: sb.ok ? `${sb.latencyMs || 0} ms` : (sb.configured === false ? 'Local' : 'Revisar'),
            metric: sb.ok ? `${sb.todaySalesCount || 0} ventas hoy` : (sb.error || 'Sin conexión'),
            summary: sb.ok ? `Base saludable · Fecha ${sb.todayDate || 'hoy'}` : 'Modo local o sin acceso',
            rows: [
                ['Ventas hoy (Caracas)', sb.ok ? `$${Number(sb.todaySalesUsd || 0).toFixed(2)} (${sb.todaySalesCount || 0} ops)` : '—'],
                ['Facturas emitidas hoy', sb.ok ? String(sb.todayInvoicesCount || 0) : '—'],
                ['Stock negativo / Costo 0', sb.ok ? `${sb.negativeStockCount || 0} en negativo · ${sb.zeroCostCount || 0} con costo $0` : '—'],
                ['Alertas de precio', sb.ok ? `${sb.priceAlertsCount || 0} alertas` : '—']
            ]
        },
        {
            id: 'telegram',
            name: 'Telegram Bot',
            ok: Boolean(tg.ok),
            badge: tg.ok ? 'Activo' : (tg.configured ? 'Revisar' : 'Apagado'),
            metric: tg.username || '@CasaLucenzo_Bot',
            summary: tg.webhookUrl || 'Webhook sin configurar',
            rows: [
                ['Bot', tg.username ? `${tg.username} (${tg.botName || 'Bot'})` : 'Sin token en entorno'],
                ['Webhook', tg.webhookUrl || 'No configurado'],
                ['Pendientes / Errores', `${tg.pendingUpdates || 0} pendientes · ${tg.lastError || '0 errores'}`],
                ['Alertas activas', `Pedidos: ${flags.pedidosOnlineEnabled ? 'ON' : 'OFF'} · Resumen 9pm: ${flags.salesMonitorEnabled ? 'ON' : 'OFF'}`]
            ]
        },
        {
            id: 'assistant',
            name: 'Asistencia IA',
            ok: true,
            badge: flags.geminiConfigured ? 'Gemini + AGY' : 'Activo',
            metric: 'Agente + Antigravity',
            summary: 'Agente Lucenzo IA integrado + Antigravity Remote Control',
            rows: [
                ['Agente IA en POS', flags.geminiConfigured ? 'Gemini configurado en servidor' : 'Modo local/offline disponible'],
                ['Asistencia remota', 'Antigravity Remote Control (antigravity.google.com)'],
                ['Seguridad', 'Acceso exclusivo para perfil Administrador (JWT verificado)'],
                ['Protección producción', 'Consultas solo lectura; cambios siempre por rama y PR']
            ]
        }
    ];
}

function renderSystemControlPanel(container, data, callbacks = {}) {
    if (!container) return;
    stopSystemControlClock();

    const status = data || {};
    const sb = status.supabase || {};
    const vc = status.vercel || {};
    const gh = status.github || {};
    const tg = status.telegram || {};
    const flags = status.flags || {};
    const crons = Array.isArray(vc.crons) && vc.crons.length ? vc.crons : [
        { path: '/api/cierre-pdf', hour: 0, minute: 15, scheduleVe: '12:15 am VE', label: 'PDF de cierre nocturno' },
        { path: '/api/daily-restock', hour: 2, minute: 0, scheduleVe: '2:00 am VE', label: 'Cierre de caja olvidada' },
        { path: '/api/keepalive', hour: 4, minute: 0, scheduleVe: '4:00 am VE', label: 'Keepalive Supabase' },
        { path: '/api/sales-monitor', hour: 21, minute: 0, scheduleVe: '9:00 pm VE', label: 'Resumen diario Telegram' }
    ];

    const nodes = buildSystemServiceNodes(status);
    if (!nodes.some(n => n.id === systemControlSelectedNode)) {
        systemControlSelectedNode = 'vercel';
    }

    const overallOk = status.ok !== false;
    const isLocalFallback = Boolean(status.localFallback);
    const checkedLabel = status.checkedAt
        ? new Date(status.checkedAt).toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Caracas' })
        : 'ahora';

    const flagChips = [
        ['Gemini IA', flags.geminiConfigured],
        ['Bot Telegram', flags.telegramEnabled],
        ['Pedidos Online', flags.pedidosOnlineEnabled],
        ['Resumen 9pm', flags.salesMonitorEnabled],
        ['Crons', flags.cronSecretConfigured],
        ['Sentry', flags.sentryConfigured]
    ];

    const negList = Array.isArray(sb.negativeStock) ? sb.negativeStock : [];
    const kitchenPending = Array.isArray(sb.pendingKitchen) ? sb.pendingKitchen : [];

    container.innerHTML = `
        <div class="cc-wrap cc-fade-in">
            <!-- Hero status banner -->
            <div class="cc-hero">
                <div class="cc-hero-left">
                    <div class="cc-hero-badges">
                        <span class="cc-status-pill ${overallOk ? 'ok' : 'warn'}">
                            <span class="cc-pulse-dot"><span></span></span>
                            ${isLocalFallback ? 'Modo Local (sin backend Vercel)' : (overallOk ? 'Todos los sistemas en línea' : 'Requiere atención')}
                        </span>
                        <span class="cc-ver-tag">v${escapeHtml(status.version || '1.0')}</span>
                        <span id="cc-live-clock" class="cc-clock-tag">Caracas · --:--:--</span>
                    </div>
                    <p class="cc-hero-sub">Último chequeo: <strong>${escapeHtml(checkedLabel)} VE</strong> · Integración en vivo de GitHub, Vercel, Supabase, Telegram y Asistencia IA.</p>
                </div>
                <div class="cc-hero-flags">
                    ${flagChips.map(([label, on]) => `
                        <span class="cc-flag-chip ${on ? 'on' : 'off'}">
                            <i class="fa-solid ${on ? 'fa-circle-check' : 'fa-circle-minus'}"></i> ${escapeHtml(label)}
                        </span>
                    `).join('')}
                </div>
            </div>

            <!-- 4 KPI Cards -->
            <div class="cc-kpi-grid">
                <div class="cc-kpi-card">
                    <div class="cc-kpi-top">
                        <span>Supabase</span>
                        <span class="cc-dot ${sb.ok ? 'ok' : 'warn'}"></span>
                    </div>
                    <div class="cc-kpi-val">${sb.ok ? `${Number(sb.latencyMs || 0)} ms` : 'Local'}</div>
                    <div class="cc-kpi-meta">${sb.ok ? `$${Number(sb.todaySalesUsd || 0).toFixed(2)} hoy · ${sb.todayInvoicesCount || 0} facturas` : 'Sin consulta remota'}</div>
                </div>
                <div class="cc-kpi-card">
                    <div class="cc-kpi-top">
                        <span>Vercel &amp; GitHub</span>
                        <span class="cc-dot ${gh.inSync === false ? 'warn' : 'ok'}"></span>
                    </div>
                    <div class="cc-kpi-val">${escapeHtml(vc.commitSha || gh.latestSha || 'local')}</div>
                    <div class="cc-kpi-meta">${gh.inSync === true ? 'Sincronizado con main' : gh.inSync === false ? `main en ${escapeHtml(gh.latestSha || '')}` : escapeHtml(vc.env || 'local')}</div>
                </div>
                <div class="cc-kpi-card">
                    <div class="cc-kpi-top">
                        <span>Telegram Bot</span>
                        <span class="cc-dot ${tg.ok ? 'ok' : 'warn'}"></span>
                    </div>
                    <div class="cc-kpi-val cc-kpi-val-sm">${escapeHtml(tg.username || '@CasaLucenzo_Bot')}</div>
                    <div class="cc-kpi-meta">${tg.ok ? 'Webhook activo · 0 errores' : (tg.lastError ? escapeHtml(tg.lastError) : 'Sin verificación remota')}</div>
                </div>
                <div class="cc-kpi-card">
                    <div class="cc-kpi-top">
                        <span>Próximo Cron</span>
                        <span class="cc-dot gold"></span>
                    </div>
                    <div id="cc-next-cron-time" class="cc-kpi-val">--:--</div>
                    <div id="cc-next-cron-name" class="cc-kpi-meta">Calculando horario VE…</div>
                </div>
            </div>

            <!-- Animated Architecture Map -->
            <div class="cc-section-card">
                <div class="cc-section-head">
                    <div>
                        <h4 class="cc-section-title"><i class="fa-solid fa-diagram-project"></i> Mapa en Vivo del Ecosistema</h4>
                        <p class="cc-section-sub">Toca cualquier nodo para inspeccionar su conexión y métricas reales.</p>
                    </div>
                </div>

                <div class="cc-svg-scroll">
                    <svg viewBox="0 0 920 290" class="cc-topo-svg" role="img" aria-label="Mapa animado de servicios de Casa Lucenzo">
                        <defs>
                            <filter id="ccGlow" x="-40%" y="-40%" width="180%" height="180%">
                                <feGaussianBlur stdDeviation="3" result="b"></feGaussianBlur>
                                <feMerge>
                                    <feMergeNode in="b"></feMergeNode>
                                    <feMergeNode in="SourceGraphic"></feMergeNode>
                                </feMerge>
                            </filter>
                            <linearGradient id="ccNodeBg" x1="0" y1="0" x2="1" y2="1">
                                <stop offset="0%" stop-color="#13223b"></stop>
                                <stop offset="100%" stop-color="#0b1526"></stop>
                            </linearGradient>
                            <linearGradient id="ccHubBg" x1="0" y1="0" x2="1" y2="1">
                                <stop offset="0%" stop-color="#1a2944"></stop>
                                <stop offset="100%" stop-color="#0d182c"></stop>
                            </linearGradient>
                        </defs>

                        <path id="cc-p-gh-vc" d="M 256 66 C 300 66, 300 132, 340 132" class="cc-flow-path cc-flow-gold"></path>
                        <path id="cc-p-ai-vc" d="M 256 224 C 300 224, 300 158, 340 158" class="cc-flow-path cc-flow-gold"></path>
                        <path id="cc-p-ai-gh" d="M 140 186 L 140 104" class="cc-flow-path cc-flow-muted slow"></path>
                        <path id="cc-p-vc-sb" d="M 580 132 C 620 132, 620 66, 664 66" class="cc-flow-path cc-flow-green"></path>
                        <path id="cc-p-vc-tg" d="M 580 158 C 620 158, 620 224, 664 224" class="cc-flow-path cc-flow-sky slow"></path>
                        <path id="cc-p-sb-tg" d="M 780 104 L 780 186" class="cc-flow-path cc-flow-muted slow"></path>

                        <circle r="4.2" class="cc-packet-gold" filter="url(#ccGlow)">
                            <animateMotion dur="2.5s" repeatCount="indefinite"><mpath href="#cc-p-gh-vc"></mpath></animateMotion>
                        </circle>
                        <circle r="4.2" class="cc-packet-gold" filter="url(#ccGlow)">
                            <animateMotion dur="2.7s" repeatCount="indefinite"><mpath href="#cc-p-ai-vc"></mpath></animateMotion>
                        </circle>
                        <circle r="4.2" class="cc-packet-green" filter="url(#ccGlow)">
                            <animateMotion dur="2.1s" repeatCount="indefinite"><mpath href="#cc-p-vc-sb"></mpath></animateMotion>
                        </circle>
                        <circle r="4" class="cc-packet-sky" filter="url(#ccGlow)">
                            <animateMotion dur="2.9s" repeatCount="indefinite"><mpath href="#cc-p-vc-tg"></mpath></animateMotion>
                        </circle>
                        <circle r="3.4" class="cc-packet-green" filter="url(#ccGlow)">
                            <animateMotion dur="3.4s" repeatCount="indefinite"><mpath href="#cc-p-sb-tg"></mpath></animateMotion>
                        </circle>

                        ${renderSvgNode('github', 24, 28, 232, 76, nodes)}
                        ${renderSvgNode('assistant', 24, 186, 232, 76, nodes)}
                        ${renderSvgNode('vercel', 340, 102, 240, 86, nodes, true)}
                        ${renderSvgNode('supabase', 664, 28, 232, 76, nodes)}
                        ${renderSvgNode('telegram', 664, 186, 232, 76, nodes)}
                    </svg>
                </div>

                <div class="cc-node-pills" id="cc-node-pills"></div>
                <div class="cc-inspector" id="cc-node-inspector"></div>
            </div>

            <!-- Two-column lower grid: Operational Health + AI Assistance -->
            <div class="cc-two-col">
                <!-- Operational Health -->
                <div class="cc-section-card">
                    <div class="cc-section-head">
                        <div>
                            <h4 class="cc-section-title"><i class="fa-solid fa-boxes-stacked"></i> Salud de Inventario y Cocina</h4>
                            <p class="cc-section-sub">
                                <strong>${negList.length}</strong> en negativo ·
                                <strong>${Number(sb.zeroCostCount || 0)}</strong> sin costo ·
                                <strong>${kitchenPending.length}</strong> insumos «Sin contar»
                            </p>
                        </div>
                    </div>
                    <div class="cc-cat-filters" id="cc-stock-filters"></div>
                    <div class="cc-stock-list" id="cc-stock-list"></div>
                    ${kitchenPending.length ? `
                        <div class="cc-kitchen-note">
                            <i class="fa-solid fa-utensils"></i>
                            <span><strong>Cocina pendiente de pesaje:</strong> ${escapeHtml(kitchenPending.join(', '))}</span>
                        </div>
                    ` : ''}
                </div>

                <!-- Integrated AI Assistance & Crons -->
                <div class="cc-section-card">
                    <div class="cc-section-head">
                        <div>
                            <h4 class="cc-section-title"><i class="fa-solid fa-robot"></i> Asistencia IA Integrada</h4>
                            <p class="cc-section-sub">Consulta al Agente Lucenzo IA con un toque o abre tu sesión remota de Antigravity.</p>
                        </div>
                    </div>

                    <div class="cc-ai-actions">
                        <button type="button" class="cc-ai-btn primary" data-agent-prompt="Hazme un resumen de ventas de hoy y dime qué productos tienen bajo stock o negativo para atender primero.">
                            <i class="fa-solid fa-wand-magic-sparkles"></i>
                            <span>Diagnóstico IA del día</span>
                        </button>
                        <button type="button" class="cc-ai-btn" data-agent-prompt="¿Qué productos tienen poco stock o negativo?">
                            <i class="fa-solid fa-triangle-exclamation"></i>
                            <span>Revisar faltantes con IA</span>
                        </button>
                        <button type="button" class="cc-ai-btn" data-agent-prompt="¿Cuál es el producto más vendido hoy?">
                            <i class="fa-solid fa-trophy"></i>
                            <span>Top ventas con IA</span>
                        </button>
                        <a href="https://antigravity.google.com" target="_blank" rel="noopener" class="cc-ai-btn agy">
                            <i class="fa-solid fa-satellite-dish"></i>
                            <span>Abrir Antigravity Remote Control</span>
                        </a>
                    </div>

                    <div class="cc-crons-box">
                        <div class="cc-crons-title"><i class="fa-solid fa-clock"></i> Tareas Automáticas (Crons)</div>
                        <div class="cc-crons-list" id="cc-crons-list"></div>
                    </div>
                </div>
            </div>
        </div>
    `;

    // Wire interactive node selection
    function updateNodeInspector() {
        const cur = nodes.find(n => n.id === systemControlSelectedNode) || nodes[0];
        container.querySelectorAll('.cc-svg-node').forEach(g => {
            g.classList.toggle('active', g.getAttribute('data-node') === cur.id);
        });

        const pills = container.querySelector('#cc-node-pills');
        if (pills) {
            pills.innerHTML = nodes.map(n => `
                <button type="button" class="cc-pill ${n.id === cur.id ? 'active' : ''}" data-node="${escapeHtml(n.id)}">
                    <span class="cc-dot ${n.ok ? 'ok' : 'warn'}"></span>
                    <span>${escapeHtml(n.name)}</span>
                </button>
            `).join('');
            pills.querySelectorAll('button').forEach(btn => {
                btn.addEventListener('click', () => {
                    systemControlSelectedNode = btn.getAttribute('data-node');
                    updateNodeInspector();
                });
            });
        }

        const inspector = container.querySelector('#cc-node-inspector');
        if (inspector) {
            inspector.innerHTML = `
                <div class="cc-inspector-head">
                    <strong>${escapeHtml(cur.name)}</strong>
                    <span class="cc-inspector-summary">${escapeHtml(cur.summary)}</span>
                </div>
                <div class="cc-inspector-grid">
                    ${cur.rows.map(([k, v]) => `
                        <div class="cc-inspector-item">
                            <span class="cc-inspector-k">${escapeHtml(k)}</span>
                            <span class="cc-inspector-v">${escapeHtml(v)}</span>
                        </div>
                    `).join('')}
                </div>
            `;
        }
    }

    container.querySelectorAll('.cc-svg-node').forEach(g => {
        g.addEventListener('click', () => {
            systemControlSelectedNode = g.getAttribute('data-node');
            updateNodeInspector();
        });
    });
    updateNodeInspector();

    // Wire negative stock filter
    function updateStockList() {
        const filters = container.querySelector('#cc-stock-filters');
        const list = container.querySelector('#cc-stock-list');
        if (!filters || !list) return;

        const cats = [
            ['all', `Todos (${negList.length})`],
            ['bebidas', `Bebidas (${negList.filter(p => p.category === 'bebidas').length})`],
            ['pastelitos', `Pastelitos (${negList.filter(p => p.category === 'pastelitos').length})`],
            ['otros', `Otros (${negList.filter(p => p.category !== 'bebidas' && p.category !== 'pastelitos').length})`]
        ];
        filters.innerHTML = cats.map(([key, label]) => `
            <button type="button" class="cc-cat-btn ${systemControlStockCat === key ? 'active' : ''}" data-cat="${key}">${escapeHtml(label)}</button>
        `).join('');
        filters.querySelectorAll('button').forEach(btn => {
            btn.addEventListener('click', () => {
                systemControlStockCat = btn.getAttribute('data-cat');
                updateStockList();
            });
        });

        const visible = negList.filter(p => {
            if (systemControlStockCat === 'all') return true;
            if (systemControlStockCat === 'otros') return p.category !== 'bebidas' && p.category !== 'pastelitos';
            return p.category === systemControlStockCat;
        });

        if (visible.length === 0) {
            list.innerHTML = `<div class="cc-empty-ok"><i class="fa-solid fa-circle-check"></i> Sin productos en negativo en esta categoría.</div>`;
            return;
        }

        list.innerHTML = visible.map(p => `
            <div class="cc-stock-row">
                <div class="cc-stock-info">
                    <span class="cc-stock-name">${escapeHtml(p.name)}</span>
                    <span class="cc-stock-meta">${escapeHtml(p.category)}${p.hasCost ? '' : ' · sin costo'}</span>
                </div>
                <span class="cc-stock-num">${Number(p.stock)}</span>
            </div>
        `).join('');
    }
    updateStockList();

    // Wire AI quick prompts
    container.querySelectorAll('[data-agent-prompt]').forEach(btn => {
        btn.addEventListener('click', () => {
            const prompt = btn.getAttribute('data-agent-prompt');
            if (callbacks && typeof callbacks.onAskAgent === 'function') {
                callbacks.onAskAgent(prompt);
            }
        });
    });

    // Live Caracas clock + next cron countdown
    function tickClock() {
        const clockEl = container.querySelector('#cc-live-clock');
        const nextTimeEl = container.querySelector('#cc-next-cron-time');
        const nextNameEl = container.querySelector('#cc-next-cron-name');
        const cronsEl = container.querySelector('#cc-crons-list');
        if (!clockEl) {
            stopSystemControlClock();
            return;
        }
        const { h, m, s } = getCaracasClockParts();
        const pad = n => String(n).padStart(2, '0');
        clockEl.textContent = `Caracas · ${pad(h)}:${pad(m)}:${pad(s)}`;

        const nowSec = h * 3600 + m * 60 + s;
        let best = null;
        crons.forEach(c => {
            let diff = (Number(c.hour) * 3600 + Number(c.minute) * 60) - nowSec;
            if (diff <= 0) diff += 86400;
            if (!best || diff < best.diff) best = { ...c, diff };
        });

        if (best && nextTimeEl && nextNameEl) {
            const rh = Math.floor(best.diff / 3600);
            const rm = Math.floor((best.diff % 3600) / 60);
            const rs = best.diff % 60;
            nextTimeEl.textContent = `${pad(rh)}h ${pad(rm)}m ${pad(rs)}s`;
            nextNameEl.textContent = `${best.label} (${best.scheduleVe})`;
        }

        if (cronsEl && !cronsEl.dataset.rendered) {
            cronsEl.dataset.rendered = '1';
            cronsEl.innerHTML = crons.map(c => `
                <div class="cc-cron-item ${best && c.path === best.path ? 'next' : ''}">
                    <span class="cc-cron-path">${escapeHtml(c.label)}</span>
                    <span class="cc-cron-time">${escapeHtml(c.scheduleVe)}</span>
                </div>
            `).join('');
        }
    }
    tickClock();
    systemControlClockTimer = setInterval(tickClock, 1000);
}

function renderSvgBrandLogo(id) {
    // Logos vectoriales limpios de 24x24 para cada servicio del ecosistema.
    switch (id) {
        case 'github':
            return {
                bg: '#161e2e',
                stroke: 'rgba(226, 232, 240, 0.25)',
                svg: '<path fill="#f8fafc" d="M12 2C6.48 2 2 6.59 2 12.25c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.35 1.12 2.92.86.09-.67.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05A9.35 9.35 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.02 10.02 0 0 0 22 12.25C22 6.59 17.52 2 12 2z"/>'
            };
        case 'vercel':
            return {
                bg: '#1c180d',
                stroke: 'rgba(201, 162, 74, 0.55)',
                svg: '<polygon fill="#f8fafc" points="12,3.5 21.5,19.8 2.5,19.8"/>'
            };
        case 'supabase':
            return {
                bg: '#09251c',
                stroke: 'rgba(62, 207, 142, 0.45)',
                svg: '<path fill="#249361" d="M13.3 21.3c-.6.7-1.8.3-1.8-.6v-7.4h7.4c1.3 0 2 1.5 1.1 2.5l-6.7 5.5z"/><path fill="#3ECF8E" d="M10.7 2.7c.6-.7 1.8-.3 1.8.6v7.4H5.1c-1.3 0-2-1.5-1.1-2.5l6.7-5.5z"/>'
            };
        case 'telegram':
            return {
                bg: '#0a2236',
                stroke: 'rgba(56, 189, 248, 0.45)',
                svg: '<path fill="#38bdf8" d="M21.4 4.3 3.2 11.4c-1.2.5-1.2 1.2-.2 1.5l4.7 1.5 10.8-6.8c.5-.3 1-.1.6.2l-8.8 8-.3 4.8c.5 0 .7-.2 1-.5l2.4-2.3 4.9 3.6c.9.5 1.5.2 1.8-.8l3.2-15.1c.3-1.3-.5-1.9-1.9-1.2z"/>'
            };
        default:
            return {
                bg: '#221a0b',
                stroke: 'rgba(201, 162, 74, 0.55)',
                svg: '<path fill="#f5d061" d="M12 2.2c.6 4.7 2.9 7 7.6 7.6-4.7.6-7 2.9-7.6 7.6-.6-4.7-2.9-7-7.6-7.6 4.7-.6 7-2.9 7.6-7.6z"/><path fill="#34d399" d="M18.6 15.2c.3 1.8 1.2 2.7 3 3-1.8.3-2.7 1.2-3 3-.3-1.8-1.2-2.7-3-3 1.8-.3 2.7-1.2 3-3z"/>'
            };
    }
}

function truncateSvgMetric(str, maxLen = 21) {
    const s = String(str || '');
    return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function renderSvgNode(id, x, y, w, h, nodes, isHub = false) {
    const n = nodes.find(item => item.id === id) || { name: id, metric: '', ok: true };
    const dotClass = n.ok ? 'cc-svg-dot-ok' : 'cc-svg-dot-warn';
    const logo = renderSvgBrandLogo(id);
    const badgeSize = isHub ? 44 : 40;
    const badgeY = Math.round((h - badgeSize) / 2);
    const logoScale = (badgeSize - 16) / 24;
    const logoOffset = Math.round((badgeSize - 24 * logoScale) / 2);
    const textX = 14 + badgeSize + 12;
    const titleY = Math.round(h / 2) - 4;
    const metricY = Math.round(h / 2) + 15;
    const dotX = w - 16;
    const dotY = 17;

    return `
        <g class="cc-svg-node ${isHub ? 'hub' : ''}" data-node="${escapeHtml(id)}" transform="translate(${x}, ${y})">
            <g class="cc-svg-node-inner">
                <rect width="${w}" height="${h}" rx="${isHub ? 16 : 14}" class="cc-svg-box ${isHub ? 'hub-box' : ''}"></rect>
                <g transform="translate(14, ${badgeY})">
                    <rect width="${badgeSize}" height="${badgeSize}" rx="11" fill="${logo.bg}" stroke="${logo.stroke}" stroke-width="1.2"></rect>
                    <g transform="translate(${logoOffset}, ${logoOffset}) scale(${logoScale.toFixed(3)})">
                        ${logo.svg}
                    </g>
                </g>
                <circle cx="${dotX}" cy="${dotY}" r="8" class="${dotClass}" opacity="0.2"></circle>
                <circle cx="${dotX}" cy="${dotY}" r="4.2" class="${dotClass}"></circle>
                <text x="${textX}" y="${titleY}" class="cc-svg-title">${escapeHtml(n.name)}</text>
                <text x="${textX}" y="${metricY}" class="cc-svg-metric">${escapeHtml(truncateSvgMetric(n.metric, isHub ? 23 : 22))}</text>
            </g>
        </g>
    `;
}
