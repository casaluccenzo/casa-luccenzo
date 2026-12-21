// @ts-check
// Temas de color del POS (css/temas.css). Botón de la paleta en el encabezado.
//
// Cada equipo recuerda el suyo (localStorage). Sin elegir nada, o con
// "original", <html> no lleva data-tema y se ve exactamente como siempre.
// Va en el <head> para pintar el tema antes de que aparezca la pantalla.
(function () {
    const CLAVE = 'casa_lucenzo_tema';
    const TEMAS = [
        { id: 'original', nombre: 'Original' },
        { id: 'oscuro', nombre: 'Oscuro' },
        { id: 'claro', nombre: 'Claro suave' },
        { id: 'claro-intenso', nombre: 'Claro intenso' }
    ];

    function leerTema() {
        // El Puño (/el-puno/) tiene su propia apariencia: siempre original.
        if (/** @type {any} */ (window).EL_PUNO_MODE) return 'original';
        try {
            const guardado = localStorage.getItem(CLAVE);
            return TEMAS.some(t => t.id === guardado) ? String(guardado) : 'original';
        } catch {
            return 'original';
        }
    }

    /** @param {string} id */
    function pintar(id) {
        if (id === 'original') document.documentElement.removeAttribute('data-tema');
        else document.documentElement.setAttribute('data-tema', id);
    }

    let actual = leerTema();
    pintar(actual);

    document.addEventListener('DOMContentLoaded', () => {
        const btn = document.getElementById('btn-tema');
        if (!btn) return;
        if (/** @type {any} */ (window).EL_PUNO_MODE) {
            btn.classList.add('hidden');
            return;
        }
        const rotular = () => {
            const t = TEMAS.find(x => x.id === actual) || TEMAS[0];
            const texto = `Cambiar colores (ahora: ${t.nombre})`;
            btn.title = texto;
            btn.setAttribute('aria-label', texto);
            return t.nombre;
        };
        rotular();
        btn.addEventListener('click', () => {
            const i = TEMAS.findIndex(t => t.id === actual);
            actual = TEMAS[(i + 1) % TEMAS.length].id;
            try { localStorage.setItem(CLAVE, actual); } catch { /* sin almacenamiento: dura hasta recargar */ }
            pintar(actual);
            const nombre = rotular();
            const ui = /** @type {any} */ (window).UIManager;
            if (ui && ui.showToast) ui.showToast(`Colores: ${nombre}`, 'fa-solid fa-palette');
        });
    });
})();
