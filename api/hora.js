// @ts-check
/**
 * Hora del servidor para js/server-clock.js.
 *
 * El POS toma "hoy" del reloj del equipo (new Date()). Si el reloj de Windows
 * está mal (pasó el 02/12/2026: adelantado 4 horas), el sistema busca la
 * producción y las ventas del día equivocado. La caja pide esta hora, mide la
 * diferencia con su reloj y la corrige.
 *
 * Público y sin datos: solo devuelve la hora. CORS abierto porque la app de
 * escritorio (Electron) carga desde app://bundle, no desde casalucenzo.com.
 */
module.exports = (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (req.method === 'OPTIONS') return res.status(204).end();
    return res.status(200).json({ now: Date.now() });
};
