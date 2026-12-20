// Deducción opcional de recetas por venta directa (migración 079):
// helpers en js/recipes.js, retrocompatibilidad en js/supabase.js y cableado UI.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const RecipeCalculator = require('../js/recipes');

// 1. normalizeRecipeGrams
assert.strictEqual(RecipeCalculator.normalizeRecipeGrams(250), 250);
assert.strictEqual(RecipeCalculator.normalizeRecipeGrams('12.345'), 12.35);
assert.strictEqual(RecipeCalculator.normalizeRecipeGrams(0), null);
assert.strictEqual(RecipeCalculator.normalizeRecipeGrams(-10), null);
assert.strictEqual(RecipeCalculator.normalizeRecipeGrams(100001), null);
assert.strictEqual(RecipeCalculator.normalizeRecipeGrams('abc'), null);

// 2. computeDirectSaleDeductionKg
assert.deepStrictEqual(
    RecipeCalculator.computeDirectSaleDeductionKg([
        { ingredient_id: 'pulpa', grams_per_unit: 250 },
        { ingredient_id: 'azucar', grams_per_unit: 25 },
        { ingredient_id: 'pulpa', grams_per_unit: 50 },
        { ingredient_id: 'invalido', grams_per_unit: 0 },
        { ingredient_id: '', grams_per_unit: 10 }
    ], 2),
    { pulpa: 0.6, azucar: 0.05 }
);
assert.deepStrictEqual(RecipeCalculator.computeDirectSaleDeductionKg([], 1), {});
assert.deepStrictEqual(RecipeCalculator.computeDirectSaleDeductionKg([{ ingredient_id: 'x', grams_per_unit: 10 }], 0), {});

// 3. Verificación estática de migración 079_direct_sale_recipes.sql
const root = path.join(__dirname, '..');
const migPath = path.join(root, 'supabase/migrations/079_direct_sale_recipes.sql');
assert.ok(fs.existsSync(migPath), 'Debe existir supabase/migrations/079_direct_sale_recipes.sql');
const mig = fs.readFileSync(migPath, 'utf8');
assert.ok(mig.includes('deduct_recipe_on_sale boolean NOT NULL DEFAULT false'), '079 debe ser opt-in (false por defecto)');
assert.ok(mig.includes('CREATE TABLE IF NOT EXISTS public.product_recipes'), '079 debe crear product_recipes');
assert.ok(mig.includes('CREATE TABLE IF NOT EXISTS public.sale_recipe_deductions'), '079 debe crear sale_recipe_deductions');
assert.ok(mig.includes("SET search_path = ''"), '079 debe fijar search_path vacío');
assert.ok(mig.includes('EXCEPTION') && mig.includes('WHEN OTHERS'), '079 nunca debe bloquear ventas');
assert.ok(mig.includes('ENABLE ROW LEVEL SECURITY'), '079 debe activar RLS en tablas nuevas');
assert.ok(mig.includes('REVOKE ALL ON public.product_recipes FROM anon'), '079 debe cerrar anon en product_recipes');
assert.ok(mig.includes('REVOKE ALL ON public.sale_recipe_deductions FROM anon'), '079 debe cerrar anon en sale_recipe_deductions');
assert.ok(mig.includes('reversed_at'), '079 debe revertir al anular venta');

// 4. Retrocompatibilidad y cableado en POS
const supaJs = fs.readFileSync(path.join(root, 'js/supabase.js'), 'utf8');
assert.ok(supaJs.includes('deduct_recipe_on_sale'), 'supabase.js debe soportar deduct_recipe_on_sale');
assert.ok(supaJs.includes('delete payload.deduct_recipe_on_sale'), 'supabase.js debe tener fallback si 079 aún no está en prod');
assert.ok(supaJs.includes('fetchProductRecipes') && supaJs.includes('upsertProductRecipe') && supaJs.includes('deleteProductRecipe'));

const sistemaHtml = fs.readFileSync(path.join(root, 'sistema/index.html'), 'utf8');
assert.ok(sistemaHtml.includes('id="edit-prod-deduct-recipe"'), 'sistema/index.html debe incluir #edit-prod-deduct-recipe');

const productosJs = fs.readFileSync(path.join(root, 'js/app/productos.js'), 'utf8');
assert.ok(productosJs.includes('edit-prod-deduct-recipe'), 'productos.js debe leer deduct_recipe_on_sale');

const adminJs = fs.readFileSync(path.join(root, 'js/app/admin.js'), 'utf8');
assert.ok(adminJs.includes('product.deduct_recipe_on_sale = newDeductRecipe'), 'admin.js debe guardar deduct_recipe_on_sale');

const ajustesJs = fs.readFileSync(path.join(root, 'js/ui/ajustes.js'), 'utf8');
assert.ok(ajustesJs.includes('Receta en venta'), 'ajustes.js debe mostrar etiqueta Receta en venta');

console.log('direct-sale-recipes.test.js: OK');
