/* Efecto navideño de la web pública (casalucenzo.com).
 * APAGAR: poner NAVIDAD_ACTIVA = false (o quitar el <script> de index.html).
 * Se apaga solo después del 7 de enero. No toca el POS ni el admin. */
(function () {
    'use strict';
    var NAVIDAD_ACTIVA = true;
    var FIN = new Date(2027, 0, 8); // 8-ene-2027
    if (!NAVIDAD_ACTIVA || new Date() >= FIN) return;

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var COLORS = ['#c0392b', '#2e8b57', '#d4af37', '#f5e6b8'];

    var css = document.createElement('style');
    css.textContent =
        '.nv-lights{position:absolute;top:100%;left:0;right:0;height:26px;overflow:hidden;pointer-events:none;z-index:1}' +
        '.nv-lights svg{display:block;width:100%;height:26px}' +
        '.nv-bulb{animation:nv-glow 2.4s ease-in-out infinite}' +
        '@keyframes nv-glow{0%,100%{opacity:1}50%{opacity:.45}}' +
        '#nv-snow{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}' +
        '@media (prefers-reduced-motion:reduce){.nv-bulb{animation:none}}';
    document.head.appendChild(css);

    // Guirnalda de luces bajo la barra de navegación
    var nav = document.querySelector('.site-nav');
    if (nav) {
        var w = 1200, bulbs = '', n = 26;
        var path = 'M0,2 Q' + (w / 4) + ',22 ' + (w / 2) + ',2 T' + w + ',2';
        for (var i = 0; i < n; i++) {
            var x = (i + 0.5) * (w / n);
            var t = x / w;
            // y sobre la curva (aprox. dos arcos)
            var seg = (t * 2) % 1;
            var y = 2 + 15 * Math.sin(seg * Math.PI);
            var c = COLORS[i % COLORS.length];
            bulbs += '<circle class="nv-bulb" style="animation-delay:' + ((i % 5) * 0.4) + 's" cx="' + x.toFixed(1) +
                '" cy="' + (y + 5).toFixed(1) + '" r="4.2" fill="' + c + '"/>';
        }
        var box = document.createElement('div');
        box.className = 'nv-lights';
        box.setAttribute('aria-hidden', 'true');
        box.innerHTML = '<svg viewBox="0 0 ' + w + ' 26" preserveAspectRatio="none"><path d="' + path +
            '" fill="none" stroke="#2a3b2f" stroke-width="1.5"/>' + bulbs + '</svg>';
        nav.appendChild(box);
    }

    if (reduce) return; // sin movimiento: solo luces fijas

    // Nieve suave
    var cv = document.createElement('canvas');
    cv.id = 'nv-snow';
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    var ctx = cv.getContext('2d');
    var W = 0, H = 0, flakes = [], raf = 0;

    function resize() {
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = window.innerWidth; H = window.innerHeight;
        cv.width = W * dpr; cv.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        var count = Math.round(Math.min(70, Math.max(28, W / 22)));
        while (flakes.length < count) flakes.push(make(true));
        flakes.length = count;
    }
    function make(anywhere) {
        return {
            x: Math.random() * W, y: anywhere ? Math.random() * H : -8,
            r: 1 + Math.random() * 2.4, v: 0.35 + Math.random() * 0.9,
            s: Math.random() * Math.PI * 2, a: 0.35 + Math.random() * 0.45
        };
    }
    function tick() {
        ctx.clearRect(0, 0, W, H);
        for (var i = 0; i < flakes.length; i++) {
            var f = flakes[i];
            f.y += f.v; f.s += 0.015; f.x += Math.sin(f.s) * 0.35;
            if (f.y > H + 8) flakes[i] = f = make(false);
            ctx.globalAlpha = f.a;
            ctx.fillStyle = '#fff';
            ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill();
        }
        raf = requestAnimationFrame(tick);
    }
    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
        else if (!raf) raf = requestAnimationFrame(tick);
    });
    raf = requestAnimationFrame(tick);
})();
