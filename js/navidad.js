// @ts-check
/* Efecto navideño de la web pública (casalucenzo.com).
 * APAGAR: poner NAVIDAD_ACTIVA = false (o quitar el <script> de index.html).
 * Se apaga solo después del 7 de enero. No toca el POS ni el admin. */
(function () {
    'use strict';
    var NAVIDAD_ACTIVA = false; // apagado el 2-ene-2027 a pedido de Gustavo
    var FIN = new Date(2027, 0, 8); // 8-ene-2027
    if (!NAVIDAD_ACTIVA || new Date() >= FIN) return;

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var COLORS = ['#c0392b', '#2e8b57', '#d4af37', '#f5e6b8'];

    var css = document.createElement('style');
    css.textContent =
        '.nv-lights{position:absolute;top:100%;left:0;right:0;height:30px;overflow:hidden;pointer-events:none;z-index:1}' +
        '.nv-lights svg{display:block;height:30px}' +
        '.nv-b{animation:nv-chase 3.2s linear infinite}' +
        '@keyframes nv-chase{0%{opacity:1}20%{opacity:1}30%{opacity:.12}90%{opacity:.12}100%{opacity:1}}' +
        '#nv-snow{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}' +
        '@media (prefers-reduced-motion:reduce){.nv-b{animation:none}}';
    document.head.appendChild(css);

    // Guirnalda de luces bajo la barra de navegación
    var nav = document.querySelector('.site-nav');
    if (nav) {
        var w = Math.max(320, window.innerWidth), bulbs = '', n = Math.round(w / 42);
        var path = 'M0,2 Q' + (w / 4) + ',22 ' + (w / 2) + ',2 T' + w + ',2';
        for (var i = 0; i < n; i++) {
            var x = (i + 0.5) * (w / n);
            var t = x / w;
            // y sobre la curva (aprox. dos arcos)
            var seg = (t * 2) % 1;
            var y = 2 + 15 * Math.sin(seg * Math.PI);
            var c = COLORS[i % COLORS.length];
            // Cada color forma un grupo; los grupos se encienden uno tras otro.
            var g = i % COLORS.length;
            var cx = x.toFixed(1), cy = (y + 5).toFixed(1);
            bulbs += '<g class="nv-b" style="animation-delay:' + (g * 0.8) + 's">' +
                '<circle cx="' + cx + '" cy="' + cy + '" r="10" fill="' + c + '" opacity=".35"/>' +
                '<circle cx="' + cx + '" cy="' + cy + '" r="5" fill="' + c + '"/>' +
                '<circle cx="' + (x - 1.5).toFixed(1) + '" cy="' + (y + 3.5).toFixed(1) + '" r="1.4" fill="#fff" opacity=".8"/></g>';
        }
        var box = document.createElement('div');
        box.className = 'nv-lights';
        box.setAttribute('aria-hidden', 'true');
        box.innerHTML = '<svg width="' + w + '" viewBox="0 0 ' + w + ' 30" preserveAspectRatio="xMinYMin meet"><path d="' + path +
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
    var W = 0, H = 0, flakes = [], raf = 0, last = 0;

    // Velocidad (2026-12-09): antes cada copo se dibujaba con shadowBlur (un
    // desenfoque por copo, 130 veces por cuadro) y a la velocidad de la
    // pantalla (144 cuadros/s en monitores rápidos, y la nieve caía más
    // rápido). Ahora el copo con su brillo se dibuja UNA vez en un lienzo
    // aparte y se copia; el movimiento va por tiempo y se pinta como máximo
    // ~60 veces por segundo. Se ve igual.
    var SPRITE_R = 4.8, GLOW = 6;
    var sprite = document.createElement('canvas');
    var sdpr = Math.min(window.devicePixelRatio || 1, 1.5);
    var half = SPRITE_R + GLOW;
    sprite.width = sprite.height = Math.ceil(half * 2 * sdpr);
    var sctx = sprite.getContext('2d');
    sctx.scale(sdpr, sdpr);
    sctx.fillStyle = '#fff';
    sctx.shadowColor = 'rgba(120,170,230,.9)'; sctx.shadowBlur = 5;
    sctx.beginPath(); sctx.arc(half, half, SPRITE_R, 0, 6.283); sctx.fill();

    function resize() {
        var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        W = window.innerWidth; H = window.innerHeight;
        cv.width = W * dpr; cv.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        var count = Math.round(Math.min(130, Math.max(55, W / 11)));
        while (flakes.length < count) flakes.push(make(true));
        flakes.length = count;
    }
    function make(anywhere) {
        return {
            x: Math.random() * W, y: anywhere ? Math.random() * H : -8,
            r: 1.6 + Math.random() * 3.2, v: 0.6 + Math.random() * 1.3,
            s: Math.random() * Math.PI * 2, a: 0.65 + Math.random() * 0.35
        };
    }
    function tick(now) {
        raf = requestAnimationFrame(tick);
        if (last && now - last < 15) return; // máx. ~60 cuadros/s
        // k = cuántos "cuadros de 60 Hz" pasaron (1 normalmente); tope por si
        // la pestaña estuvo congelada un rato.
        var k = last ? Math.min((now - last) / 16.67, 3) : 1;
        last = now;
        ctx.clearRect(0, 0, W, H);
        for (var i = 0; i < flakes.length; i++) {
            var f = flakes[i];
            f.y += f.v * k; f.s += 0.015 * k; f.x += (Math.sin(f.s) * 0.6 + 0.15) * k;
            if (f.y > H + 8) flakes[i] = f = make(false);
            var scale = f.r / SPRITE_R, size = half * 2 * scale;
            ctx.globalAlpha = f.a;
            ctx.drawImage(sprite, f.x - half * scale, f.y - half * scale, size, size);
        }
    }
    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
        else if (!raf) { last = 0; raf = requestAnimationFrame(tick); }
    });
    raf = requestAnimationFrame(tick);
})();
