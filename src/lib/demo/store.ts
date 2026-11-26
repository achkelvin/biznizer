// Demo store: a stand-in for Supabase that keeps everything in this browser (IndexedDB).
//
// It is used only when NEXT_PUBLIC_AUTH_DISABLED=true (see isAuthDisabled in src/lib/env.ts).
// Each repository checks that flag first and calls the matching function here instead of
// Supabase, so every feature can be tried with no login and no database. Nothing written
// here ever reaches Supabase, and clearing the browser's site data resets it.

import { demoProducts } from "@/lib/catalog/demo-products";
import type { CatalogCategory, CatalogProductChanges, NewCatalogProduct } from "@/lib/catalog/repository";
import type { Bundle, BundleInput } from "@/lib/bundles/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import type { Customer, CustomerInput, CustomerSale } from "@/lib/customers/repository";
import type { Expense, ExpenseInput } from "@/lib/expenses/repository";
import type { InventoryMovement } from "@/lib/inventory/repository";
import { offlineDatabase } from "@/lib/offline/database";
import type { ProductionInputs, ProductionResults } from "@/lib/production/calculator";
import type { Material, MaterialInput, MaterialMovement, MovementInput, Supplier, SupplierInput } from "@/lib/materials/repository";
import { batchRequirements, type BatchConsumption, type BatchReceipt, type ProductionBatch } from "@/lib/production/repository";
import type { SaleDetail, SaleRecord } from "@/lib/sales/history";
import type { SalePayload } from "@/lib/sales/repository";
import type { StoreRole, TeamMember } from "@/lib/supabase/auth";

export const DEMO_ROLE: StoreRole = "owner";
const DEMO_USER_ID = "demo-owner";
const DEMO_CATEGORIES = ["Signature", "Woody", "Fresh", "Everyday"];

const db = offlineDatabase;

/** First visit: copy the sample products in so there is something to sell. */
async function seedProducts() {
  if ((await db.demoProducts.count()) === 0) await db.demoProducts.bulkPut(demoProducts);
}

// ---------- Catalog ----------

/** First visit: create the sample categories. Their id is their name, which is what the sample products point at. */
async function seedCategories() {
  if ((await db.demoCategories.count()) === 0) await db.demoCategories.bulkPut(DEMO_CATEGORIES.map((name) => ({ id: name, name })));
}

export async function demoGetCategories(): Promise<CatalogCategory[]> {
  await seedCategories();
  const categories = await db.demoCategories.toArray();
  return categories.sort((left, right) => left.name.localeCompare(right.name));
}

