// CHAYNOVA — read-only single-package selection
export async function selectPackage(db, items) {
  if (!db || !Array.isArray(items) || !items.length || items.length > 100) throw new Error('Invalid cart.');
  const counts = new Map();
  for (const item of items) {
    if (!item || !Number.isSafeInteger(item.variant_id) || item.variant_id < 1 || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) throw new Error('Invalid cart item.');
    counts.set(item.variant_id, (counts.get(item.variant_id) || 0) + item.quantity);
  }
  const quantity = [...counts.values()].reduce((a,b)=>a+b,0);
  if (quantity > 100) throw new Error('Cart exceeds quantity limit.');
  let merchandise_weight_grams = 0;
  for (const [id, qty] of counts) {
    const v = await db.prepare(`SELECT v.weight_grams, v.stock_quantity, v.reserved_quantity, v.active, p.active AS product_active FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=?`).bind(id).first();
    if (!v || v.active !== 1 || v.product_active !== 1) throw new Error('Product unavailable.');
    if (v.stock_quantity-v.reserved_quantity < qty) throw new Error('Insufficient product stock.');
    if (!Number.isSafeInteger(v.weight_grams) || v.weight_grams <= 0) throw new Error('Missing or invalid SKU weight.');
    merchandise_weight_grams += v.weight_grams * qty;
  }
  const {results} = await db.prepare(`SELECT * FROM shipping_packages WHERE active=1 AND verified=1 AND auto_select=1 AND stock_quantity>0`).all();
  return chooseSinglePackage(results, quantity, merchandise_weight_grams);
}

// Pure calculation helper; caller must supply trusted package records.
export function chooseSinglePackage(packages, quantity, merchandise_weight_grams) {
  if (!Number.isSafeInteger(quantity) || quantity<1 || !Number.isSafeInteger(merchandise_weight_grams) || merchandise_weight_grams<1) throw new Error('Invalid shipment totals.');
  const candidates = packages.filter(p => p.active===1 && p.verified===1 && p.auto_select===1 && p.stock_quantity>0 && [p.length_inches,p.width_inches,p.height_inches,p.empty_weight_grams].every(n=>Number.isFinite(n)&&n>0) && quantity<=p.max_items && merchandise_weight_grams+p.empty_weight_grams<=p.max_weight_grams);
  candidates.sort((a,b)=>a.length_inches*a.width_inches*a.height_inches-b.length_inches*b.width_inches*b.height_inches || a.cost_cents-b.cost_cents || a.id-b.id);
  const p=candidates[0];
  if (!p) return {status:'manual_review',reason:'No eligible single package.',quantity,merchandise_weight_grams};
  const total_weight_grams=merchandise_weight_grams+p.empty_weight_grams;
  return {status:'candidate',fit_confirmed:false,quantity,merchandise_weight_grams,package_id:p.id,package_code:p.package_code,packaging_weight_grams:p.empty_weight_grams,packaging_cost_cents:p.cost_cents,total_weight_grams,weight_oz:Math.ceil(total_weight_grams/28.349523125*100)/100,length_inches:p.length_inches,width_inches:p.width_inches,height_inches:p.height_inches};
}
