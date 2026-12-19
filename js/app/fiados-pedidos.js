// @ts-check
// Fiados (cuentas por cobrar), pedidos en línea y stock de insumos.
//
// Antes formaba parte de js/app.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

// ================= DEBTS virtual ledger (FIADOS) =================

function cantidadLocal(valor, precision = 2) {
    const texto = String(valor).trim().replace(',', '.');
    if (!/^\d+(?:\.\d+)?$/.test(texto) || (texto.split('.')[1] || '').length > precision) return NaN;
    return Number.isFinite(Number(texto)) ? Number(texto) : NaN;
}

function sinConfirmar() {
    window.UIManager.showToast('Operación sin confirmar. Actualiza los datos antes de reintentar.', 'fa-solid fa-triangle-exclamation');
}

function matchingDebts(name, list) {
    const key = value => value.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase();
    const target = key(name);
    return target ? list.filter(d => key(d.clientName) === target) : [];
}

function toggleCreditProfile() {
    const choice = /** @type {HTMLSelectElement} */ (document.getElementById('debt-existing')).value;
    const profile = document.getElementById('credit-profile');
    if (profile) profile.hidden = Boolean(choice && choice !== '__new');
}

function refreshDebtChoices() {
    const field = /** @type {HTMLInputElement} */ (document.getElementById('debt-client-name'));
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('debt-existing'));
    const matches = matchingDebts(field.value, debts);
    select.replaceChildren(new window.Option('Elige la cuenta para sumar el crédito', ''));
    for (const debt of matches) {
        const note = debt.description ? ' · ' + debt.description.slice(0, 60) : '';
        select.add(new window.Option(debt.clientName + ' · $' + debt.amount.toFixed(2) + note + ' · ' + debt.uuid.slice(-6), debt.uuid));
    }
    if (matches.length) select.add(new window.Option('Otra persona · crear ficha separada', '__new'));
    select.parentElement.hidden = !matches.length;
    select.disabled = !matches.length;
    toggleCreditProfile();
}

let _addDebtSaving = false;
async function addDebt(e) {
    e.preventDefault();

    const nameInput = /** @type {HTMLInputElement} */ (document.getElementById('debt-client-name'));
    const amountInput = /** @type {HTMLInputElement} */ (document.getElementById('debt-amount'));
    const descInput = /** @type {HTMLInputElement} */ (document.getElementById('debt-desc'));

    let name = nameInput.value.trim().replace(/\s+/g, ' ');
    const amount = cantidadLocal(amountInput.value);
    const description = descInput.value.trim();

    if (!name || isNaN(amount) || amount <= 0) return;

    triggerHaptic(15);

    const select = /** @type {HTMLSelectElement} */ (document.getElementById('debt-existing'));
    const matches = matchingDebts(name, debts);
    const previo = matches.find(d => d.uuid === select.value);
    if (!previo && select.value !== '__new' && (matches.length || select.value)) {
        refreshDebtChoices();
        window.UIManager.showToast('Revisa la cuenta del cliente antes de guardar.', 'fa-solid fa-triangle-exclamation');
        return;
    }
    if (previo) name = previo.clientName;
    const existingClient = previo && { ...previo };
    let targetDebtObj;

    if (existingClient) {
        // Plan B, Task 8: existingClient.amount is now a COMPUTED balance
        // (original - abonos, see mapDebtRow), not the stored value -- must
        // add the new debt onto originalAmount, or upsertDebt would persist
        // an already-paid-down number as if it were the fresh original.
        const currentOriginal = (existingClient.originalAmount !== undefined && existingClient.originalAmount !== null)
            ? existingClient.originalAmount : existingClient.amount;
        existingClient.originalAmount = Number((currentOriginal + amount).toFixed(2));
        existingClient.amount = Number((existingClient.amount + amount).toFixed(2));
        existingClient.timestamp = new Date().toISOString();
        if (description) {
            existingClient.description = existingClient.description 
                ? `${existingClient.description}, ${description}` 
                : description;
        }
        targetDebtObj = existingClient;
    } else {
        const newDebt = {
            uuid: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2) + Date.now().toString(36),
            clientName: name,
            amount,
            description,
            timestamp: new Date().toISOString()
        };

        targetDebtObj = newDebt;
    }

    if (_addDebtSaving) return;
    _addDebtSaving = true;
    try {
        if (window.SupabaseManager.isConfigured()) {
            const profile = previo ? null : {
                document: /** @type {HTMLInputElement} */ (document.getElementById('credit-document')).value.trim().toUpperCase().replace(/[ .-]/g, ''),
                phone: /** @type {HTMLInputElement} */ (document.getElementById('credit-phone')).value.trim().replace(/[ ()-]/g, '')
            };
            if (profile?.document && !/^[VEJPGC][0-9]{5,12}$/.test(profile.document)) {
                return window.UIManager.showToast('Revisa la letra y el número de la cédula o RIF.');
            }
            if (profile?.phone && !/^\+?[0-9]{7,15}$/.test(profile.phone)) {
                return window.UIManager.showToast('Revisa el teléfono del cliente.');
            }
            const saved = await window.SupabaseManager.upsertDebt(targetDebtObj, previo, profile);
            if (saved === 'duplicate') return window.UIManager.showToast('Ya existe una cuenta para este documento. Actualiza y selecciona la cuenta activa.');
            if (saved === 'conflict') return window.UIManager.showToast('El documento ya tiene otros datos. Revisa el nombre y el teléfono.');
            if (!saved) return sinConfirmar();
        }
        debts = debts.filter(d => d.uuid !== targetDebtObj.uuid);
        debts.push(targetDebtObj);
        window.StorageManager.saveDebts(debts);
    } finally {
        _addDebtSaving = false;
    }

    window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);

    /** @type {HTMLFormElement} */ (document.getElementById('add-debt-form')).reset();
    refreshDebtChoices();
    window.UIManager.showToast(`📝 Cuenta de "${name}" actualizada.`, "fa-solid fa-book");
}

