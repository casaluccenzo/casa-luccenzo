// @ts-check
// Lógica pura del Centinela 24/7 de Casa Lucenzo:
// evalúa los chequeos (web/API, El Puño, Supabase, Telegram, respaldo diario)
// y formatea mensajes claros para Telegram.

/**
 * @param {{
 *   endpoints?: Array<{ label: string, ok: boolean, status?: number, detail?: string }>,
 *   supabase?: {
 *     ok: boolean,
 *     latencyMs?: number,
 *     priceAlertsCount?: number,
 *     negativeStock?: Array<{ name?: string, stock?: number }>,
 *     negativeIngredients?: Array<{ name?: string, stock?: number }>,
 *     error?: string
 *   } | null,
 *   telegram?: {
 *     configured?: boolean,
 *     webhookOk?: boolean,
 *     pendingUpdates?: number,
 *     lastError?: string | null
 *   } | null,
 *   backup?: {
 *     checked?: boolean,
 *     conclusion?: string | null,
 *     ageHours?: number | null
 *   } | null,
 *   version?: string,
 *   checkedAt?: string
 * }} input
 */
function evaluateWatchdogReport({
    endpoints = [],
    supabase = null,
    telegram = null,
    backup = null,
    version = '',
    checkedAt = new Date().toISOString()
} = {}) {
    /** @type {Array<{ level: 'critical' | 'warning', area: string, title: string, detail: string }>} */
    const issues = [];

    for (const ep of endpoints) {
        if (!ep || !ep.ok) {
            issues.push({
                level: 'critical',
                area: 'web',
                title: ep?.label || 'Endpoint',
                detail: ep?.detail || `HTTP ${ep?.status ?? 0}`
            });
        }
    }

    if (!supabase || !supabase.ok) {
        issues.push({
            level: 'critical',
            area: 'supabase',
            title: 'Supabase',
            detail: (supabase && supabase.error) || 'Sin respuesta'
        });
    } else {
        if (Number(supabase.latencyMs) > 3000) {
            issues.push({
                level: 'warning',
                area: 'supabase',
                title: 'Latencia Supabase',
                detail: `Latencia alta en Supabase: ${Math.round(Number(supabase.latencyMs))}ms`
            });
        }
        const priceAlertsCount = Number(supabase.priceAlertsCount) || 0;
        if (priceAlertsCount > 0) {
            issues.push({
                level: 'warning',
                area: 'supabase',
                title: 'Alertas de precio',
                detail: `${priceAlertsCount} alerta(s) de precio sin revisar en sale_price_alerts`
            });
        }
        const negProducts = Array.isArray(supabase.negativeStock) ? supabase.negativeStock : [];
        if (negProducts.length > 0) {
            const sample = negProducts.slice(0, 5).map(p => `${p.name || 'Producto'} (${p.stock})`).join(', ');
            issues.push({
                level: 'warning',
                area: 'stock',
                title: 'Stock negativo (productos)',
                detail: `Stock negativo en ${negProducts.length} producto(s): ${sample}`
            });
        }
        const negIngredients = Array.isArray(supabase.negativeIngredients) ? supabase.negativeIngredients : [];
        if (negIngredients.length > 0) {
            const sample = negIngredients.slice(0, 5).map(i => `${i.name || 'Insumo'} (${i.stock})`).join(', ');
            issues.push({
                level: 'warning',
                area: 'stock',
                title: 'Stock negativo (insumos)',
                detail: `Stock negativo en ${negIngredients.length} insumo(s): ${sample}`
            });
        }
    }

    if (telegram && telegram.configured) {
        if (!telegram.webhookOk) {
            issues.push({
                level: 'warning',
                area: 'telegram',
                title: 'Webhook Telegram',
                detail: `Webhook de Telegram con error: ${telegram.lastError || 'sin URL'}`
            });
        }
        const pending = Number(telegram.pendingUpdates) || 0;
        if (pending > 5) {
            issues.push({
                level: 'warning',
                area: 'telegram',
                title: 'Cola Telegram',
                detail: `${pending} mensajes pendientes en cola de Telegram`
            });
        }
    }

    if (backup && backup.checked) {
        if (backup.conclusion && backup.conclusion !== 'success') {
            issues.push({
                level: 'critical',
                area: 'backup',
                title: 'Respaldo diario',
                detail: `Último respaldo diario terminó en ${backup.conclusion}`
            });
        } else if (backup.ageHours !== null && backup.ageHours !== undefined && Number(backup.ageHours) > 30) {
            issues.push({
                level: 'warning',
                area: 'backup',
                title: 'Respaldo diario atrasado',
                detail: `Último respaldo diario tiene ${Math.round(Number(backup.ageHours))}h (esperado <= 24h)`
            });
        }
    }

    const hasCritical = issues.some(i => i.level === 'critical');
    const severity = hasCritical ? 'critical' : (issues.length > 0 ? 'warning' : 'ok');

    return {
        ok: issues.length === 0,
        severity,
        version,
        checkedAt,
        issues,
        metrics: {
            endpointsChecked: endpoints.length,
            endpointsOk: endpoints.filter(e => e && e.ok).length,
            supabaseLatencyMs: supabase && supabase.ok ? Math.round(Number(supabase.latencyMs) || 0) : null,
            priceAlertsCount: supabase && supabase.ok ? (Number(supabase.priceAlertsCount) || 0) : null,
            negativeProductsCount: supabase && supabase.ok ? (Array.isArray(supabase.negativeStock) ? supabase.negativeStock.length : 0) : null,
            negativeIngredientsCount: supabase && supabase.ok ? (Array.isArray(supabase.negativeIngredients) ? supabase.negativeIngredients.length : 0) : null,
            backupAgeHours: backup && backup.checked && backup.ageHours != null ? Math.round(Number(backup.ageHours)) : null,
            backupConclusion: backup && backup.checked ? (backup.conclusion || null) : null
        }
    };
}