export async function demoGetCatalog(): Promise<CatalogProduct[]> {
  await seedProducts();
  const [products, categories] = await Promise.all([db.demoProducts.toArray(), demoGetCategories()]);
  return products
    .map((product) => {
      // Sample products were stored with only a category name; newer ones carry categoryId.
      const category = categories.find((row) => row.id === (product.categoryId === undefined ? product.category : product.categoryId));
      return { ...product, categoryId: category?.id ?? null, category: category?.name ?? "Uncategorized" };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

async function assertSkuFree(sku: string, exceptProductId?: string) {
  const clash = await db.demoProducts.where("sku").equals(sku).first();
  if (clash && clash.id !== exceptProductId) throw new Error(`SKU ${sku} is already in use.`);
}

export async function demoCreateProduct(product: NewCatalogProduct) {
  await seedProducts();
  await assertSkuFree(product.sku);
  await db.demoProducts.put({ id: crypto.randomUUID(), name: product.name, sku: product.sku, price: product.price, cost: product.cost, stock: product.stock, categoryId: product.categoryId, category: "" });
}

export async function demoUpdateProduct(productId: string, changes: CatalogProductChanges) {
  await assertSkuFree(changes.sku, productId);
  const updated = await db.demoProducts.update(productId, { name: changes.name, sku: changes.sku, price: changes.price, cost: changes.cost, categoryId: changes.categoryId });
  if (!updated) throw new Error("Product not found.");
}

/** Past sales keep their own copy of the product name, so receipts still read correctly. */
export async function demoDeleteProduct(productId: string) {
  await db.demoProducts.delete(productId);
}

async function assertCategoryNameFree(name: string, exceptCategoryId?: string) {
  const categories = await demoGetCategories();
  if (categories.some((row) => row.id !== exceptCategoryId && row.name.toLowerCase() === name.toLowerCase())) throw new Error(`A category named ${name} already exists.`);
}

export async function demoCreateCategory(name: string) {
  await assertCategoryNameFree(name);
  await db.demoCategories.put({ id: crypto.randomUUID(), name });
}

export async function demoRenameCategory(categoryId: string, name: string) {
  await assertCategoryNameFree(name, categoryId);
  const updated = await db.demoCategories.update(categoryId, { name });
  if (!updated) throw new Error("Category not found.");
}

/** Products in the deleted category are kept and show as Uncategorized. */
export async function demoDeleteCategory(categoryId: string) {
  await db.demoCategories.delete(categoryId);
}

// ---------- Sales ----------

export async function demoRecordSale(payload: SalePayload) {
  await db.transaction("rw", db.demoProducts, db.demoSales, db.demoCustomers, async () => {
    if (await db.demoSales.get(payload.saleId)) return; // Already recorded, e.g. a retried sync.

    const items: SaleDetail["items"] = [];
    for (const line of payload.items) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) throw new Error("A product in this sale no longer exists.");
      if (product.stock < line.quantity) throw new Error(`Not enough stock for ${product.name}.`);
      await db.demoProducts.update(product.id, { stock: product.stock - line.quantity });
      items.push({ productId: product.id, productName: product.name, quantity: line.quantity, unitPrice: line.unitPrice, unitCost: product.cost ?? 0 });
    }

    const customer = payload.customerId ? await db.demoCustomers.get(payload.customerId) : undefined;
    if (payload.customerId && !customer) throw new Error("Customer not found.");
    await db.demoSales.put({ id: payload.saleId, total: payload.total, paymentMethod: payload.paymentMethod, createdAt: new Date().toISOString(), items, customerId: customer?.id ?? null, customerName: customer?.name ?? null, discount: payload.discount ?? 0 });
  });
}

export async function demoGetRecentSales(): Promise<SaleRecord[]> {
  const sales = await db.demoSales.orderBy("createdAt").reverse().limit(50).toArray();
  return sales.map(({ id, total, paymentMethod, createdAt, customerId, customerName, discount }) => ({ id, total, paymentMethod, createdAt, customerId, customerName, discount }));
}

export async function demoGetSaleDetail(saleId: string): Promise<SaleDetail | null> {
  return (await db.demoSales.get(saleId)) ?? null;
}

export async function demoGetSalesInRange(from: Date, to: Date): Promise<SaleDetail[]> {
  // ISO timestamps sort in time order, so a text range on createdAt is a date range.
  return db.demoSales.where("createdAt").between(from.toISOString(), to.toISOString(), true, false).reverse().toArray();
}

// ---------- Inventory ----------

export async function demoGetInventoryMovements(): Promise<InventoryMovement[]> {
  return db.demoMovements.orderBy("createdAt").reverse().limit(50).toArray();
}

export async function demoAdjustInventory(productId: string, quantityDelta: number, reason: string, reference?: string) {
  await db.transaction("rw", db.demoProducts, db.demoMovements, async () => {
    const product = await db.demoProducts.get(productId);
    if (!product) throw new Error("Product not found.");
    if (!Number.isInteger(quantityDelta) || quantityDelta === 0) throw new Error("Enter a whole number other than zero.");
    if (product.stock + quantityDelta < 0) throw new Error(`${product.name} only has ${product.stock} in stock.`);

    await db.demoProducts.update(productId, { stock: product.stock + quantityDelta });
    await db.demoMovements.put({ id: crypto.randomUUID(), productId, productName: product.name, quantityDelta, reason, reference: reference ?? null, createdAt: new Date().toISOString() });
  });
}

// ---------- Production ----------

export async function demoGetProductionBatches(): Promise<ProductionBatch[]> {
  return db.demoBatches.orderBy("createdAt").reverse().limit(50).toArray();
}

export async function demoCreateProductionBatch(inputs: ProductionInputs, results: ProductionResults) {
  await db.demoBatches.put({
    id: crypto.randomUUID(),
    name: inputs.name,
    status: "planned",
    totalUnits: results.totalUnits,
    totalCost: results.grandTotal,
    createdAt: new Date().toISOString(),
    requirements: batchRequirements(results),
    plan: { numScents: inputs.numScents, qty30: inputs.qty30, qty10: inputs.qty10 },
  });
}

export async function demoSetProductionBatchStatus(batchId: string, status: ProductionBatch["status"]) {
  const updated = await db.demoBatches.update(batchId, { status });
  if (!updated) throw new Error("Batch not found.");
}

export async function demoDeleteProductionBatch(batchId: string) {
  await db.demoBatches.delete(batchId);
}

// ---------- Expenses ----------

export async function demoGetExpensesInRange(fromKey: string, toKey: string): Promise<Expense[]> {
  // spentOn is YYYY-MM-DD, so a text range is a date range. Both ends are included.
  const rows = await db.demoExpenses.where("spentOn").between(fromKey, toKey, true, true).toArray();
  return rows.sort((left, right) => right.spentOn.localeCompare(left.spentOn) || right.createdAt.localeCompare(left.createdAt));
}

export async function demoCreateExpense(input: ExpenseInput) {
  await db.demoExpenses.put({ id: crypto.randomUUID(), ...input, createdAt: new Date().toISOString() });
}

export async function demoUpdateExpense(expenseId: string, input: ExpenseInput) {
  const updated = await db.demoExpenses.update(expenseId, input);
  if (!updated) throw new Error("Expense not found.");
}

export async function demoDeleteExpense(expenseId: string) {
  await db.demoExpenses.delete(expenseId);
}

// ---------- Materials and suppliers ----------

/** First visit: a starter set of perfume materials, so production and purchasing can be tried at once. */
async function seedMaterials() {
  if ((await db.demoMaterials.count()) > 0) return;
  await db.demoMaterials.bulkPut([
    { id: "mat-oil-amber", name: "Amber fragrance oil", kind: "oil", unit: "ml", stock: 500, avgCost: 0.09, lowStockAt: 100 },
    { id: "mat-alcohol", name: "Perfumer's alcohol", kind: "alcohol", unit: "ml", stock: 5000, avgCost: 0.0095, lowStockAt: 1000 },
    { id: "mat-bottle30", name: "30ml bottle + sprayer", kind: "bottle30", unit: "pcs", stock: 80, avgCost: 0.6, lowStockAt: 20 },
    { id: "mat-bottle10", name: "10ml sample vial", kind: "bottle10", unit: "pcs", stock: 60, avgCost: 0.25, lowStockAt: 20 },
    { id: "mat-label", name: "Label set", kind: "label", unit: "pcs", stock: 150, avgCost: 0.1, lowStockAt: 30 },
    { id: "mat-box", name: "Outer box", kind: "box", unit: "pcs", stock: 70, avgCost: 0.3, lowStockAt: 20 },
  ]);
}

export async function demoGetMaterials(): Promise<Material[]> {
  await seedMaterials();
  const rows = await db.demoMaterials.toArray();
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

async function assertMaterialNameFree(name: string, exceptId?: string) {
  const rows = await db.demoMaterials.toArray();
  if (rows.some((row) => row.id !== exceptId && row.name.toLowerCase() === name.trim().toLowerCase())) throw new Error(`A material named ${name.trim()} already exists.`);
}

export async function demoCreateMaterial(input: MaterialInput & { stock: number }) {
  await seedMaterials();
  await assertMaterialNameFree(input.name);
  await db.demoMaterials.put({ id: crypto.randomUUID(), ...input, name: input.name.trim() });
}

export async function demoUpdateMaterial(materialId: string, input: MaterialInput) {
  await assertMaterialNameFree(input.name, materialId);
  const updated = await db.demoMaterials.update(materialId, { ...input, name: input.name.trim() });
  if (!updated) throw new Error("Material not found.");
}

export async function demoDeleteMaterial(materialId: string) {
  await db.transaction("rw", db.demoMaterials, db.demoMaterialMovements, async () => {
    await db.demoMaterials.delete(materialId);
    await db.demoMaterialMovements.where("materialId").equals(materialId).delete();
  });
}

export async function demoGetSuppliers(): Promise<Supplier[]> {
  const rows = await db.demoSuppliers.toArray();
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

async function assertSupplierNameFree(name: string, exceptId?: string) {
  const rows = await db.demoSuppliers.toArray();
  if (rows.some((row) => row.id !== exceptId && row.name.toLowerCase() === name.trim().toLowerCase())) throw new Error(`A supplier named ${name.trim()} already exists.`);
}

export async function demoCreateSupplier(input: SupplierInput) {
  await assertSupplierNameFree(input.name);
  await db.demoSuppliers.put({ id: crypto.randomUUID(), name: input.name.trim(), contact: input.contact.trim(), notes: input.notes.trim() });
}

export async function demoUpdateSupplier(supplierId: string, input: SupplierInput) {
  await assertSupplierNameFree(input.name, supplierId);
  const updated = await db.demoSuppliers.update(supplierId, { name: input.name.trim(), contact: input.contact.trim(), notes: input.notes.trim() });
  if (!updated) throw new Error("Supplier not found.");
}

/** Past purchases keep their own copy of the supplier name, so they still read correctly. */
export async function demoDeleteSupplier(supplierId: string) {
  await db.demoSuppliers.delete(supplierId);
}

export async function demoGetMaterialMovements(limit: number): Promise<MaterialMovement[]> {
  return db.demoMaterialMovements.orderBy("createdAt").reverse().limit(limit).toArray();
}

/** Same rules as record_material_movement in Supabase. Call inside a transaction that covers both tables. */
async function applyMaterialMovement(input: MovementInput) {
  const material = await db.demoMaterials.get(input.materialId);
  if (!material) throw new Error("Material not found.");
  if (material.stock + input.quantityDelta < 0) throw new Error(`Only ${material.stock} ${material.unit} of ${material.name} in stock.`);
  const supplier = input.supplierId ? await db.demoSuppliers.get(input.supplierId) : undefined;
  const isPurchase = input.reason === "purchase";
  const unitCost = isPurchase ? Number(input.unitCost) : material.avgCost;
  const nextStock = material.stock + input.quantityDelta;
  // Weighted average: (old stock x old average + bought x price) / new stock.
  const avgCost = isPurchase ? (material.stock * material.avgCost + input.quantityDelta * unitCost) / nextStock : material.avgCost;
  await db.demoMaterials.update(material.id, { stock: nextStock, avgCost });
  await db.demoMaterialMovements.put({
    id: crypto.randomUUID(),
    materialId: material.id,
    materialName: material.name,
    unit: material.unit,
    supplierId: supplier?.id ?? null,
    supplierName: supplier?.name ?? null,
    quantityDelta: input.quantityDelta,
    unitCost,
    reason: input.reason,
    reference: input.reference?.trim() || null,
    createdAt: new Date().toISOString(),
  });
}

export async function demoRecordMaterialMovement(input: MovementInput) {
  await db.transaction("rw", db.demoMaterials, db.demoMaterialMovements, db.demoSuppliers, () => applyMaterialMovement(input));
}

export async function demoCompleteProductionBatch(batchId: string, consumptions: BatchConsumption[], receipts: BatchReceipt[]) {
  await db.transaction("rw", [db.demoBatches, db.demoMaterials, db.demoMaterialMovements, db.demoSuppliers, db.demoProducts, db.demoMovements], async () => {
    const batch = await db.demoBatches.get(batchId);
    if (!batch) throw new Error("Batch not found.");
    if (batch.status !== "planned") throw new Error("Only a planned batch can be completed.");
    for (const line of consumptions) await applyMaterialMovement({ materialId: line.materialId, quantityDelta: -line.quantity, reason: "production", reference: batch.name });
    for (const line of receipts) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) throw new Error("A product in this batch no longer exists.");
      await db.demoProducts.update(product.id, { stock: product.stock + line.quantity });
      await db.demoMovements.put({ id: crypto.randomUUID(), productId: product.id, productName: product.name, quantityDelta: line.quantity, reason: "production_receipt", reference: batch.name, createdAt: new Date().toISOString() });
    }
    await db.demoBatches.update(batchId, { status: "completed" });
  });
}

// ---------- Customers ----------

/** First visit: one member, so the member discount can be tried at the POS straight away. */
async function seedCustomers() {
  if ((await db.demoCustomers.count()) === 0) await db.demoCustomers.put({ id: "cust-sari", name: "Sari Wulandari", phone: "0812 0000 0000", notes: "Loves woody scents", discountPct: 10 });
}

export async function demoGetCustomers(): Promise<Customer[]> {
  await seedCustomers();
  const rows = await db.demoCustomers.toArray();
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

export async function demoCreateCustomer(input: CustomerInput): Promise<Customer> {
  await seedCustomers();
  const customer = { id: crypto.randomUUID(), ...input };
  await db.demoCustomers.put(customer);
  return customer;
}

export async function demoUpdateCustomer(customerId: string, input: CustomerInput) {
  const updated = await db.demoCustomers.update(customerId, input);
  if (!updated) throw new Error("Customer not found.");
}

/** Past sales keep their own copy of the customer's name, so receipts still read correctly. */
export async function demoDeleteCustomer(customerId: string) {
  await db.demoCustomers.delete(customerId);
}

export async function demoGetCustomerSales(): Promise<CustomerSale[]> {
  const sales = await db.demoSales.toArray();
  return sales.filter((sale) => sale.customerId).map((sale) => ({ customerId: sale.customerId as string, total: sale.total, discount: sale.discount ?? 0, createdAt: sale.createdAt }));
}

// ---------- Bundles ----------

/** First visit: a discovery set made of the sample perfumes. */
async function seedBundles() {
  if ((await db.demoBundles.count()) > 0) return;
  await seedProducts();
  await db.demoBundles.put({ id: "bundle-discovery", name: "Discovery trio", price: 150, active: true, items: [{ productId: "amber-50", quantity: 1 }, { productId: "cedar-04", quantity: 1 }, { productId: "fig-12", quantity: 1 }] });
}

export async function demoGetBundles(): Promise<Bundle[]> {
  await seedBundles();
  const rows = await db.demoBundles.toArray();
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

async function assertBundleNameFree(name: string, exceptId?: string) {
  const rows = await db.demoBundles.toArray();
  if (rows.some((row) => row.id !== exceptId && row.name.toLowerCase() === name.toLowerCase())) throw new Error(`A bundle named ${name} already exists.`);
}

export async function demoCreateBundle(input: BundleInput) {
  await seedBundles();
  await assertBundleNameFree(input.name);
  await db.demoBundles.put({ id: crypto.randomUUID(), ...input });
}

export async function demoUpdateBundle(bundleId: string, input: BundleInput) {
  await assertBundleNameFree(input.name, bundleId);
  const updated = await db.demoBundles.update(bundleId, input);
  if (!updated) throw new Error("Bundle not found.");
}

export async function demoDeleteBundle(bundleId: string) {
  await db.demoBundles.delete(bundleId);
}

// ---------- Team ----------

export async function demoGetTeamMembers(): Promise<TeamMember[]> {
  if ((await db.demoMembers.count()) === 0) await db.demoMembers.put({ userId: DEMO_USER_ID, role: DEMO_ROLE });
  return db.demoMembers.toArray();
}

export async function demoSetTeamMemberRole(userId: string, role: StoreRole) {
  if (userId === DEMO_USER_ID && role !== "owner") throw new Error("The demo owner must stay an owner.");
  await db.demoMembers.put({ userId, role });
}

export async function demoRemoveTeamMember(userId: string) {
  if (userId === DEMO_USER_ID) throw new Error("You cannot remove yourself from the team.");
  await db.demoMembers.delete(userId);
}