/**
 * Settle customer payments, subtracting from debt ledger and adding cash to register
 * @param {string} uuid Client ledger unique identifier
 */
async function settleDebtPayment(uuid) {
    const client = debts.find(d => d.uuid === uuid);
    if (!client) return;

    triggerHaptic(15);

    const paymentPrompt = prompt(`Ingresa el monto que abona ${client.clientName}:\nDeuda actual: $${client.amount.toFixed(2)}`, client.amount.toFixed(2));
    if (paymentPrompt === null) return;

    const paymentAmount = cantidadLocal(paymentPrompt);
    if (isNaN(paymentAmount) || paymentAmount <= 0 || paymentAmount > client.amount) {
        alert("Monto inválido. No puede ser mayor que la deuda actual.");
        return;
    }

    triggerHaptic(15);

    const saldo = Number(client.amount.toFixed(2));
    const saleItem = {
        uuid: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2) + Date.now().toString(36),
        productId: 'abono',
        name: `Abono: ${client.clientName}`,
        price: paymentAmount,
        timestamp: new Date().toISOString()
    };
    if (window.SupabaseManager.isConfigured()) {
        const stamp = await window.SupabaseManager.operacionCaja('cl_debt', {
            p_debt: uuid, p_expected: saldo, p_amount: paymentAmount, p_id: saleItem.uuid,
            p_device: myDeviceId, p_rate: bcvRate
        });
        if (!stamp) return sinConfirmar();
        saleItem.timestamp = stamp;
    }
    if (client.originalAmount == null) client.originalAmount = saldo;
    client.amount = Number((saldo - paymentAmount).toFixed(2));
    if (!salesLog.some(s => s.uuid === saleItem.uuid)) salesLog.push(saleItem);

    window.StorageManager.saveDebts(debts);
    window.StorageManager.saveSalesLog(salesLog);

    logActivity("Abono de Deuda", `Cliente ${client.clientName} abonó $${paymentAmount.toFixed(2)}. Restante: $${client.amount.toFixed(2)}`);

    window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);
    window.UIManager.renderCashRegister(salesLog, expenses);
    window.UIManager.renderSalesHistory(salesLog, handleUndoSale);

    if (currentRole === 'admin') {
        window.UIManager.renderStats(salesLog, expenses);
    }

    window.UIManager.showToast(`💵 Pago de $${paymentAmount.toFixed(2)} registrado en caja.`, "fa-solid fa-hand-holding-dollar");
}

// Archivar conserva los abonos para conciliación.
async function deletePaidDebt(uuid) {
    const client = debts.find(d => d.uuid === uuid);
    if (!client) return;
    if (client.amount > 0.009) {
        window.UIManager.showToast(`⚠️ ${client.clientName} todavía debe $${client.amount.toFixed(2)}. Solo se archivan créditos pagados.`, "fa-solid fa-triangle-exclamation");
        return;
    }
    if (!confirm(`¿Archivar el crédito de ${client.clientName}? Ya está pagado; se conservará el historial.`)) return;
    if (!(await requireSupervisor(`Archivar el crédito pagado de "${client.clientName}"`))) return;

    triggerHaptic(15);
    if (window.SupabaseManager.isConfigured() && !(await window.SupabaseManager.operacionCaja('cl_debt', {
        p_debt: uuid, p_expected: 0, p_amount: null, p_id: null, p_device: myDeviceId, p_rate: null
    }))) return sinConfirmar();
    debts = debts.filter(d => d.uuid !== uuid);
    window.StorageManager.saveDebts(debts);
    logActivity("Crédito archivado", `Se archivó el crédito pagado de ${client.clientName}.`);

    window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);
    window.UIManager.showToast(`Crédito de ${client.clientName} archivado.`, "fa-solid fa-trash-can");
}