/**
 * Decide si el Centinela debe enviar notificación a Telegram.
 * En modo 'always' (pulso diario 8:00 a.m. Caracas) siempre notifica.
 * En modo 'alert' (chequeo cada 30 min) solo notifica si hay incidencias
 * críticas o fuera del área 'stock', evitando repetir avisos de stock negativo
 * persistente hasta el pulso diario.
 * @param {ReturnType<typeof evaluateWatchdogReport>} report
 * @param {{ reportMode?: 'alert' | 'always' }} [opts]
 */
function shouldNotifyWatchdog(report, { reportMode = 'alert' } = {}) {
    if (reportMode === 'always') return true;
    const issues = report && Array.isArray(report.issues) ? report.issues : [];
    return issues.some(it => it && (it.level === 'critical' || it.area !== 'stock'));
}

/**
 * Formatea el reporte del Centinela para Telegram.
 * @param {ReturnType<typeof evaluateWatchdogReport>} report
 * @param {{ kind?: 'alert' | 'daily' }} [opts]
 */
function formatWatchdogTelegramMessage(report, { kind = 'alert' } = {}) {
    const ver = report.version ? `v${report.version}` : 'sin versión';
    if (report.issues.length > 0) {
        const icon = report.severity === 'critical' ? '🚨' : '⚠️';
        const lines = [
            `${icon} *Centinela Casa Lucenzo — ${report.issues.length} detalle(s) detectado(s)*`,
            ''
        ];
        for (const it of report.issues) {
            const dot = it.level === 'critical' ? '🔴' : '🟡';
            lines.push(`${dot} *${it.title}*: ${it.detail}`);
        }
        lines.push('', `Versión: \`${ver}\``);
        lines.push(kind === 'daily'
            ? '_Pulso diario matutino (Centinela 24/7)._'
            : '_Revisa o pídele al Mecánico que prepare el arreglo._');
        return lines.join('\n');
    }

    const m = report.metrics;
    const backupLine = m.backupConclusion === 'success' && m.backupAgeHours !== null
        ? `Respaldo diario: OK (hace ${m.backupAgeHours}h)`
        : 'Respaldo diario: sin novedad';
    return [
        '✅ *Centinela Casa Lucenzo — Sistema en orden*',
        '',
        `• Web + El Puño: ${m.endpointsOk}/${m.endpointsChecked} OK`,
        `• Supabase: OK (${m.supabaseLatencyMs ?? 0}ms, 0 alertas de precio, 0 stocks negativos)`,
        `• ${backupLine} · \`${ver}\``,
        kind === 'daily' ? '\n_Pulso diario matutino (Centinela 24/7)._' : ''
    ].filter(Boolean).join('\n');
}

module.exports = {
    evaluateWatchdogReport,
    shouldNotifyWatchdog,
    formatWatchdogTelegramMessage
};
