// @ts-check
const { verifySupabaseUser } = require('../lib/api-auth');

const GEMINI_FALLBACK_MODELS = [
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash',
    'gemini-flash-latest'
];

const RETRYABLE_STATUSES = new Set([404, 429, 500, 502, 503, 504]);
const MAX_PROMPT_LENGTH = 60000;
const GEMINI_TIMEOUT_MS = 25000;

function extractFriendlyGeminiError(status, rawText) {
    if (status === 503 || status === 429) {
        return 'Los servidores de Gemini están con alta demanda en este momento. Intenta de nuevo en unos segundos.';
    }
    try {
        const parsed = JSON.parse(rawText);
        if (parsed?.error?.message) return parsed.error.message;
    } catch (e) {}
    return rawText || `Error de Gemini (${status})`;
}

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const user = await verifySupabaseUser(req, ['admin']);
    if (!user) {
        return res.status(401).json({ error: 'Unauthorized: se requiere una sesión de administrador de Casa Lucenzo.' });
    }

    const apiKey = process.env.GEMINI_API_KEY || req.body?.apiKey;
    if (!apiKey) {
        return res.status(400).json({ error: 'No Gemini API key configured on server or in request.' });
    }

    try {
        const { query, prompt } = req.body || {};
        const textPrompt = String(prompt || query || '');
        if (!textPrompt.trim() || textPrompt.length > MAX_PROMPT_LENGTH) {
            return res.status(400).json({ error: 'La consulta está vacía o supera el tamaño máximo permitido.' });
        }

        const payload = JSON.stringify({
            contents: [
                {
                    role: 'user',
                    parts: [{ text: textPrompt }]
                }
            ]
        });

        let lastStatus = 503;
        let lastErrText = '';

        for (const model of GEMINI_FALLBACK_MODELS) {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
            let response;
            try {
                response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': apiKey
                    },
                    body: payload,
                    signal: controller.signal
                });
            } catch (fetchErr) {
                if (fetchErr && fetchErr.name === 'AbortError') {
                    lastStatus = 504;
                    lastErrText = 'Tiempo de espera agotado al consultar Gemini.';
                    continue;
                }
                throw fetchErr;
            } finally {
                clearTimeout(timer);
            }

            if (response.ok) {
                const data = await response.json();
                const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
                return res.status(200).json({ text: text || '', model });
            }

            lastStatus = response.status;
            lastErrText = await response.text();
            if (!RETRYABLE_STATUSES.has(response.status)) {
                break;
            }
        }

        return res.status(lastStatus).json({ error: extractFriendlyGeminiError(lastStatus, lastErrText) });
    } catch (e) {
        return res.status(500).json({ error: e.message });
    }
};
