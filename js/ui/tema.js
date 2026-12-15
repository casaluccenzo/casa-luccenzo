// Modo Día "Crema Horno" / Modo Noche "Marino Limpio" (solo visual, css/tema-dia.css).
// El atributo data-theme ya se puso en <html> antes de pintar (ver el script
// inline en sistema/index.html, que evita el parpadeo); este archivo solo
// atiende el click del botón y guarda la elección.
(function () {
    var STORAGE_KEY = 'cl-tema';

    function temaActual() {
        return document.documentElement.getAttribute('data-theme') === 'dia' ? 'dia' : 'noche';
    }

    function pintarBoton(tema) {
        var btn = document.getElementById('btn-theme-toggle');
        if (!btn) return;
        var esDia = tema === 'dia';
        btn.innerHTML = '<i class="fa-solid fa-' + (esDia ? 'moon' : 'sun') + '"></i>';
        btn.title = esDia ? 'Cambiar a Modo Noche' : 'Cambiar a Modo Día';
        btn.setAttribute('aria-pressed', String(esDia));
        btn.setAttribute('aria-label', esDia ? 'Modo Día activo' : 'Modo Noche activo');
    }

    document.addEventListener('DOMContentLoaded', function () {
        pintarBoton(temaActual());
        var btn = document.getElementById('btn-theme-toggle');
        if (!btn) return;
        btn.addEventListener('click', function () {
            var siguiente = temaActual() === 'dia' ? 'noche' : 'dia';
            if (siguiente === 'dia') {
                document.documentElement.setAttribute('data-theme', 'dia');
            } else {
                document.documentElement.removeAttribute('data-theme');
            }
            try { localStorage.setItem(STORAGE_KEY, siguiente); } catch (e) { /* localStorage bloqueado */ }
            pintarBoton(siguiente);
        });
    });
})();
