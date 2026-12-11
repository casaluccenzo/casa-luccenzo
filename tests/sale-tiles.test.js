// Tarjetas de la pantalla de venta (js/ui/shared.js): etiquetas de variante
// sacadas del nombre y precio en Bs partido en entero y céntimos.
const assert = require('assert');
const { productNameParts, bsPriceParts } = require('../js/ui/shared.js');

const labels = n => productNameParts(n).tags.map(t => t.label);

assert.deepStrictEqual(productNameParts('Malta Retornable'), { base: 'Malta', tags: [{ kind: 'retornable', label: 'Retornable' }] });
assert.deepStrictEqual(labels('Malta Desechable'), ['Desechable']);
assert.strictEqual(productNameParts('Pepsi Botella Retornable 350 ml').base, 'Pepsi Botella');
assert.deepStrictEqual(labels('Pepsi Botella Retornable 350 ml'), ['Retornable', '350 ml']);
assert.deepStrictEqual(labels('Coca-Cola desechable 355ml'), ['Desechable', '355 ml']);
assert.strictEqual(productNameParts('Café Negro Grande').base, 'Café Negro');
assert.deepStrictEqual(labels('Café Negro Grande'), ['Grande']);
assert.deepStrictEqual(productNameParts('Café negro'), { base: 'Café negro', tags: [] });
assert.deepStrictEqual(labels('Caja chica'), ['Chica']);
assert.strictEqual(productNameParts('Caja grande').base, 'Caja');
assert.deepStrictEqual(productNameParts('Ricota con Tocineta'), { base: 'Ricota con Tocineta', tags: [] });
assert.deepStrictEqual(productNameParts('Grande'), { base: 'Grande', tags: [] }, 'nombre que solo es la etiqueta queda entero');
assert.deepStrictEqual(productNameParts(''), { base: '', tags: [] });
assert.deepStrictEqual(productNameParts(null), { base: '', tags: [] });

assert.deepStrictEqual(bsPriceParts(1127.19), { whole: '1.127', cents: ',19' });
assert.deepStrictEqual(bsPriceParts(2300), { whole: '2.300', cents: '' });
assert.deepStrictEqual(bsPriceParts(732.67), { whole: '732', cents: ',67' });
assert.deepStrictEqual(bsPriceParts(1033.2), { whole: '1.033', cents: ',20' });
assert.deepStrictEqual(bsPriceParts(1408.985), { whole: '1.408', cents: ',99' });
assert.deepStrictEqual(bsPriceParts(0), { whole: '0', cents: '' });
assert.deepStrictEqual(bsPriceParts(1234567.5), { whole: '1.234.567', cents: ',50' });

console.log('✅ sale-tiles: etiquetas de variante y precio en Bs');
