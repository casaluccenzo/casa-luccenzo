// @ts-check
// Recipe database and calculator for Casa Lucenzo kitchen

// Base ingredients needed per single unit (in grams or milliliters)
const RECIPES = {
    mechada: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Carne Mechada Guisada": 30
    },
    pollo: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Pollo Guisado desmechado": 30
    },
    molida: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Carne Molida Guisada": 30
    },
    queso: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Queso Blanco": 30
    },
    estaciones: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Relleno Especial (4 Estaciones)": 35
    },
    primavera: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Relleno Especial (Primavera)": 35
    },
    ricota: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Queso Ricota": 20,
        "Tocineta picada": 10
    },
    tocineta: {
        "Harina de Trigo": 50,
        "Margarina": 5,
        "Queso Blanco": 15,
        "Tocineta picada": 15
    }
};

/**
 * Calculates raw ingredients needed to prepare a list of replenishment orders
 * @param {Array} criticalItems List of low stock product items
 * @returns {Array} Summed raw ingredients with units (kg, units, etc.)
 */
function calculateIngredients(criticalItems) {
    const totals = {};

    criticalItems.forEach(item => {
        const recipe = RECIPES[item.id];
        if (!recipe) return; // Skip if no recipe exists (e.g. cakes, drinks)

        const qtyNeeded = item.max - item.stock;
        if (qtyNeeded <= 0) return;

        for (const [ingredient, gramsPerUnit] of Object.entries(recipe)) {
            if (!totals[ingredient]) {
                totals[ingredient] = 0;
            }
            totals[ingredient] += gramsPerUnit * qtyNeeded;
        }
    });

    // Conservar cada gramo al pasar a kg.
    return Object.entries(totals).map(([name, grams]) => {
        if (grams >= 1000) {
            return {
                name,
                amount: grams / 1000,
                unit: 'kg'
            };
        }
        return {
            name,
            amount: Math.round(grams),
            unit: 'g'
        };
    });
}

// El inventario está expresado en kg. Conservar gramos hasta aplicar el movimiento.
function consumoGramos(id, cantidad) {
    const claves = {
        'Harina de Trigo': 'harina', 'Margarina': 'margarina',
        'Carne Mechada Guisada': 'carne_mechada', 'Pollo Guisado desmechado': 'pollo',
        'Queso Blanco': 'queso', 'Carne Molida Guisada': 'molida',
        'Relleno Especial (4 Estaciones)': 'estaciones', 'Relleno Especial (Primavera)': 'primavera',
        'Queso Ricota': 'ricota', 'Tocineta picada': 'tocineta'
    };
    return Object.fromEntries(Object.entries(RECIPES[id] || {}).map(([nombre, gramos]) =>
        [claves[nombre] || nombre, gramos * cantidad]));
}

/**
 * Valida y redondea gramos por unidad de una receta (> 0 y <= 100.000).
 * Devuelve null si el valor no es utilizable.
 * @param {unknown} value
 * @returns {number | null}
 */
function normalizeRecipeGrams(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0 || n > 100000) return null;
    return Math.round(n * 100) / 100;
}

/**
 * Calcula el descuento en kg por ingrediente para una venta directa según filas
 * de `product_recipes` (`[{ ingredient_id, grams_per_unit }]`).
 * @param {Array<{ ingredient_id?: string, grams_per_unit?: unknown }>} recipeRows
 * @param {number} [quantity]
 * @returns {Record<string, number>}
 */
function computeDirectSaleDeductionKg(recipeRows, quantity = 1) {
    const qty = Number(quantity);
    if (!Array.isArray(recipeRows) || !Number.isFinite(qty) || qty <= 0) return {};
    /** @type {Record<string, number>} */
    const out = {};
    for (const row of recipeRows) {
        if (!row || !row.ingredient_id) continue;
        const grams = normalizeRecipeGrams(row.grams_per_unit);
        if (grams === null) continue;
        const kg = (grams * qty) / 1000;
        out[row.ingredient_id] = Math.round(((out[row.ingredient_id] || 0) + kg) * 1e6) / 1e6;
    }
    return out;
}

const RecipeCalculator = {
    missingRecipes: items => items.filter(p => p.max > p.stock && !Object.hasOwn(RECIPES, p.id)),
    consumoGramos,
    calculateIngredients,
    normalizeRecipeGrams,
    computeDirectSaleDeductionKg
};

if (typeof window !== 'undefined') {
    window.RecipeCalculator = RecipeCalculator;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = RecipeCalculator;
}