// ================= PEDIDOS ONLINE =================

/**
 * Marks a customer's online order as confirmed (payment received).
 * Does NOT touch stock or create a sale record -- staff still ring up the
 * sale normally when the customer picks up the order.
 */
async function handleConfirmPedido(id) {
    const pedido = pedidosOnline.find(p => p.id === id);
    if (!pedido) return;

    triggerHaptic(15);
    if (!(await window.SupabaseManager.updatePedidoStatus(id, 'confirmado'))) return sinConfirmar();
    pedido.status = 'confirmado';
    logActivity("Pedido Online Confirmado", `Pedido de ${pedido.customer_name} por $${Number(pedido.total).toFixed(2)} confirmado.`);

    window.UIManager.renderPedidosOnline(pedidosOnline, handleConfirmPedido, handleRechazarPedido);
    window.UIManager.updatePedidosBadge(pedidosOnline);
    window.UIManager.showToast(`✅ Pedido de ${pedido.customer_name} confirmado.`, "fa-solid fa-check");
}

/**
 * Marks a customer's online order as rejected (e.g. payment never arrived).
 */
async function handleRechazarPedido(id) {
    const pedido = pedidosOnline.find(p => p.id === id);
    if (!pedido) return;

    if (!confirm(`¿Rechazar el pedido de ${pedido.customer_name} por $${Number(pedido.total).toFixed(2)}?`)) return;

    triggerHaptic(15);
    if (!(await window.SupabaseManager.updatePedidoStatus(id, 'rechazado'))) return sinConfirmar();
    pedido.status = 'rechazado';
    logActivity("Pedido Online Rechazado", `Pedido de ${pedido.customer_name} por $${Number(pedido.total).toFixed(2)} rechazado.`);

    window.UIManager.renderPedidosOnline(pedidosOnline, handleConfirmPedido, handleRechazarPedido);
    window.UIManager.updatePedidosBadge(pedidosOnline);
    window.UIManager.showToast(`🚫 Pedido de ${pedido.customer_name} rechazado.`, "fa-solid fa-ban");
}

// ================= INGREDIENTS STOCK =================

/**
 * Prompt to add stock to kitchen ingredient alacena
 * @param {string} id Ingredient identifier
 */
async function addIngredientStock(id, firstCount = false) {
    const ing = ingredients.find(i => i.id === id);
    if (!ing) return;
    if (Boolean(ing.count_pending) !== firstCount) return sinConfirmar();
    if (firstCount) {
        const value = prompt('Peso real disponible de ' + ing.name + ' en kg. Escribe 0 solo si verificaste que no queda.', '');
        if (value === null) return;
        const kg = cantidadLocal(value, 4);
        if (!Number.isFinite(kg) || kg >= 1000000) return alert('Peso inválido.');
        if (!confirm('¿Confirmas el primer conteo de ' + ing.name + ' por ' + kg + ' kg?')) return;
        const saved = await window.SupabaseManager.operacionCaja('cl_first_ingredient_count', { p_id: id, p_weight: kg });
        if (saved == null) return sinConfirmar();
        ing.stock = Number(saved);
        ing.count_pending = false;
        window.StorageManager.saveIngredients(ingredients);
        window.UIManager.renderIngredientsPantry(ingredients, addIngredientStock);
        window.UIManager.showToast('Conteo inicial guardado para ' + ing.name + '.', 'fa-solid fa-circle-check');
        return;
    }

    triggerHaptic(15);
    const promptAmount = prompt(`¿Cuántos ${ing.unit} de "${ing.name}" deseas agregar?`, "");
    if (promptAmount === null) return;
    const amountVal = cantidadLocal(promptAmount, 4);
    if (isNaN(amountVal) || amountVal <= 0) {
        alert("Cantidad inválida.");
        return;
    }

    triggerHaptic(15);
    const total = window.SupabaseManager.isConfigured()
        ? await window.SupabaseManager.operacionCaja('cl_add_ingredient', { p_id: id, p_amount: amountVal })
        : Number(ing.stock) + amountVal;
    if (total == null) return sinConfirmar();
    ing.stock = Number(total);
    window.StorageManager.saveIngredients(ingredients);
    window.UIManager.renderIngredientsPantry(ingredients, addIngredientStock);
    window.UIManager.showToast(`📦 Se agregaron +${amountVal} ${ing.unit} de ${ing.name}.`, "fa-solid fa-circle-check");
}
