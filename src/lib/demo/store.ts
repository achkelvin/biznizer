// Demo store: a stand-in for Supabase that keeps everything in this browser (IndexedDB).
//
// It is used only when NEXT_PUBLIC_AUTH_DISABLED=true (see isAuthDisabled in src/lib/env.ts).
// Each repository checks that flag first and calls the matching function here instead of
// Supabase, so every feature can be tried with no login and no database. Nothing written
// here ever reaches Supabase, and clearing the browser's site data resets it.

import { demoProducts } from "@/lib/catalog/demo-products";
import type { CatalogCategory, CatalogProductChanges, NewCatalogProduct } from "@/lib/catalog/repository";
import type { Bundle, BundleInput } from "@/lib/bundles/repository";
import type { CapitalInput, CapitalMove } from "@/lib/capital/repository";
import type { Payable, PayableInput, Receivable } from "@/lib/debts/repository";
import { localDateKey } from "@/lib/reports/summary";
import { DEFAULT_SETTINGS, shopClock, voucherProblem, type StoreSettings, type Voucher, type VoucherInput } from "@/lib/settings/repository";
import type { Shift, ShiftDetail, SalePayment } from "@/lib/shifts/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { pointsEarned, type Customer, type CustomerInput, type CustomerSale, type LoyaltySettings } from "@/lib/customers/repository";
import type { Expense, ExpenseInput } from "@/lib/expenses/repository";
import type { InventoryMovement } from "@/lib/inventory/repository";
import { documentTotals, type DocumentKind, type Invoice, type InvoiceInput, type InvoiceLine, type InvoiceView, type QuoteStatus } from "@/lib/invoices/repository";
import { sortLines, type StockCount, type StockCountLine } from "@/lib/stock-counts/repository";
import type { PriceLevel } from "@/lib/price-lists/repository";
import { bestPromo, DEFAULT_STAMPS, freeUnits, normalizePromo, promoPrice, promoStatus, splitFree, stampsEarned, type OfferLine, type ProductPromo, type PromoInput, type StampSettings } from "@/lib/promos/repository";
import { deliveryFeeFor, normalizePhone, onlineTotals, type OnlineListing, type OnlineOrder, type OnlineOrderLine, type OnlineStoreSettings, type OrderInput, type PublicOrder, type Storefront } from "@/lib/online-store/repository";
import { commissionFor, type Partner, type PartnerInput, type PartnerPayout, type PartnerSale, type PayoutInput } from "@/lib/partners/repository";
import { lineLeft, type Consignment, type ConsignmentInput, type LineQuantity } from "@/lib/consignment/repository";
import type { AssetInput, DisposalAccount, FixedAsset } from "@/lib/assets/repository";
import { MAIN_SHOP, type Location, type LocationInput, type LocationStockRow, type StockTransfer, type TransferInput } from "@/lib/locations/repository";
import type { AccountingSources, ManualEntry } from "@/lib/accounting/journal";
import { DEFAULT_PAY, type Attendance, type AttendanceInput, type Staff, type StaffInput, type StaffPay } from "@/lib/staff/repository";
import type { PayrollRun, Payslip } from "@/lib/staff/payroll";
import { sortTiers, type CustomerTier, type TierInput } from "@/lib/tiers/repository";
import { offlineDatabase } from "@/lib/offline/database";
import { blendedCost, type ProductionInputs, type ProductionResults } from "@/lib/production/calculator";
import type { Material, MaterialInput, MaterialMovement, MovementInput, Supplier, SupplierInput } from "@/lib/materials/repository";
import { batchRequirements, type BatchConsumption, type BatchReceipt, type ProductionBatch } from "@/lib/production/repository";
import type { SaleDetail, SaleRecord } from "@/lib/sales/history";
import { refundLeft, returnableItems, taxInRefund, type ReturnInput, type SaleReturn } from "@/lib/sales/returns";
import type { PaymentMethod, SalePayload } from "@/lib/sales/repository";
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
  await db.demoLocationStock.where("productId").equals(productId).delete();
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
  await db.transaction("rw", [db.demoProducts, db.demoSales, db.demoCustomers, db.demoSettings, db.demoStampSettings, db.demoVouchers, db.demoShifts, db.demoPayments, db.demoPartners, db.demoConsignments, db.demoLocations, db.demoLocationStock], async () => {
    if (await db.demoSales.get(payload.saleId)) return; // Already recorded, e.g. a retried sync.

    // Same consignment rules as record_sale in Supabase: the goods are at the partner's, not on the shelf.
    const consignment = payload.consignmentId ? await db.demoConsignments.get(payload.consignmentId) : undefined;
    if (payload.consignmentId) {
      if (!consignment || consignment.direction !== "out") throw new Error("Consignment not found.");
      if (consignment.closedAt) throw new Error(`Consignment ${consignment.reference} is already settled.`);
      if ((payload.customerId ?? null) !== consignment.partyId) throw new Error("A consignment sale must be to the customer holding the goods.");
      if ((payload.pointsRedeemed ?? 0) > 0 || (payload.stampCards ?? 0) > 0) throw new Error("Points and stamp cards cannot be used on a consignment sale.");
    }
    const consignedLines = consignment ? consignment.lines.map((line) => ({ ...line })) : [];
    // Same location rules as record_sale in Supabase: a branch sells from its own stock.
    const place = await requireDemoBranch(payload.locationId ?? MAIN_SHOP);
    const consignedMoves: Consignment["moves"] = [];

    const items: SaleDetail["items"] = [];
    for (const line of payload.items) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) throw new Error("A product in this sale no longer exists.");
      if (consignment) {
        const held = consignedLines.find((row) => row.productId === line.productId);
        if (!held || lineLeft(held) < line.quantity) throw new Error(`More than the partner still holds of ${product.name}.`);
        held.sold += line.quantity;
        consignedMoves.push({ id: crypto.randomUUID(), lineId: held.id, kind: "sold", quantity: line.quantity, saleId: payload.saleId, payableId: null, createdAt: new Date().toISOString() });
      } else {
        if (product.stock < line.quantity) throw new Error(`Not enough stock for ${product.name}.`);
        if (place) {
          const here = await locationQuantity(place.id, product.id);
          if (here < line.quantity) throw new Error(`Not enough ${product.name} at ${place.name}.`);
          await setLocationQuantity(place.id, product.id, here - line.quantity);
        } else if ((await mainStock(product)) < line.quantity) {
          throw new Error(`Not enough ${product.name} at the main shop: the rest is at other locations.`);
        }
        await db.demoProducts.update(product.id, { stock: product.stock - line.quantity });
      }
      items.push({ productId: product.id, productName: product.name, quantity: line.quantity, unitPrice: line.unitPrice, unitCost: product.cost ?? 0 });
    }

    const customer = payload.customerId ? await db.demoCustomers.get(payload.customerId) : undefined;
    if (payload.customerId && !customer) throw new Error("Customer not found.");

    // Same voucher and pay-later rules as record_sale in Supabase.
    const itemsTotal = payload.items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
    if (payload.voucherCode) {
      const voucher = (await db.demoVouchers.toArray()).find((row) => row.code.toUpperCase() === payload.voucherCode?.toUpperCase());
      if (voucherProblem(voucher, itemsTotal, localDateKey(new Date()))) throw new Error(`Voucher ${payload.voucherCode} cannot be used on this sale.`);
    }
    const paid = payload.paid !== false;
    if (!paid && !customer) throw new Error("Pay later needs a customer.");
    const shift = await findOpenShift(place?.id ?? MAIN_SHOP);

    // Same points rules as record_sale in Supabase.
    const loyalty = await readLoyalty();
    const redeemed = payload.pointsRedeemed ?? 0;
    const balance = customer?.points ?? 0;
    if (redeemed > 0) {
      if (!customer) throw new Error("Points can only be used by a customer.");
      if (!loyalty.enabled) throw new Error("Loyalty points are switched off.");
      if (balance < redeemed) throw new Error(`${customer.name} only has ${balance} points.`);
    }
    const pointsDiscount = redeemed > 0 ? roundMoney(redeemed * loyalty.pointValue) : 0;
    // Points are earned on what was spent, not on the tax.
    // A shop paying for consigned goods is not a shopper: no points or stamps.
    const earned = customer && !consignment ? pointsEarned(payload.total - (payload.tax ?? 0), loyalty) : 0;
    if (customer && (redeemed > 0 || earned > 0)) await db.demoCustomers.update(customer.id, { points: balance - redeemed + earned });

    // Same stamp card rules as record_sale in Supabase.
    const stampRules = await readStamps();
    const cards = payload.stampCards ?? 0;
    const stampBalance = customer?.stamps ?? 0;
    const stampDiscount = cards > 0 ? roundMoney(payload.stampDiscount ?? 0) : 0;
    if (cards < 0) throw new Error("Stamp cards used cannot be negative.");
    if (cards > 0) {
      if (!customer) throw new Error("Stamp cards can only be used by a customer.");
      if (!stampRules.enabled) throw new Error("Stamp cards are switched off.");
      if (stampBalance < cards * stampRules.stampsNeeded) throw new Error(`${customer.name} only has ${stampBalance} stamps.`);
      if (stampDiscount < 0 || stampDiscount > cards * stampRules.reward) throw new Error("The stamp card discount is more than the card is worth.");
      if (pointsDiscount + (payload.voucherDiscount ?? 0) + stampDiscount > (payload.discount ?? 0) + 0.5) throw new Error("The discount does not cover the stamp card.");
    } else if (payload.stampDiscount) {
      throw new Error("A stamp card discount needs a stamp card.");
    }
    const stampsGot = customer && !consignment ? stampsEarned(payload.items.reduce((sum, line) => sum + line.quantity, 0), payload.total - (payload.tax ?? 0), stampRules) : 0;
    const stampsUsed = cards * stampRules.stampsNeeded;
    if (customer && (stampsUsed > 0 || stampsGot > 0)) await db.demoCustomers.update(customer.id, { stamps: stampBalance - stampsUsed + stampsGot });

    // Same commission rule as record_sale in Supabase: on what was spent before tax.
    const partner = payload.partnerId ? await db.demoPartners.get(payload.partnerId) : undefined;
    if (payload.partnerId && !partner) throw new Error("Partner not found.");
    if (partner && !partner.active) throw new Error(`Partner ${partner.name} is switched off.`);
    const partnerCommission = partner ? commissionFor(payload.total - (payload.tax ?? 0), partner) : 0;

    await db.demoSales.put({ id: payload.saleId, total: payload.total, paymentMethod: payload.paymentMethod, createdAt: new Date().toISOString(), items, customerId: customer?.id ?? null, customerName: customer?.name ?? null, discount: payload.discount ?? 0, pointsEarned: earned, pointsRedeemed: redeemed, pointsDiscount, stampsEarned: stampsGot, stampsRedeemed: stampsUsed, stampDiscount,
      note: payload.note ?? "", voucherCode: payload.voucherCode ?? null, voucherDiscount: payload.voucherDiscount ?? 0, tax: payload.tax ?? 0, rounding: payload.rounding ?? 0,
      paidAmount: paid ? payload.total : 0, dueOn: paid ? null : payload.dueOn ?? null, shiftId: shift?.id ?? null,
      partnerId: partner?.id ?? null, partnerName: partner?.name ?? null, partnerCommission, consignmentId: consignment?.id ?? null, locationId: place?.id ?? null });
    if (paid && payload.total > 0) await db.demoPayments.put({ id: crypto.randomUUID(), saleId: payload.saleId, amount: payload.total, method: payload.paymentMethod, paidAt: new Date().toISOString(), shiftId: shift?.id ?? null });
    if (consignment) {
      const settled = consignedLines.every((line) => lineLeft(line) === 0);
      await db.demoConsignments.put({ ...consignment, lines: consignedLines, moves: [...consignment.moves, ...consignedMoves], closedAt: settled ? new Date().toISOString() : null });
    }
  });
}

export async function demoGetRecentSales(): Promise<SaleRecord[]> {
  const sales = await db.demoSales.orderBy("createdAt").reverse().limit(50).toArray();
  // Everything but the items, which the sales list does not need.
  return sales.map((sale) => ({ ...sale, items: undefined }));
}

export async function demoGetSaleDetail(saleId: string): Promise<SaleDetail | null> {
  const sale = await db.demoSales.get(saleId);
  if (!sale) return null;
  // The phone is looked up now, so the WhatsApp button uses the customer's current number.
  const customer = sale.customerId ? await db.demoCustomers.get(sale.customerId) : undefined;
  const place = sale.locationId ? await db.demoLocations.get(sale.locationId) : undefined;
  return { ...sale, customerPhone: customer?.phone ?? null, locationName: place?.name ?? null };
}

export async function demoGetSalesInRange(from: Date, to: Date): Promise<SaleDetail[]> {
  // ISO timestamps sort in time order, so a text range on createdAt is a date range.
  return db.demoSales.where("createdAt").between(from.toISOString(), to.toISOString(), true, false).reverse().toArray();
}

// ---------- Returns ----------

export async function demoGetSaleReturns(saleId: string): Promise<SaleReturn[]> {
  return db.demoReturns.where("saleId").equals(saleId).sortBy("createdAt");
}

export async function demoGetRefundTotals(saleIds: string[]): Promise<Record<string, number>> {
  const rows = await db.demoReturns.where("saleId").anyOf(saleIds).toArray();
  return rows.reduce<Record<string, number>>((totals, row) => ({ ...totals, [row.saleId]: (totals[row.saleId] ?? 0) + row.refund }), {});
}

export async function demoGetReturnsInRange(from: Date, to: Date): Promise<SaleReturn[]> {
  return db.demoReturns.where("createdAt").between(from.toISOString(), to.toISOString(), true, false).reverse().toArray();
}

/** Same rules as return_sale in Supabase. */
export async function demoReturnSale(returnId: string, input: ReturnInput): Promise<string> {
  return db.transaction("rw", [db.demoSales, db.demoReturns, db.demoProducts, db.demoLocationStock, db.demoMovements, db.demoCustomers, db.demoShifts], async () => {
    const existing = await db.demoReturns.get(returnId);
    if (existing) return existing.number; // Sent twice: the first one stands.
    const sale = await db.demoSales.get(input.saleId);
    if (!sale) throw new Error("Sale not found.");
    if (sale.consignmentId) throw new Error("These goods were sold by a consignment partner: take them back on the Consignment page.");
    const owed = sale.total - (sale.paidAmount ?? sale.total);
    if (owed > 0.5) throw new Error(`This sale still has ${owed} owed: record its payment before taking goods back.`);

    const earlier = await db.demoReturns.where("saleId").equals(sale.id).toArray();
    const onSale = new Map(returnableItems(sale, earlier).map((row) => [row.productId, row]));
    const wanted = new Map<string, number>();
    for (const item of input.items) wanted.set(item.productId, (wanted.get(item.productId) ?? 0) + item.quantity);
    const items: SaleReturn["items"] = [];
    for (const [productId, quantity] of wanted) {
      const row = onSale.get(productId);
      if (!row) throw new Error("That product is not on this sale.");
      if (quantity > row.left) throw new Error(`Only ${row.left} of ${row.productName} can still be returned.`);
      const lines = sale.items.filter((line) => line.productId === productId);
      const unitCost = roundMoney(lines.reduce((sum, line) => sum + line.quantity * (line.unitCost ?? 0), 0) / row.sold);
      items.push({ productId, productName: row.productName, quantity, unitPrice: row.unitPrice, unitCost });
    }
    const available = refundLeft(sale, earlier);
    if (input.refund > available + 0.005) throw new Error(`The refund is more than the ${available} left to give back on this sale.`);

    const numbers = (await db.demoReturns.toArray()).map((row) => Number(row.number.replace(/\D/g, "")) || 0);
    const number = `RET-${String(Math.max(0, ...numbers) + 1).padStart(4, "0")}`;
    const now = new Date().toISOString();
    const goodsValue = roundMoney(items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0));

    if (input.restock) {
      for (const item of items) {
        const product = await db.demoProducts.get(item.productId);
        if (!product) continue;
        await db.demoProducts.update(product.id, { stock: product.stock + item.quantity });
        if (sale.locationId) await setLocationQuantity(sale.locationId, product.id, (await locationQuantity(sale.locationId, product.id)) + item.quantity);
        await db.demoMovements.put({ id: crypto.randomUUID(), productId: product.id, productName: product.name, quantityDelta: item.quantity, reason: "sale_return", reference: number, createdAt: now, locationId: sale.locationId ?? null });
      }
    }

    // Points and partner commission go back in proportion to the goods returned.
    const itemsTotal = sale.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    let pointsBack = 0;
    let commissionBack = 0;
    if (itemsTotal > 0) {
      const earned = sale.pointsEarned ?? 0;
      const customer = sale.customerId ? await db.demoCustomers.get(sale.customerId) : undefined;
      if (customer && earned > 0) {
        const givenBack = earlier.reduce((sum, row) => sum + row.pointsBack, 0);
        // Points already spent cannot be taken back.
        pointsBack = Math.max(0, Math.min(Math.round((earned * goodsValue) / itemsTotal), earned - givenBack, customer.points));
        if (pointsBack > 0) await db.demoCustomers.update(customer.id, { points: customer.points - pointsBack });
      }
      const commission = sale.partnerCommission ?? 0;
      if (sale.partnerId && commission > 0) {
        const takenBack = earlier.reduce((sum, row) => sum + row.commissionBack, 0);
        commissionBack = Math.max(0, Math.min(Math.round(((commission + takenBack) * goodsValue) / itemsTotal), commission));
        if (commissionBack > 0) await db.demoSales.update(sale.id, { partnerCommission: commission - commissionBack });
      }
    }

    // A cash refund comes out of the till open at the sale's shop.
    const shift = input.refundMethod === "cash" ? await findOpenShift(sale.locationId ?? MAIN_SHOP) : undefined;
    await db.demoReturns.put({
      id: returnId, saleId: sale.id, number, goodsValue, refund: input.refund, refundMethod: input.refundMethod, taxBack: taxInRefund(sale, input.refund),
      restock: input.restock, reason: input.reason, pointsBack, commissionBack, locationId: sale.locationId ?? null, shiftId: shift?.id ?? null, createdAt: now, items,
    });
    return number;
  });
}

// ---------- Inventory ----------

export async function demoGetInventoryMovements(): Promise<InventoryMovement[]> {
  return db.demoMovements.orderBy("createdAt").reverse().limit(50).toArray();
}

/** Same rules as adjust_inventory in Supabase: one place's stock and the total move together. */
export async function demoAdjustInventory(productId: string, quantityDelta: number, reason: string, reference?: string, locationId: string = MAIN_SHOP) {
  await db.transaction("rw", [db.demoProducts, db.demoMovements, db.demoLocations, db.demoLocationStock], async () => {
    const product = await db.demoProducts.get(productId);
    if (!product) throw new Error("Product not found.");
    if (!Number.isInteger(quantityDelta) || quantityDelta === 0) throw new Error("Enter a whole number other than zero.");
    if (product.stock + quantityDelta < 0) throw new Error(`${product.name} only has ${product.stock} in stock.`);
    if (locationId) {
      const place = await db.demoLocations.get(locationId);
      if (!place) throw new Error("Location not found.");
      const here = await locationQuantity(locationId, productId);
      if (here + quantityDelta < 0) throw new Error(`That would leave ${place.name} below zero: it has ${here}.`);
      await setLocationQuantity(locationId, productId, here + quantityDelta);
    } else if (quantityDelta < 0 && (await mainStock(product)) + quantityDelta < 0) {
      throw new Error(`Not enough ${product.name} at the main shop: the rest is at other locations.`);
    }

    await db.demoProducts.update(productId, { stock: product.stock + quantityDelta });
    await db.demoMovements.put({ id: crypto.randomUUID(), productId, productName: product.name, quantityDelta, reason, reference: reference ?? null, createdAt: new Date().toISOString(), locationId: locationId || null });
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
    plannedCosts: { oil: results.oilCostTotal, alcohol: results.alcoholCostTotal, bottle30: results.bottle30CostTotal, bottle10: results.bottle10CostTotal, label: results.labelCostTotal, box: results.boxCostTotal },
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
  // A partner payout goes with its expense, as in Supabase.
  await db.transaction("rw", db.demoExpenses, db.demoPartnerPayouts, async () => {
    await db.demoExpenses.delete(expenseId);
    await db.demoPartnerPayouts.filter((row) => row.expenseId === expenseId).delete();
  });
}

// ---------- Materials and suppliers ----------

/** First visit: a starter set of perfume materials, so production and purchasing can be tried at once. */
async function seedMaterials() {
  if ((await db.demoMaterials.count()) > 0) return;
  await db.demoMaterials.bulkPut([
    { id: "mat-oil-amber", name: "Amber fragrance oil", kind: "oil", unit: "ml", stock: 500, avgCost: 1500, lowStockAt: 100 },
    { id: "mat-alcohol", name: "Perfumer's alcohol", kind: "alcohol", unit: "ml", stock: 5000, avgCost: 150, lowStockAt: 1000 },
    { id: "mat-bottle30", name: "30ml bottle + sprayer", kind: "bottle30", unit: "pcs", stock: 80, avgCost: 9000, lowStockAt: 20 },
    { id: "mat-bottle10", name: "10ml sample vial", kind: "bottle10", unit: "pcs", stock: 60, avgCost: 4000, lowStockAt: 20 },
    { id: "mat-label", name: "Label set", kind: "label", unit: "pcs", stock: 150, avgCost: 1500, lowStockAt: 30 },
    { id: "mat-box", name: "Outer box", kind: "box", unit: "pcs", stock: 70, avgCost: 5000, lowStockAt: 20 },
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

/** Same rules as record_material_movement in Supabase. Call inside a transaction that covers both tables. Returns the movement's id. */
async function applyMaterialMovement(input: MovementInput): Promise<string> {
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
  const movementId = crypto.randomUUID();
  await db.demoMaterialMovements.put({
    id: movementId,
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
  return movementId;
}

export async function demoRecordMaterialMovement(input: MovementInput): Promise<string> {
  return db.transaction("rw", db.demoMaterials, db.demoMaterialMovements, db.demoSuppliers, () => applyMaterialMovement(input));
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
      // Same rule as complete_production_batch: average the new unit cost with the stock on hand.
      const cost = line.unitCost === undefined ? product.cost : roundMoney(blendedCost(product.cost ?? 0, product.stock, line.quantity, line.unitCost));
      await db.demoProducts.update(product.id, { stock: product.stock + line.quantity, cost });
      await db.demoMovements.put({ id: crypto.randomUUID(), productId: product.id, productName: product.name, quantityDelta: line.quantity, reason: "production_receipt", reference: batch.name, createdAt: new Date().toISOString() });
    }
    await db.demoBatches.update(batchId, { status: "completed" });
  });
}

// ---------- Customers ----------

/** First visit: one member, so the member discount can be tried at the POS straight away. */
async function seedCustomers() {
  if ((await db.demoCustomers.count()) === 0) await db.demoCustomers.put({ id: "cust-sari", name: "Sari Wulandari", phone: "0812 0000 0000", notes: "Loves woody scents", discountPct: 10, points: 0, tierId: null, stamps: 0 });
}

export async function demoGetCustomers(): Promise<Customer[]> {
  await seedCustomers();
  const rows = await db.demoCustomers.toArray();
  // Customers saved before points, tiers or stamps existed have no balance or tier yet.
  return rows.map((row) => ({ ...row, points: row.points ?? 0, tierId: row.tierId ?? null, stamps: row.stamps ?? 0 })).sort((left, right) => left.name.localeCompare(right.name));
}

export async function demoCreateCustomer(input: CustomerInput): Promise<Customer> {
  await seedCustomers();
  const customer = { id: crypto.randomUUID(), ...input, tierId: input.tierId ?? null, points: 0, stamps: 0 };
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

// ---------- Loyalty points ----------

/** Demo mode starts with points switched on: 1 point per Rp 10.000 spent, each point worth Rp 100 (1% back). */
const DEMO_LOYALTY: LoyaltySettings = { enabled: true, spendPerPoint: 10000, pointValue: 100 };

/** Money is stored in whole rupiah. */
function roundMoney(value: number) {
  return Math.round(value);
}

async function readLoyalty(): Promise<LoyaltySettings> {
  const row = await db.demoSettings.get("loyalty");
  return row ? { enabled: row.enabled, spendPerPoint: row.spendPerPoint, pointValue: row.pointValue } : DEMO_LOYALTY;
}

export async function demoGetLoyaltySettings(): Promise<LoyaltySettings> {
  return readLoyalty();
}

export async function demoSaveLoyaltySettings(settings: LoyaltySettings) {
  await db.demoSettings.put({ id: "loyalty", ...settings });
}

// ---------- Bundles ----------

/** First visit: a discovery set made of the sample perfumes. */
async function seedBundles() {
  if ((await db.demoBundles.count()) > 0) return;
  await seedProducts();
  await db.demoBundles.put({ id: "bundle-discovery", name: "Discovery trio", price: 850000, active: true, items: [{ productId: "amber-50", quantity: 1 }, { productId: "cedar-04", quantity: 1 }, { productId: "fig-12", quantity: 1 }] });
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

// ---------- Store settings and vouchers ----------

export async function demoGetStoreSettings(): Promise<StoreSettings> {
  const row = await db.demoStoreSettings.get("store");
  // Settings saved before invoices existed have no invoice fields yet.
  return row ? { taxPct: row.taxPct, roundingStep: row.roundingStep, receiptFooter: row.receiptFooter, invoiceHeader: row.invoiceHeader ?? "", invoiceNotes: row.invoiceNotes ?? "", invoiceDueDays: row.invoiceDueDays ?? DEFAULT_SETTINGS.invoiceDueDays, timeZone: row.timeZone ?? DEFAULT_SETTINGS.timeZone } : DEFAULT_SETTINGS;
}

export async function demoSaveStoreSettings(settings: StoreSettings) {
  await db.demoStoreSettings.put({ id: "store", ...settings });
}

/** First visit: one welcome voucher, so vouchers can be tried at the POS straight away. */
async function seedVouchers() {
  if ((await db.demoVouchers.count()) === 0) await db.demoVouchers.put({ id: "voucher-welcome", code: "WELCOME10", name: "New customer 10% off", kind: "percent", value: 10, minOrder: 200000, expiresOn: null, active: true });
}

export async function demoGetVouchers(): Promise<Voucher[]> {
  await seedVouchers();
  const rows = await db.demoVouchers.toArray();
  return rows.sort((left, right) => left.code.localeCompare(right.code));
}

async function assertVoucherCodeFree(code: string, exceptId?: string) {
  const rows = await db.demoVouchers.toArray();
  if (rows.some((row) => row.id !== exceptId && row.code.toUpperCase() === code.toUpperCase())) throw new Error(`A voucher with code ${code} already exists.`);
}

export async function demoCreateVoucher(input: VoucherInput) {
  await seedVouchers();
  await assertVoucherCodeFree(input.code);
  await db.demoVouchers.put({ id: crypto.randomUUID(), ...input });
}

export async function demoUpdateVoucher(voucherId: string, input: VoucherInput) {
  await assertVoucherCodeFree(input.code, voucherId);
  const updated = await db.demoVouchers.update(voucherId, input);
  if (!updated) throw new Error("Voucher not found.");
}

export async function demoDeleteVoucher(voucherId: string) {
  await db.demoVouchers.delete(voucherId);
}

// ---------- Cash shifts ----------

/** The shift open at a shop ("" is the main shop). Shifts saved before locations have none: the main shop. */
async function findOpenShift(locationId: string = MAIN_SHOP) {
  return (await db.demoShifts.toArray()).find((shift) => shift.closedAt === null && (shift.locationId ?? MAIN_SHOP) === locationId);
}

export async function demoGetOpenShift(locationId: string = MAIN_SHOP): Promise<Shift | null> {
  return (await findOpenShift(locationId)) ?? null;
}

export async function demoGetShifts(limit: number): Promise<Shift[]> {
  return db.demoShifts.orderBy("openedAt").reverse().limit(limit).toArray();
}

export async function demoGetShiftDetail(shiftId: string): Promise<ShiftDetail | null> {
  const shift = await db.demoShifts.get(shiftId);
  if (!shift) return null;
  const [payments, cashMoves, sales, returns] = await Promise.all([
    db.demoPayments.where("shiftId").equals(shiftId).toArray(),
    db.demoCashMoves.where("shiftId").equals(shiftId).sortBy("createdAt"),
    db.demoSales.toArray(),
    db.demoReturns.where("shiftId").equals(shiftId).sortBy("createdAt"),
  ]);
  return {
    shift,
    payments,
    cashMoves,
    refunds: returns.map((row) => ({ id: row.id, saleId: row.saleId, number: row.number, amount: row.refund, method: row.refundMethod, createdAt: row.createdAt })),
    sales: sales.filter((sale) => sale.shiftId === shiftId).map((sale) => ({ total: sale.total, discount: sale.discount ?? 0, tax: sale.tax ?? 0, paidAmount: sale.paidAmount ?? sale.total })),
  };
}

export async function demoOpenShift(openingCash: number, locationId: string = MAIN_SHOP) {
  await db.transaction("rw", db.demoShifts, db.demoLocations, async () => {
    await requireDemoBranch(locationId);
    if (await findOpenShift(locationId)) throw new Error("A shift is already open here.");
    await db.demoShifts.put({ id: crypto.randomUUID(), openedAt: new Date().toISOString(), openingCash, closedAt: null, countedCash: null, expectedCash: null, note: "", locationId: locationId || null });
  });
}

export async function demoAddCashMove(amount: number, reason: string, locationId: string = MAIN_SHOP) {
  await db.transaction("rw", db.demoShifts, db.demoCashMoves, async () => {
    const shift = await findOpenShift(locationId);
    if (!shift) throw new Error("Open a shift first.");
    await db.demoCashMoves.put({ id: crypto.randomUUID(), shiftId: shift.id, amount, reason, createdAt: new Date().toISOString() });
  });
}

/** Same rule as close_shift in Supabase: expected = opening cash + cash payments + cash moves - cash refunds. */
export async function demoCloseShift(countedCash: number, note: string, locationId: string = MAIN_SHOP) {
  await db.transaction("rw", [db.demoShifts, db.demoCashMoves, db.demoPayments, db.demoReturns], async () => {
    const shift = await findOpenShift(locationId);
    if (!shift) throw new Error("No shift is open here.");
    const payments = await db.demoPayments.where("shiftId").equals(shift.id).toArray();
    const moves = await db.demoCashMoves.where("shiftId").equals(shift.id).toArray();
    const refunds = await db.demoReturns.where("shiftId").equals(shift.id).toArray();
    const expectedCash = shift.openingCash + payments.filter((payment) => payment.method === "cash").reduce((sum, payment) => sum + payment.amount, 0) + moves.reduce((sum, move) => sum + move.amount, 0)
      - refunds.filter((row) => row.refundMethod === "cash").reduce((sum, row) => sum + row.refund, 0);
    await db.demoShifts.update(shift.id, { closedAt: new Date().toISOString(), countedCash, expectedCash, note });
  });
}

// ---------- Money owed ----------

export async function demoGetReceivables(): Promise<Receivable[]> {
  const sales = await db.demoSales.orderBy("createdAt").toArray();
  return sales
    .filter((sale) => (sale.paidAmount ?? sale.total) < sale.total - 0.5)
    .map((sale) => ({ saleId: sale.id, createdAt: sale.createdAt, customerId: sale.customerId ?? null, customerName: sale.customerName ?? null, total: sale.total, paid: sale.paidAmount ?? sale.total, dueOn: sale.dueOn ?? null }));
}

export async function demoGetSalePayments(saleId: string): Promise<SalePayment[]> {
  const rows = await db.demoPayments.where("saleId").equals(saleId).toArray();
  return rows.sort((left, right) => left.paidAt.localeCompare(right.paidAt));
}

/** Same rules as record_sale_payment in Supabase. */
export async function demoRecordSalePayment(saleId: string, amount: number, method: PaymentMethod, locationId: string = MAIN_SHOP) {
  await db.transaction("rw", db.demoSales, db.demoPayments, db.demoShifts, async () => {
    const sale = await db.demoSales.get(saleId);
    if (!sale) throw new Error("Sale not found.");
    const paid = sale.paidAmount ?? sale.total;
    const owed = sale.total - paid;
    if (amount <= 0 || amount > owed + 0.5) throw new Error(`Payment must be between zero and the ${owed} still owed.`);
    const shift = await findOpenShift(locationId);
    await db.demoPayments.put({ id: crypto.randomUUID(), saleId, amount, method, paidAt: new Date().toISOString(), shiftId: shift?.id ?? null });
    const nowPaid = paid + amount;
    await db.demoSales.update(saleId, { paidAmount: nowPaid, dueOn: nowPaid >= sale.total ? null : sale.dueOn ?? null });
  });
}

export async function demoGetPayables(includePaid: boolean): Promise<Payable[]> {
  const rows = await db.demoPayables.orderBy("createdAt").reverse().toArray();
  return includePaid ? rows : rows.filter((row) => row.paid < row.amount - 0.5);
}

export async function demoCreatePayable(input: PayableInput) {
  const supplier = input.supplierId ? await db.demoSuppliers.get(input.supplierId) : undefined;
  await db.demoPayables.put({ id: crypto.randomUUID(), ...input, supplierName: supplier?.name ?? null, paid: 0, createdAt: new Date().toISOString() });
}

export async function demoDeletePayable(payableId: string) {
  await db.transaction("rw", db.demoPayables, db.demoPayablePayments, async () => {
    await db.demoPayables.delete(payableId);
    await db.demoPayablePayments.where("payableId").equals(payableId).delete();
  });
}

/** Same rules as pay_payable in Supabase. */
export async function demoPayPayable(payableId: string, amount: number, method: PaymentMethod) {
  await db.transaction("rw", db.demoPayables, db.demoPayablePayments, async () => {
    const payable = await db.demoPayables.get(payableId);
    if (!payable) throw new Error("Bill not found.");
    const owed = payable.amount - payable.paid;
    if (amount <= 0 || amount > owed + 0.5) throw new Error(`Payment must be between zero and the ${owed} still owed.`);
    await db.demoPayablePayments.put({ id: crypto.randomUUID(), payableId, amount, method, paidAt: new Date().toISOString() });
    await db.demoPayables.update(payableId, { paid: payable.paid + amount });
  });
}

// ---------- Owner's capital ----------

export async function demoGetCapitalMoves(): Promise<CapitalMove[]> {
  const rows = await db.demoCapital.toArray();
  return rows.sort((left, right) => right.movedOn.localeCompare(left.movedOn) || right.createdAt.localeCompare(left.createdAt));
}

export async function demoCreateCapitalMove(input: CapitalInput) {
  await db.demoCapital.put({ id: crypto.randomUUID(), ...input, createdAt: new Date().toISOString() });
}

export async function demoDeleteCapitalMove(moveId: string) {
  await db.demoCapital.delete(moveId);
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

// ---------- Invoices and quotes ----------

/** The next free number for this kind and year, like next_invoice_number in Supabase. */
function nextDocumentNumber(rows: Invoice[], kind: DocumentKind) {
  const prefix = `${kind === "quote" ? "QUO" : "INV"}-${localDateKey(new Date()).slice(0, 4)}-`;
  const last = rows.filter((row) => row.kind === kind && row.number.startsWith(prefix)).reduce((max, row) => Math.max(max, Number(row.number.slice(prefix.length)) || 0), 0);
  return `${prefix}${String(last + 1).padStart(4, "0")}`;
}

/** Adds what is paid so far (from the sale) and, for quotes, the invoice made from it. */
async function viewInvoices(rows: Invoice[]): Promise<InvoiceView[]> {
  const all = await db.demoInvoices.toArray();
  const views: InvoiceView[] = [];
  for (const row of rows) {
    const sale = row.saleId ? await db.demoSales.get(row.saleId) : undefined;
    const made = row.kind === "quote" ? all.find((other) => other.sourceQuoteId === row.id) : undefined;
    views.push({ ...row, paidAmount: sale ? sale.paidAmount ?? sale.total : 0, madeInvoice: made ? { id: made.id, number: made.number } : null });
  }
  return views;
}

export async function demoGetInvoices(): Promise<InvoiceView[]> {
  return viewInvoices(await db.demoInvoices.orderBy("createdAt").reverse().limit(200).toArray());
}

export async function demoGetInvoice(invoiceId: string): Promise<InvoiceView | null> {
  const row = await db.demoInvoices.get(invoiceId);
  return row ? (await viewInvoices([row]))[0] : null;
}

/** Same rules as save_invoice in Supabase. */
export async function demoSaveInvoice(invoiceId: string | null, input: InvoiceInput): Promise<string> {
  return db.transaction("rw", [db.demoInvoices, db.demoCustomers, db.demoProducts], async () => {
    const customer = await db.demoCustomers.get(input.customerId);
    if (!customer) throw new Error("Choose a customer.");
    const items: InvoiceLine[] = [];
    for (const line of input.items) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) throw new Error("A product on this document no longer exists.");
      items.push({ productId: product.id, description: product.name, quantity: line.quantity, unitPrice: line.unitPrice });
    }
    const fields = { customerId: customer.id, customerName: customer.name, issuedOn: input.issuedOn, dueOn: input.dueOn, discountKind: input.discountKind, discountValue: input.discountValue, notes: input.notes, items };

    if (invoiceId) {
      const existing = await db.demoInvoices.get(invoiceId);
      if (!existing) throw new Error("Document not found.");
      if (existing.kind !== input.kind) throw new Error("Use \"Turn into invoice\" to make an invoice from a quote.");
      if (existing.saleId || !(existing.status === "draft" || existing.status === "sent")) throw new Error("Only drafts and quotes not yet answered can be changed.");
      await db.demoInvoices.put({ ...existing, ...fields });
      return invoiceId;
    }

    const all = await db.demoInvoices.toArray();
    if (input.sourceQuoteId) {
      const quote = all.find((row) => row.id === input.sourceQuoteId);
      if (input.kind !== "invoice" || !quote || quote.kind !== "quote" || quote.status === "declined") throw new Error("Quote not found, or it was declined.");
      if (all.some((row) => row.sourceQuoteId === quote.id)) throw new Error("An invoice was already made from this quote.");
      await db.demoInvoices.put({ ...quote, status: "accepted" });
    }
    const id = crypto.randomUUID();
    await db.demoInvoices.put({ id, kind: input.kind, number: nextDocumentNumber(all, input.kind), status: "draft", ...fields, saleId: null, tax: null, total: null, sourceQuoteId: input.sourceQuoteId ?? null, createdAt: new Date().toISOString() });
    return id;
  });
}

/** Same rules as issue_invoice in Supabase: the invoice is recorded as a "pay later" sale. */
export async function demoIssueInvoice(invoiceId: string): Promise<string> {
  // Covers every table demoRecordSale uses, so the sale and the invoice change together.
  return db.transaction("rw", [db.demoInvoices, db.demoProducts, db.demoSales, db.demoCustomers, db.demoSettings, db.demoStampSettings, db.demoVouchers, db.demoShifts, db.demoPayments, db.demoPartners, db.demoConsignments, db.demoLocations, db.demoLocationStock, db.demoStoreSettings], async () => {
    const invoice = await db.demoInvoices.get(invoiceId);
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.kind !== "invoice" || invoice.status !== "draft") throw new Error("Only a draft invoice can be issued.");
    if (!invoice.customerId || !(await db.demoCustomers.get(invoice.customerId))) throw new Error("The customer on this invoice was deleted. Choose a customer and save it first.");

    const wanted = new Map<string, { name: string; quantity: number }>();
    for (const line of invoice.items) {
      if (!line.productId) throw new Error("A product on this invoice was deleted. Edit the invoice first.");
      const entry = wanted.get(line.productId) ?? { name: line.description, quantity: 0 };
      wanted.set(line.productId, { ...entry, quantity: entry.quantity + line.quantity });
    }
    for (const [productId, entry] of wanted) {
      const product = await db.demoProducts.get(productId);
      if (!product || product.stock < entry.quantity) throw new Error(`Not enough stock for ${entry.name}.`);
    }

    const { taxPct } = await demoGetStoreSettings();
    const { discount, tax, total } = documentTotals({ ...invoice, tax: null, total: null }, taxPct);
    const saleId = crypto.randomUUID();
    await demoRecordSale({
      saleId,
      total,
      paymentMethod: "transfer",
      items: invoice.items.map((line) => ({ productId: line.productId as string, quantity: line.quantity, unitPrice: line.unitPrice })),
      customerId: invoice.customerId,
      discount,
      note: `Invoice ${invoice.number}`,
      tax,
      rounding: 0,
      paid: false,
      dueOn: invoice.dueOn,
    });
    await db.demoInvoices.put({ ...invoice, status: "issued", saleId, tax, total });
    return saleId;
  });
}

export async function demoSetQuoteStatus(invoiceId: string, status: QuoteStatus) {
  await db.transaction("rw", db.demoInvoices, async () => {
    const all = await db.demoInvoices.toArray();
    const quote = all.find((row) => row.id === invoiceId);
    if (!quote || quote.kind !== "quote") throw new Error("Quote not found.");
    if (status === "declined" && all.some((row) => row.sourceQuoteId === invoiceId)) throw new Error("An invoice was already made from this quote.");
    await db.demoInvoices.put({ ...quote, status });
  });
}

export async function demoDeleteInvoice(invoiceId: string) {
  await db.transaction("rw", db.demoInvoices, async () => {
    const row = await db.demoInvoices.get(invoiceId);
    if (!row) return;
    if (row.saleId) throw new Error("An issued invoice is a sale and cannot be deleted.");
    await db.demoInvoices.delete(invoiceId);
    // Like "on delete set null": an invoice made from this quote no longer points at it.
    for (const other of await db.demoInvoices.toArray()) if (other.sourceQuoteId === invoiceId) await db.demoInvoices.put({ ...other, sourceQuoteId: null });
  });
}

// ---------- Stock counts ----------

export async function demoGetStockCounts(): Promise<StockCount[]> {
  return db.demoStockCounts.orderBy("createdAt").reverse().limit(50).toArray();
}

export async function demoGetStockCount(countId: string): Promise<StockCount | null> {
  return (await db.demoStockCounts.get(countId)) ?? null;
}

/** Same as start_stock_count in Supabase: one line per product and/or material, nothing counted yet. */
export async function demoStartStockCount(name: string, products: boolean, materials: boolean, locationId: string = MAIN_SHOP): Promise<string> {
  if (!products && !materials) throw new Error("Choose products, materials or both.");
  if (locationId && materials) throw new Error("Materials are kept at the main shop: count them there.");
  await seedProducts();
  await seedMaterials();
  const lines: StockCountLine[] = [];
  const blank = { counted: null, systemQty: null, unitCost: null };
  if (products) for (const product of await db.demoProducts.toArray()) lines.push({ id: crypto.randomUUID(), itemKind: "product", itemId: product.id, itemName: product.name, unit: "pcs", ...blank });
  if (materials) for (const material of await db.demoMaterials.toArray()) lines.push({ id: crypto.randomUUID(), itemKind: "material", itemId: material.id, itemName: material.name, unit: material.unit, ...blank });
  const id = crypto.randomUUID();
  await db.demoStockCounts.put({ id, name: name || `Stock count ${localDateKey(new Date())}`, status: "counting", createdAt: new Date().toISOString(), completedAt: null, locationId: locationId || null, lines: sortLines(lines) });
  return id;
}

/** Same rules as save_stock_count in Supabase. */
export async function demoSaveStockCount(countId: string, entries: Array<{ lineId: string; counted: number | null }>) {
  await db.transaction("rw", db.demoStockCounts, async () => {
    const count = await db.demoStockCounts.get(countId);
    if (!count || count.status !== "counting") throw new Error("This stock count is finished or was deleted.");
    const byLine = new Map(entries.map((entry) => [entry.lineId, entry.counted]));
    const lines = count.lines.map((line) => {
      if (!byLine.has(line.id)) return line;
      const counted = byLine.get(line.id) ?? null;
      if (counted !== null && (counted < 0 || (line.itemKind === "product" && !Number.isInteger(counted)))) throw new Error(`Counts must be zero or more, and whole numbers for products (${line.itemName}).`);
      return { ...line, counted };
    });
    await db.demoStockCounts.put({ ...count, lines });
  });
}

/** Same as complete_stock_count in Supabase: counted items get the counted stock, and each difference is logged. */
export async function demoCompleteStockCount(countId: string) {
  await db.transaction("rw", [db.demoStockCounts, db.demoProducts, db.demoMovements, db.demoMaterials, db.demoMaterialMovements, db.demoSuppliers, db.demoLocationStock], async () => {
    const count = await db.demoStockCounts.get(countId);
    if (!count) throw new Error("Stock count not found.");
    // Same as complete_stock_count in Supabase: the count is of one place's shelves.
    const countedAt = count.locationId ?? MAIN_SHOP;
    if (count.status !== "counting") throw new Error("This stock count is already finished.");
    if (!count.lines.some((line) => line.counted !== null)) throw new Error("Count at least one item first.");

    const lines: StockCountLine[] = [];
    for (const line of count.lines) {
      if (line.counted === null || !line.itemId) {
        lines.push(line);
        continue;
      }
      if (line.itemKind === "product") {
        const product = await db.demoProducts.get(line.itemId);
        if (!product) {
          lines.push(line);
          continue;
        }
        const onHand = countedAt ? await locationQuantity(countedAt, product.id) : await mainStock(product);
        const delta = line.counted - onHand;
        if (delta !== 0) {
          if (countedAt) await setLocationQuantity(countedAt, product.id, line.counted);
          await db.demoProducts.update(product.id, { stock: product.stock + delta });
          await db.demoMovements.put({ id: crypto.randomUUID(), productId: product.id, productName: product.name, quantityDelta: delta, reason: "stock_take", reference: count.name, createdAt: new Date().toISOString(), locationId: countedAt || null });
        }
        lines.push({ ...line, systemQty: onHand, unitCost: product.cost ?? 0 });
      } else {
        const material = await db.demoMaterials.get(line.itemId);
        if (!material) {
          lines.push(line);
          continue;
        }
        const delta = Math.round((line.counted - material.stock) * 1000) / 1000;
        if (delta !== 0) {
          await applyMaterialMovement({ materialId: material.id, quantityDelta: delta, reason: "adjustment", reference: count.name });
          // Exactly the counted amount, whatever rounding the subtraction left.
          await db.demoMaterials.update(material.id, { stock: line.counted });
        }
        lines.push({ ...line, systemQty: material.stock, unitCost: material.avgCost });
      }
    }
    await db.demoStockCounts.put({ ...count, status: "completed", completedAt: new Date().toISOString(), lines });
  });
}

/** Throws away a count that is not finished. */
export async function demoDeleteStockCount(countId: string) {
  const count = await db.demoStockCounts.get(countId);
  if (count?.status === "completed") throw new Error("A finished stock count is kept as a record.");
  await db.demoStockCounts.delete(countId);
}

// ---------- Price lists and customer tiers ----------

async function assertLevelNameFree(name: string, exceptId?: string) {
  const rows = await db.demoPriceLevels.toArray();
  if (rows.some((row) => row.id !== exceptId && row.name.toLowerCase() === name.toLowerCase())) throw new Error(`A price list named ${name} already exists.`);
}

export async function demoGetPriceLevels(): Promise<PriceLevel[]> {
  const rows = await db.demoPriceLevels.toArray();
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

export async function demoCreatePriceLevel(name: string): Promise<string> {
  await assertLevelNameFree(name);
  const id = crypto.randomUUID();
  await db.demoPriceLevels.put({ id, name, prices: {} });
  return id;
}

export async function demoRenamePriceLevel(levelId: string, name: string) {
  await assertLevelNameFree(name, levelId);
  const updated = await db.demoPriceLevels.update(levelId, { name });
  if (!updated) throw new Error("Price list not found.");
}

/** Like "on delete set null": tiers that used the list go back to normal prices. */
export async function demoDeletePriceLevel(levelId: string) {
  await db.transaction("rw", db.demoPriceLevels, db.demoTiers, async () => {
    await db.demoPriceLevels.delete(levelId);
    for (const tier of await db.demoTiers.toArray()) if (tier.priceLevelId === levelId) await db.demoTiers.put({ ...tier, priceLevelId: null });
  });
}

/** Same rules as set_level_prices in Supabase. */
export async function demoSaveLevelPrices(levelId: string, entries: Array<{ productId: string; price: number | null }>) {
  await db.transaction("rw", db.demoPriceLevels, db.demoProducts, async () => {
    const level = await db.demoPriceLevels.get(levelId);
    if (!level) throw new Error("Price list not found.");
    const prices = { ...level.prices };
    for (const entry of entries) {
      if (!(await db.demoProducts.get(entry.productId))) throw new Error("A product on this price list no longer exists.");
      if (entry.price === null) delete prices[entry.productId];
      else prices[entry.productId] = entry.price;
    }
    await db.demoPriceLevels.put({ ...level, prices });
  });
}

async function assertTierNameFree(name: string, exceptId?: string) {
  const rows = await db.demoTiers.toArray();
  if (rows.some((row) => row.id !== exceptId && row.name.toLowerCase() === name.toLowerCase())) throw new Error(`A tier named ${name} already exists.`);
}

async function assertLevelExists(levelId: string | null) {
  if (levelId && !(await db.demoPriceLevels.get(levelId))) throw new Error("Price list not found.");
}

export async function demoGetTiers(): Promise<CustomerTier[]> {
  return sortTiers(await db.demoTiers.toArray());
}

export async function demoCreateTier(input: TierInput) {
  await assertTierNameFree(input.name);
  await assertLevelExists(input.priceLevelId);
  await db.demoTiers.put({ id: crypto.randomUUID(), ...input });
}

export async function demoUpdateTier(tierId: string, input: TierInput) {
  await assertTierNameFree(input.name, tierId);
  await assertLevelExists(input.priceLevelId);
  const existing = await db.demoTiers.get(tierId);
  if (!existing) throw new Error("Tier not found.");
  await db.demoTiers.put({ ...existing, ...input });
}

/** Like "on delete set null": the tier's customers leave it and keep their own discount. */
export async function demoDeleteTier(tierId: string) {
  await db.transaction("rw", db.demoTiers, db.demoCustomers, async () => {
    await db.demoTiers.delete(tierId);
    await db.demoCustomers.toCollection().modify((customer) => {
      if (customer.tierId === tierId) customer.tierId = null;
    });
  });
}

// ---------- Accounting ----------

/** Everything the books are built from (see src/lib/accounting/journal.ts). */
export async function demoGetAccountingSources(): Promise<AccountingSources> {
  await seedProducts();
  await seedMaterials();
  const [sales, payments, expenses, materialMovements, payables, payablePayments, capital, inventoryMovements, products, manualEntries, assets, returns] = await Promise.all([
    db.demoSales.toArray(),
    db.demoPayments.toArray(),
    db.demoExpenses.toArray(),
    db.demoMaterialMovements.toArray(),
    db.demoPayables.toArray(),
    db.demoPayablePayments.toArray(),
    db.demoCapital.toArray(),
    db.demoMovements.toArray(),
    db.demoProducts.toArray(),
    db.demoJournal.toArray(),
    db.demoAssets.toArray(),
    db.demoReturns.toArray(),
  ]);
  return { sales, payments, expenses, materialMovements, payables, payablePayments, capital, inventoryMovements, productCosts: Object.fromEntries(products.map((product) => [product.id, product.cost ?? 0])), manualEntries, assets, returns };
}

export async function demoGetJournalEntries(): Promise<ManualEntry[]> {
  const rows = await db.demoJournal.toArray();
  return rows.sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt));
}

export async function demoSaveJournalEntry(input: Omit<ManualEntry, "id" | "createdAt">): Promise<string> {
  const id = crypto.randomUUID();
  await db.demoJournal.put({ id, ...input, createdAt: new Date().toISOString() });
  return id;
}

export async function demoDeleteJournalEntry(entryId: string) {
  await db.demoJournal.delete(entryId);
}

// ---------- Staff, attendance and payroll ----------

export async function demoGetStaff(): Promise<Staff[]> {
  const rows = await db.demoStaff.toArray();
  return rows.map((row) => ({ ...row, pay: row.pay ?? DEFAULT_PAY })).sort((left, right) => Number(right.active) - Number(left.active) || left.name.localeCompare(right.name));
}

export async function demoCreateStaff(input: StaffInput, pay: StaffPay): Promise<string> {
  const id = crypto.randomUUID();
  await db.demoStaff.put({ id, ...input, pay });
  return id;
}

export async function demoUpdateStaff(staffId: string, input: StaffInput, pay: StaffPay | null) {
  const existing = await db.demoStaff.get(staffId);
  if (!existing) throw new Error("Staff member not found.");
  await db.demoStaff.put({ ...existing, ...input, pay: pay ?? existing.pay });
}

/** Their attendance goes too; past payslips keep the name, like "on delete set null". */
export async function demoDeleteStaff(staffId: string) {
  await db.transaction("rw", [db.demoStaff, db.demoAttendance, db.demoPayrollRuns], async () => {
    await db.demoStaff.delete(staffId);
    await db.demoAttendance.where("staffId").equals(staffId).delete();
    for (const run of await db.demoPayrollRuns.toArray()) {
      if (run.slips.some((slip) => slip.staffId === staffId)) await db.demoPayrollRuns.put({ ...run, slips: run.slips.map((slip) => (slip.staffId === staffId ? { ...slip, staffId: null } : slip)) });
    }
  });
}

export async function demoGetAttendance(fromKey: string, toKey: string): Promise<Attendance[]> {
  return db.demoAttendance.where("date").between(fromKey, toKey, true, true).toArray();
}

/** One record per staff member per day, like unique (staff_id, work_date) in Supabase. */
export async function demoSaveAttendance(rows: AttendanceInput[]) {
  await db.transaction("rw", db.demoAttendance, db.demoStaff, async () => {
    for (const row of rows) {
      if (!(await db.demoStaff.get(row.staffId))) throw new Error("Staff member not found.");
      await db.demoAttendance.put({ id: `${row.staffId}:${row.date}`, ...row });
    }
  });
}

export async function demoClearAttendance(staffId: string, date: string) {
  await db.demoAttendance.delete(`${staffId}:${date}`);
}

/** Demo mode has one login, so every sale counts as the demo owner's. */
export async function demoGetSalesByUser(fromIso: string, toIso: string): Promise<Record<string, number>> {
  const sales = await db.demoSales.where("createdAt").between(fromIso, toIso, true, false).toArray();
  return { [DEMO_USER_ID]: sales.reduce((sum, sale) => sum + sale.total - (sale.tax ?? 0) - (sale.deliveryFee ?? 0), 0) };
}

export async function demoGetPayrollRuns(): Promise<PayrollRun[]> {
  const rows = await db.demoPayrollRuns.toArray();
  return rows.sort((left, right) => right.period.localeCompare(left.period));
}

/** Same rules as save_payroll_run in Supabase: one run per month, and a paid run is not replaced. */
export async function demoSavePayrollRun(period: string, slips: Payslip[]): Promise<string> {
  return db.transaction("rw", db.demoPayrollRuns, async () => {
    const existing = (await db.demoPayrollRuns.toArray()).find((run) => run.period === period);
    if (existing?.status === "paid") throw new Error(`Payroll for ${period} is already paid. Undo the payment first.`);
    const id = existing?.id ?? crypto.randomUUID();
    await db.demoPayrollRuns.put({ id, period, status: "draft", paidOn: null, paymentMethod: null, createdAt: existing?.createdAt ?? new Date().toISOString(), slips: slips.map((slip) => ({ ...slip, expenseId: null })) });
    return id;
  });
}

/** Same as pay_payroll_run in Supabase: a Salaries expense for each payslip. */
export async function demoPayPayrollRun(runId: string, paidOn: string, method: PaymentMethod) {
  await db.transaction("rw", db.demoPayrollRuns, db.demoExpenses, async () => {
    const run = await db.demoPayrollRuns.get(runId);
    if (!run) throw new Error("Payroll not found.");
    if (run.status !== "draft") throw new Error("This payroll is already paid.");
    const slips: Payslip[] = [];
    for (const slip of run.slips) {
      if (slip.net <= 0) {
        slips.push(slip);
        continue;
      }
      const expenseId = crypto.randomUUID();
      await db.demoExpenses.put({ id: expenseId, category: "salaries", description: `Salary ${run.period}: ${slip.staffName}`, amount: slip.net, spentOn: paidOn, paymentMethod: method, createdAt: new Date().toISOString() });
      slips.push({ ...slip, expenseId });
    }
    await db.demoPayrollRuns.put({ ...run, status: "paid", paidOn, paymentMethod: method, slips });
  });
}

export async function demoUndoPayrollPayment(runId: string) {
  await db.transaction("rw", db.demoPayrollRuns, db.demoExpenses, async () => {
    const run = await db.demoPayrollRuns.get(runId);
    if (!run) throw new Error("Payroll not found.");
    if (run.status !== "paid") throw new Error("This payroll is not paid.");
    for (const slip of run.slips) if (slip.expenseId) await db.demoExpenses.delete(slip.expenseId);
    await db.demoPayrollRuns.put({ ...run, status: "draft", paidOn: null, paymentMethod: null, slips: run.slips.map((slip) => ({ ...slip, expenseId: null })) });
  });
}

export async function demoDeletePayrollRun(runId: string) {
  const run = await db.demoPayrollRuns.get(runId);
  if (run?.status === "paid") throw new Error("Undo the payment before deleting this payroll.");
  await db.demoPayrollRuns.delete(runId);
}

// ---------- Product promos and stamp card ----------

/** Demo mode starts with the stamp card switched off, so the owner can try setting it up. */
async function readStamps(): Promise<StampSettings> {
  const row = await db.demoStampSettings.get("stamps");
  return row ? { enabled: row.enabled, stampsNeeded: row.stampsNeeded, earnPer: row.earnPer, minSpend: row.minSpend, reward: row.reward } : DEFAULT_STAMPS;
}

export async function demoGetStampSettings(): Promise<StampSettings> {
  return readStamps();
}

export async function demoSaveStampSettings(settings: StampSettings) {
  await db.demoStampSettings.put({ id: "stamps", ...settings });
}

export async function demoGetPromos(): Promise<ProductPromo[]> {
  // Promos saved before category promos and offers lack the newer fields.
  return (await db.demoPromos.toArray()).map(normalizePromo).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

/** Same check as the trigger on product_promos in Supabase: the product or category must exist. */
async function assertPromoTarget(input: PromoInput) {
  if (input.productId && !(await db.demoProducts.get(input.productId))) throw new Error("Product not found.");
  if (!input.productId && !(input.categoryId && (await db.demoCategories.get(input.categoryId)))) throw new Error("Category not found.");
}

export async function demoCreatePromo(input: PromoInput) {
  await assertPromoTarget(input);
  await db.demoPromos.put({ id: crypto.randomUUID(), ...input, createdAt: new Date().toISOString() });
}

export async function demoUpdatePromo(promoId: string, input: PromoInput) {
  await assertPromoTarget(input);
  const existing = await db.demoPromos.get(promoId);
  if (!existing) throw new Error("Promo not found.");
  await db.demoPromos.put({ id: promoId, ...input, createdAt: existing.createdAt ?? "" });
}

export async function demoDeletePromo(promoId: string) {
  await db.demoPromos.delete(promoId);
}

// ---------- Partners and their commission ----------

export async function demoGetPartners(): Promise<Partner[]> {
  const rows = await db.demoPartners.toArray();
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

export async function demoCreatePartner(input: PartnerInput) {
  await db.demoPartners.put({ id: crypto.randomUUID(), ...input, createdAt: new Date().toISOString() });
}

export async function demoUpdatePartner(partnerId: string, input: PartnerInput) {
  await db.transaction("rw", db.demoPartners, async () => {
    const partner = await db.demoPartners.get(partnerId);
    if (!partner) throw new Error("Partner not found.");
    await db.demoPartners.put({ ...partner, ...input });
  });
}

/** As in Supabase, a partner with sales cannot be deleted, only switched off. */
export async function demoDeletePartner(partnerId: string) {
  await db.transaction("rw", db.demoPartners, db.demoSales, db.demoPartnerPayouts, async () => {
    if ((await db.demoSales.filter((sale) => sale.partnerId === partnerId).count()) > 0) throw new Error("This partner has sales, so they cannot be deleted. Switch them off instead.");
    await db.demoPartners.delete(partnerId);
    await db.demoPartnerPayouts.where("partnerId").equals(partnerId).delete();
  });
}

export async function demoGetPartnerSales(): Promise<PartnerSale[]> {
  const sales = await db.demoSales.orderBy("createdAt").filter((sale) => Boolean(sale.partnerId)).toArray();
  return sales.map((sale) => ({ saleId: sale.id, partnerId: sale.partnerId as string, createdAt: sale.createdAt, spent: sale.total - (sale.tax ?? 0), commission: sale.partnerCommission ?? 0 }));
}

export async function demoGetPartnerPayouts(): Promise<PartnerPayout[]> {
  const rows = await db.demoPartnerPayouts.toArray();
  return rows
    .sort((left, right) => right.paidOn.localeCompare(left.paidOn) || right.createdAt.localeCompare(left.createdAt))
    .map((row) => ({ id: row.id, partnerId: row.partnerId, amount: row.amount, paidOn: row.paidOn, method: row.method, note: row.note, createdAt: row.createdAt }));
}

/** Same rules as pay_partner in Supabase: never more than is owed, and a Partner commissions expense for it. */
export async function demoPayPartner(input: PayoutInput) {
  await db.transaction("rw", [db.demoPartners, db.demoSales, db.demoPartnerPayouts, db.demoExpenses], async () => {
    const partner = await db.demoPartners.get(input.partnerId);
    if (!partner) throw new Error("Partner not found.");
    const earned = (await db.demoSales.filter((sale) => sale.partnerId === partner.id).toArray()).reduce((sum, sale) => sum + (sale.partnerCommission ?? 0), 0);
    const paid = (await db.demoPartnerPayouts.where("partnerId").equals(partner.id).toArray()).reduce((sum, row) => sum + row.amount, 0);
    const owed = earned - paid;
    if (input.amount <= 0 || input.amount > owed + 0.5) throw new Error(`Payment must be between zero and the ${Math.round(owed)} still owed.`);
    const now = new Date().toISOString();
    const paidOn = input.paidOn || localDateKey(new Date());
    const expenseId = crypto.randomUUID();
    await db.demoExpenses.put({ id: expenseId, category: "commissions", description: `Commission: ${partner.name}${input.note ? ` · ${input.note}` : ""}`, amount: input.amount, spentOn: paidOn, paymentMethod: input.method, createdAt: now });
    await db.demoPartnerPayouts.put({ id: crypto.randomUUID(), partnerId: partner.id, amount: input.amount, paidOn, method: input.method, note: input.note, createdAt: now, expenseId });
  });
}

export async function demoUndoPartnerPayout(payoutId: string) {
  await db.transaction("rw", db.demoPartnerPayouts, db.demoExpenses, async () => {
    const payout = await db.demoPartnerPayouts.get(payoutId);
    if (!payout) throw new Error("Payment not found.");
    if (payout.expenseId) await db.demoExpenses.delete(payout.expenseId);
    await db.demoPartnerPayouts.delete(payoutId);
  });
}

// ---------- Consignment ----------

export async function demoGetConsignments(): Promise<Consignment[]> {
  const [rows, customers, suppliers, products] = await Promise.all([db.demoConsignments.toArray(), db.demoCustomers.toArray(), db.demoSuppliers.toArray(), db.demoProducts.toArray()]);
  const customerById = new Map(customers.map((customer) => [customer.id, customer]));
  const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));
  const productNames = new Map(products.map((product) => [product.id, product.name]));
  // Names are looked up now, so a renamed customer or product shows its current name.
  return rows
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((row) => {
      const customer = row.direction === "out" ? customerById.get(row.partyId) : undefined;
      const supplier = row.direction === "in" ? supplierById.get(row.partyId) : undefined;
      return { ...row, partyName: customer?.name ?? supplier?.name ?? row.partyName, partyPhone: customer?.phone ?? supplier?.contact ?? row.partyPhone, lines: row.lines.map((line) => ({ ...line, productName: productNames.get(line.productId) ?? line.productName })) };
    });
}

/** KON-0001, KON-0002 ..., one more than the highest so far. */
function nextConsignmentReference(rows: Consignment[]) {
  const highest = rows.reduce((max, row) => Math.max(max, Number(row.reference.replace(/\D/g, "")) || 0), 0);
  return `KON-${String(highest + 1).padStart(4, "0")}`;
}

const allLeftDone = (lines: Consignment["lines"]) => lines.every((line) => lineLeft(line) === 0);

/** Same rules as create_consignment in Supabase. */
export async function demoCreateConsignment(input: ConsignmentInput): Promise<string> {
  return db.transaction("rw", [db.demoConsignments, db.demoCustomers, db.demoSuppliers, db.demoProducts, db.demoMovements, db.demoLocationStock], async () => {
    const customer = input.direction === "out" ? await db.demoCustomers.get(input.partyId) : undefined;
    const supplier = input.direction === "in" ? await db.demoSuppliers.get(input.partyId) : undefined;
    if (!customer && !supplier) throw new Error(input.direction === "out" ? "Customer not found." : "Supplier not found.");
    const reference = nextConsignmentReference(await db.demoConsignments.toArray());
    const now = new Date().toISOString();
    const lines: Consignment["lines"] = [];
    for (const line of input.lines) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) throw new Error("Product not found.");
      if (input.direction === "out") {
        if ((await mainStock(product)) < line.quantity) throw new Error(`Not enough stock of ${product.name} at the main shop.`);
        await db.demoProducts.update(product.id, { stock: product.stock - line.quantity });
      } else {
        // What we pay the supplier is the cost (HPP) of these, averaged with any stock already on the shelf.
        const onShelf = Math.max(0, product.stock);
        const cost = Math.round(((onShelf * (product.cost ?? 0) + line.quantity * line.unitPrice) / (onShelf + line.quantity)) * 100) / 100;
        await db.demoProducts.update(product.id, { stock: product.stock + line.quantity, cost });
      }
      await db.demoMovements.put({ id: crypto.randomUUID(), productId: product.id, productName: product.name, quantityDelta: input.direction === "out" ? -line.quantity : line.quantity, reason: input.direction === "out" ? "consignment_out" : "consignment_in", reference, createdAt: now });
      lines.push({ id: crypto.randomUUID(), productId: product.id, productName: product.name, unitPrice: line.unitPrice, quantity: line.quantity, sold: 0, returned: 0 });
    }
    await db.demoConsignments.put({
      id: crypto.randomUUID(), direction: input.direction, partyId: input.partyId, partyName: customer?.name ?? supplier?.name ?? "", partyPhone: customer?.phone ?? supplier?.contact ?? "",
      reference, startedOn: input.startedOn || localDateKey(new Date()), note: input.note, closedAt: null, createdAt: now, lines, moves: [],
    });
    return reference;
  });
}

/** Checks the quantities against the consignment, as the Supabase functions do. */
function takeFromLines(consignment: Consignment, rows: LineQuantity[]) {
  const lines = consignment.lines.map((line) => ({ ...line }));
  const taken: Array<{ line: Consignment["lines"][number]; quantity: number }> = [];
  for (const row of rows) {
    if (row.quantity === 0) continue;
    if (!Number.isInteger(row.quantity) || row.quantity < 0) throw new Error("A quantity cannot be below zero.");
    const line = lines.find((candidate) => candidate.id === row.lineId);
    if (!line) throw new Error("That product is not in this consignment.");
    if (row.quantity > lineLeft(line)) throw new Error(`Only ${lineLeft(line)} of ${line.productName} are left.`);
    taken.push({ line, quantity: row.quantity });
  }
  return { lines, taken };
}

/** Same rules as return_consignment in Supabase. */
export async function demoReturnConsignment(consignmentId: string, rows: LineQuantity[]) {
  await db.transaction("rw", [db.demoConsignments, db.demoProducts, db.demoMovements, db.demoLocationStock], async () => {
    const consignment = await db.demoConsignments.get(consignmentId);
    if (!consignment) throw new Error("Consignment not found.");
    if (consignment.closedAt) throw new Error(`Consignment ${consignment.reference} is already settled.`);
    const { lines, taken } = takeFromLines(consignment, rows);
    if (taken.length === 0) throw new Error("Enter how many were given back.");
    const now = new Date().toISOString();
    const out = consignment.direction === "out";
    const moves = [...consignment.moves];
    for (const { line, quantity } of taken) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) throw new Error("Product not found.");
      if (!out && (await mainStock(product)) < quantity) throw new Error("There is not that much on the shelf to give back.");
      await db.demoProducts.update(product.id, { stock: product.stock + (out ? quantity : -quantity) });
      await db.demoMovements.put({ id: crypto.randomUUID(), productId: product.id, productName: product.name, quantityDelta: out ? quantity : -quantity, reason: out ? "consignment_back" : "consignment_return", reference: consignment.reference, createdAt: now });
      line.returned += quantity;
      moves.push({ id: crypto.randomUUID(), lineId: line.id, kind: "returned", quantity, saleId: null, payableId: null, createdAt: now });
    }
    await db.demoConsignments.put({ ...consignment, lines, moves, closedAt: allLeftDone(lines) ? now : null });
  });
}

/** Same rules as record_consignment_sold in Supabase: one bill to the supplier for what sold. */
export async function demoRecordSupplierSold(consignmentId: string, rows: LineQuantity[], dueOn: string | null) {
  await db.transaction("rw", [db.demoConsignments, db.demoPayables, db.demoSuppliers], async () => {
    const consignment = await db.demoConsignments.get(consignmentId);
    if (!consignment || consignment.direction !== "in") throw new Error("Consignment not found.");
    if (consignment.closedAt) throw new Error(`Consignment ${consignment.reference} is already settled.`);
    const { lines, taken } = takeFromLines(consignment, rows);
    if (taken.length === 0) throw new Error("Enter how many were sold.");
    const now = new Date().toISOString();
    const units = taken.reduce((sum, row) => sum + row.quantity, 0);
    const amount = Math.round(taken.reduce((sum, row) => sum + row.quantity * row.line.unitPrice, 0));
    const payableId = amount > 0 ? crypto.randomUUID() : null;
    if (payableId) {
      const supplier = await db.demoSuppliers.get(consignment.partyId);
      await db.demoPayables.put({ id: payableId, supplierId: consignment.partyId, supplierName: supplier?.name ?? null, description: `Consignment ${consignment.reference}: ${units} sold`, amount, paid: 0, dueOn: dueOn || null, createdAt: now, materialMovementId: null, consignmentId: consignment.id });
    }
    const moves = [...consignment.moves];
    for (const { line, quantity } of taken) {
      line.sold += quantity;
      moves.push({ id: crypto.randomUUID(), lineId: line.id, kind: "sold", quantity, saleId: null, payableId, createdAt: now });
    }
    await db.demoConsignments.put({ ...consignment, lines, moves, closedAt: allLeftDone(lines) ? now : null });
  });
}

/** Same rules as delete_consignment in Supabase: only while nothing has been sold or given back. */
export async function demoDeleteConsignment(consignmentId: string) {
  await db.transaction("rw", [db.demoConsignments, db.demoProducts, db.demoMovements, db.demoLocationStock], async () => {
    const consignment = await db.demoConsignments.get(consignmentId);
    if (!consignment) throw new Error("Consignment not found.");
    if (consignment.lines.some((line) => line.sold > 0 || line.returned > 0)) throw new Error(`Something in ${consignment.reference} has been sold or given back, so it can no longer be deleted.`);
    const out = consignment.direction === "out";
    const now = new Date().toISOString();
    for (const line of consignment.lines) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) continue;
      if (!out && (await mainStock(product)) < line.quantity) throw new Error("Some of these goods have been sold already: record them as sold instead.");
      await db.demoProducts.update(product.id, { stock: product.stock + (out ? line.quantity : -line.quantity) });
      await db.demoMovements.put({ id: crypto.randomUUID(), productId: product.id, productName: product.name, quantityDelta: out ? line.quantity : -line.quantity, reason: "consignment_cancelled", reference: consignment.reference, createdAt: now });
    }
    await db.demoConsignments.delete(consignment.id);
  });
}

// ---------- Branches, warehouses and transfers ----------

const stockKey = (locationId: string, productId: string) => `${locationId}:${productId}`;

/** What one branch or warehouse holds of a product. */
async function locationQuantity(locationId: string, productId: string) {
  return (await db.demoLocationStock.get(stockKey(locationId, productId)))?.quantity ?? 0;
}

async function setLocationQuantity(locationId: string, productId: string, quantity: number) {
  await db.demoLocationStock.put({ id: stockKey(locationId, productId), locationId, productId, quantity });
}

/** What the main shop has: the total minus every branch and warehouse, as main_stock() in Supabase. */
async function mainStock(product: CatalogProduct) {
  const elsewhere = (await db.demoLocationStock.where("productId").equals(product.id).toArray()).reduce((sum, row) => sum + row.quantity, 0);
  return product.stock - elsewhere;
}

/** Same as require_branch in Supabase: a switched-on shop, or null for the main shop. */
async function requireDemoBranch(locationId: string) {
  if (!locationId) return null;
  const place = await db.demoLocations.get(locationId);
  if (!place) throw new Error("Location not found.");
  if (!place.active) throw new Error(`${place.name} is switched off.`);
  if (place.kind !== "branch") throw new Error(`${place.name} is a warehouse, which has no till.`);
  return place;
}

async function placeName(locationId: string) {
  return locationId ? (await db.demoLocations.get(locationId))?.name ?? "the location" : "the main shop";
}

export async function demoGetLocations(): Promise<Location[]> {
  const rows = await db.demoLocations.toArray();
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

async function assertLocationNameFree(name: string, exceptId?: string) {
  if ((await db.demoLocations.toArray()).some((row) => row.id !== exceptId && row.name.toLowerCase() === name.toLowerCase())) throw new Error("There is already a location with that name.");
}

export async function demoCreateLocation(input: LocationInput) {
  await assertLocationNameFree(input.name);
  await db.demoLocations.put({ id: crypto.randomUUID(), ...input, createdAt: new Date().toISOString() });
}

export async function demoUpdateLocation(locationId: string, input: LocationInput) {
  await db.transaction("rw", db.demoLocations, async () => {
    const place = await db.demoLocations.get(locationId);
    if (!place) throw new Error("Location not found.");
    await assertLocationNameFree(input.name, locationId);
    await db.demoLocations.put({ ...place, ...input });
  });
}

/** Same rules as delete_location in Supabase: no stock and nothing recorded there. */
export async function demoDeleteLocation(locationId: string) {
  await db.transaction("rw", [db.demoLocations, db.demoLocationStock, db.demoSales, db.demoShifts, db.demoMovements, db.demoStockCounts, db.demoTransfers], async () => {
    const place = await db.demoLocations.get(locationId);
    if (!place) throw new Error("Location not found.");
    const rows = await db.demoLocationStock.where("locationId").equals(locationId).toArray();
    if (rows.some((row) => row.quantity > 0)) throw new Error(`Move the stock at ${place.name} somewhere else first.`);
    const used = (await db.demoSales.filter((sale) => sale.locationId === locationId).count()) > 0
      || (await db.demoShifts.filter((shift) => shift.locationId === locationId).count()) > 0
      || (await db.demoMovements.filter((movement) => movement.locationId === locationId).count()) > 0
      || (await db.demoStockCounts.filter((count) => count.locationId === locationId).count()) > 0
      || (await db.demoTransfers.filter((transfer) => transfer.fromLocationId === locationId || transfer.toLocationId === locationId).count()) > 0;
    if (used) throw new Error(`${place.name} has a history, so it cannot be deleted. Switch it off instead.`);
    await db.demoLocationStock.where("locationId").equals(locationId).delete();
    await db.demoLocations.delete(locationId);
  });
}

export async function demoGetLocationStock(): Promise<LocationStockRow[]> {
  const rows = await db.demoLocationStock.toArray();
  return rows.filter((row) => row.quantity > 0).map((row) => ({ locationId: row.locationId, productId: row.productId, quantity: row.quantity }));
}

export async function demoGetTransfers(): Promise<StockTransfer[]> {
  const [rows, products] = await Promise.all([db.demoTransfers.toArray(), db.demoProducts.toArray()]);
  const names = new Map(products.map((product) => [product.id, product.name]));
  return rows
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, 100)
    .map((row) => ({ ...row, lines: row.lines.map((line) => ({ ...line, productName: names.get(line.productId) ?? line.productName })) }));
}

/** Same rules as transfer_stock in Supabase: the goods must be at the place they leave; the total does not change. */
export async function demoTransferStock(input: TransferInput): Promise<string> {
  return db.transaction("rw", [db.demoTransfers, db.demoLocations, db.demoLocationStock, db.demoProducts], async () => {
    if (input.fromLocationId && !(await db.demoLocations.get(input.fromLocationId))) throw new Error("Location not found.");
    if (input.toLocationId && !(await db.demoLocations.get(input.toLocationId))?.active) throw new Error("Stock can only go to a location that is switched on.");
    const from = await placeName(input.fromLocationId);
    const lines: StockTransfer["lines"] = [];
    for (const line of input.lines) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) throw new Error("Product not found.");
      if (input.fromLocationId) {
        const here = await locationQuantity(input.fromLocationId, product.id);
        if (here < line.quantity) throw new Error(`Not enough ${product.name} at ${from}.`);
        await setLocationQuantity(input.fromLocationId, product.id, here - line.quantity);
      } else if ((await mainStock(product)) < line.quantity) {
        throw new Error(`Not enough ${product.name} at the main shop.`);
      }
      if (input.toLocationId) await setLocationQuantity(input.toLocationId, product.id, (await locationQuantity(input.toLocationId, product.id)) + line.quantity);
      lines.push({ productId: product.id, productName: product.name, quantity: line.quantity });
    }
    const highest = (await db.demoTransfers.toArray()).reduce((max, row) => Math.max(max, Number(row.reference.replace(/\D/g, "")) || 0), 0);
    const reference = `TRF-${String(highest + 1).padStart(4, "0")}`;
    await db.demoTransfers.put({ id: crypto.randomUUID(), reference, fromLocationId: input.fromLocationId, toLocationId: input.toLocationId, transferredOn: input.transferredOn || localDateKey(new Date()), note: input.note, createdAt: new Date().toISOString(), lines });
    return reference;
  });
}

/** Same rules as undo_stock_transfer in Supabase: only while the goods are still where they went. */
export async function demoUndoTransfer(transferId: string) {
  await db.transaction("rw", [db.demoTransfers, db.demoLocations, db.demoLocationStock, db.demoProducts], async () => {
    const transfer = await db.demoTransfers.get(transferId);
    if (!transfer) throw new Error("Transfer not found.");
    const to = await placeName(transfer.toLocationId);
    for (const line of transfer.lines) {
      const product = await db.demoProducts.get(line.productId);
      if (!product) continue;
      if (transfer.toLocationId) {
        const there = await locationQuantity(transfer.toLocationId, product.id);
        if (there < line.quantity) throw new Error(`Some of ${product.name} has been sold or moved at ${to} since.`);
        await setLocationQuantity(transfer.toLocationId, product.id, there - line.quantity);
      } else if ((await mainStock(product)) < line.quantity) {
        throw new Error(`Some of ${product.name} has been sold or moved at the main shop since.`);
      }
      if (transfer.fromLocationId) await setLocationQuantity(transfer.fromLocationId, product.id, (await locationQuantity(transfer.fromLocationId, product.id)) + line.quantity);
    }
    await db.demoTransfers.delete(transfer.id);
  });
}

// ---------- Fixed assets ----------

export async function demoGetAssets(): Promise<FixedAsset[]> {
  const rows = await db.demoAssets.toArray();
  return rows.sort((left, right) => right.acquiredOn.localeCompare(left.acquiredOn) || right.createdAt.localeCompare(left.createdAt));
}

export async function demoCreateAsset(input: AssetInput) {
  await db.demoAssets.put({ id: crypto.randomUUID(), ...input, disposedOn: null, disposalAmount: 0, disposalTo: "cash", createdAt: new Date().toISOString() });
}

/** Same check as the fixed_assets table in Supabase: a sale cannot come before the purchase. */
export async function demoUpdateAsset(assetId: string, input: AssetInput) {
  await db.transaction("rw", db.demoAssets, async () => {
    const asset = await db.demoAssets.get(assetId);
    if (!asset) throw new Error("Asset not found.");
    if (asset.disposedOn && asset.disposedOn < input.acquiredOn) throw new Error("It was sold before that day. Take the sale back first, or choose an earlier day.");
    await db.demoAssets.put({ ...asset, ...input });
  });
}

export async function demoDeleteAsset(assetId: string) {
  await db.demoAssets.delete(assetId);
}

export async function demoSetAssetDisposal(assetId: string, disposal: { disposedOn: string; amount: number; to: DisposalAccount } | null) {
  await db.transaction("rw", db.demoAssets, async () => {
    const asset = await db.demoAssets.get(assetId);
    if (!asset) throw new Error("Asset not found.");
    if (disposal && disposal.disposedOn < asset.acquiredOn) throw new Error("It cannot go before the day it was bought.");
    await db.demoAssets.put({ ...asset, disposedOn: disposal?.disposedOn ?? null, disposalAmount: disposal?.amount ?? 0, disposalTo: disposal?.to ?? "cash" });
  });
}

// ---------- Online store ----------

async function readOnlineSettings(): Promise<OnlineStoreSettings | null> {
  const row = await db.demoOnlineSettings.get("online");
  if (!row) return null;
  return { enabled: row.enabled, slug: row.slug, displayName: row.displayName, tagline: row.tagline, whatsapp: row.whatsapp, pickup: row.pickup, delivery: row.delivery, instructions: row.instructions, deliveryFee: row.deliveryFee ?? 0, freeDeliveryFrom: row.freeDeliveryFrom ?? 0 };
}

/** The switched-on store at this address, as get_storefront() finds it in Supabase. */
async function openStoreAt(slug: string) {
  const settings = await readOnlineSettings();
  return settings && settings.enabled && settings.slug === slug.trim().toLowerCase() ? settings : null;
}

const DEMO_SHOP_NAME = "Biznizer demo shop";

export async function demoGetOnlineSettings(): Promise<OnlineStoreSettings | null> {
  return readOnlineSettings();
}

export async function demoSaveOnlineSettings(settings: OnlineStoreSettings) {
  await db.demoOnlineSettings.put({ id: "online", ...settings });
}

export async function demoGetOnlineListings(): Promise<OnlineListing[]> {
  return (await db.demoOnlineListings.toArray()).map((row) => ({ productId: row.id, sellOnline: row.sellOnline, description: row.description }));
}

export async function demoSaveOnlineListing(listing: OnlineListing) {
  await db.demoOnlineListings.put({ id: listing.productId, sellOnline: listing.sellOnline, description: listing.description });
}

/** Same as get_storefront() and online_price() in Supabase: products put online, at the best running promo. */
export async function demoGetStorefront(slug: string): Promise<Storefront | null> {
  const settings = await openStoreAt(slug);
  if (!settings) return null;
  // The catalog, so each product carries its category id for category promos and offers.
  const [products, listings, promos, storeSettings] = await Promise.all([demoGetCatalog(), db.demoOnlineListings.toArray(), demoGetPromos(), demoGetStoreSettings()]);
  const listingById = new Map(listings.map((row) => [row.id, row]));
  const now = shopClock(storeSettings.timeZone);
  const rows: Storefront["products"] = [];
  for (const product of products) {
    const listing = listingById.get(product.id);
    if (listing && !listing.sellOnline) continue;
    const promo = bestPromo(promos, product, now);
    rows.push({
      id: product.id,
      name: product.name,
      category: product.categoryId ? product.category : null,
      categoryId: product.categoryId ?? null,
      description: listing?.description ?? "",
      price: product.price,
      unitPrice: promo ? promoPrice(product.price, promo) : product.price,
      promoName: promo?.name ?? "",
      available: Math.min(Math.max(await mainStock(product), 0), 20),
    });
  }
  rows.sort((left, right) => (left.category ?? "￿").localeCompare(right.category ?? "￿") || left.name.localeCompare(right.name));
  const offers = promos.filter((promo) => promo.kind === "buy_get" && promoStatus(promo, now) === "live");
  return { name: settings.displayName || DEMO_SHOP_NAME, tagline: settings.tagline, whatsapp: settings.whatsapp, pickup: settings.pickup, delivery: settings.delivery, instructions: settings.instructions, taxPct: storeSettings.taxPct, roundingStep: storeSettings.roundingStep, deliveryFee: settings.deliveryFee, freeDeliveryFrom: settings.freeDeliveryFrom, products: rows, offers };
}

/** Same rules as place_online_order() in Supabase. */
export async function demoPlaceOnlineOrder(slug: string, orderId: string, input: OrderInput): Promise<string> {
  return db.transaction("rw", [db.demoOnlineOrders, db.demoOnlineSettings, db.demoOnlineListings, db.demoProducts, db.demoCategories, db.demoPromos, db.demoLocationStock, db.demoStoreSettings], async () => {
    const settings = await openStoreAt(slug);
    if (!settings) throw new Error("This shop is not taking online orders.");
    const existing = await db.demoOnlineOrders.get(orderId);
    if (existing) return existing.number;
    if (input.fulfilment === "pickup" && !settings.pickup) throw new Error("This shop does not offer pickup.");
    if (input.fulfilment === "delivery" && !settings.delivery) throw new Error("This shop does not deliver.");
    if (input.items.length > 30) throw new Error("An order can have at most 30 different products.");
    const phone = normalizePhone(input.phone);
    const orders = await db.demoOnlineOrders.toArray();
    if (orders.filter((order) => order.customerPhone === phone && order.status === "new").length >= 5) throw new Error("You already have 5 orders waiting. Please wait for the shop to reply.");

    const promos = (await db.demoPromos.toArray()).map(normalizePromo);
    const categories = await db.demoCategories.toArray();
    const now = shopClock((await demoGetStoreSettings()).timeZone);
    const items: OnlineOrderLine[] = [];
    // For offers: each line's product, category and normal price.
    const offerLines: OfferLine[] = [];
    for (const item of input.items) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) throw new Error("Each quantity must be 1 to 99.");
      const product = await db.demoProducts.get(item.productId);
      const listing = await db.demoOnlineListings.get(item.productId);
      if (!product || (listing && !listing.sellOnline)) throw new Error("A product in your basket is no longer sold online.");
      if (items.some((line) => line.productId === product.id)) throw new Error(`${product.name} is in the basket twice.`);
      const left = await mainStock(product);
      if (left < item.quantity) throw new Error(`Only ${Math.max(left, 0)} of ${product.name} left.`);
      // Sample products were stored with only a category name; newer ones carry categoryId.
      const categoryId = categories.find((row) => row.id === (product.categoryId === undefined ? product.category : product.categoryId))?.id ?? null;
      const promo = bestPromo(promos, { id: product.id, categoryId, price: product.price }, now);
      const unitPrice = promo ? promoPrice(product.price, promo) : product.price;
      items.push({ productId: product.id, productName: product.name, quantity: item.quantity, unitPrice, promoName: promo?.name ?? "" });
      offerLines.push({ key: product.id, productId: product.id, categoryId, unitPrice, normalPrice: product.price, quantity: item.quantity });
    }
    // "Buy X get Y" offers, as place_online_order() gives them: the free items become lines at price 0.
    const free = freeUnits(offerLines, promos, now);
    const priced = splitFree(items.map((line) => ({ ...line, key: line.productId ?? "" })), free, (promo) => promo.name || `Buy ${promo.buyQty} get ${promo.getQty}`)
      .map((line) => ({ productId: line.productId, productName: line.productName, quantity: line.quantity, unitPrice: line.unitPrice, promoName: line.promoName ?? "" }));
    items.splice(0, items.length, ...priced);
    const highest = orders.reduce((max, order) => Math.max(max, Number(order.number.replace(/\D/g, "")) || 0), 0);
    const number = `WEB-${String(highest + 1).padStart(4, "0")}`;
    const itemsTotal = items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
    await db.demoOnlineOrders.put({
      id: orderId, number, status: "new", customerName: input.name, customerPhone: phone, fulfilment: input.fulfilment, address: input.address, note: input.note,
      itemsTotal, deliveryFee: deliveryFeeFor(itemsTotal, input.fulfilment, settings), customerId: null, saleId: null, cancelReason: "",
      createdAt: new Date().toISOString(), acceptedAt: null, completedAt: null, cancelledAt: null, items,
    });
    return number;
  });
}

/** Same as get_online_order() in Supabase: no phone or address. */
export async function demoGetPublicOrder(orderId: string): Promise<PublicOrder | null> {
  const order = await db.demoOnlineOrders.get(orderId);
  if (!order) return null;
  const [settings, storeSettings] = await Promise.all([readOnlineSettings(), demoGetStoreSettings()]);
  return {
    number: order.number, status: order.status, customerName: order.customerName, fulfilment: order.fulfilment, itemsTotal: order.itemsTotal, deliveryFee: order.deliveryFee ?? 0, cancelReason: order.cancelReason, createdAt: order.createdAt,
    shopName: settings?.displayName || DEMO_SHOP_NAME, slug: settings?.slug ?? "", whatsapp: settings?.whatsapp ?? "", instructions: settings?.instructions ?? "",
    taxPct: storeSettings.taxPct, roundingStep: storeSettings.roundingStep,
    items: order.items.map((line) => ({ name: line.productName, quantity: line.quantity, unitPrice: line.unitPrice, promoName: line.promoName })),
  };
}

export async function demoGetOnlineOrders(): Promise<OnlineOrder[]> {
  // Orders saved before delivery fees existed have none.
  return (await db.demoOnlineOrders.orderBy("createdAt").reverse().limit(200).toArray()).map((order) => ({ ...order, deliveryFee: order.deliveryFee ?? 0 }));
}

/** Same as accept_online_order() in Supabase: the customer found by phone (or added), then a normal sale. */
export async function demoAcceptOnlineOrder(orderId: string, paid: boolean, method: PaymentMethod): Promise<string> {
  // Covers every table demoRecordSale uses, so the sale and the order change together.
  return db.transaction("rw", [db.demoOnlineOrders, db.demoProducts, db.demoSales, db.demoCustomers, db.demoSettings, db.demoStampSettings, db.demoVouchers, db.demoShifts, db.demoPayments, db.demoPartners, db.demoConsignments, db.demoLocations, db.demoLocationStock, db.demoStoreSettings], async () => {
    const order = await db.demoOnlineOrders.get(orderId);
    if (!order) throw new Error("Order not found.");
    if (order.status !== "new") throw new Error(`Order ${order.number} has already been ${order.status}.`);
    let customer = (await db.demoCustomers.toArray()).find((row) => normalizePhone(row.phone) === order.customerPhone);
    if (!customer) {
      customer = { id: crypto.randomUUID(), name: order.customerName, phone: order.customerPhone, notes: `Added from online order ${order.number}`, discountPct: 0, tierId: null, points: 0, stamps: 0 };
      await db.demoCustomers.put(customer);
    }
    const { taxPct, roundingStep } = await demoGetStoreSettings();
    const lines = order.items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
    const totals = onlineTotals(lines, taxPct, roundingStep);
    const saleId = crypto.randomUUID();
    await demoRecordSale({
      saleId,
      total: totals.total,
      paymentMethod: method,
      items: order.items.map((line) => ({ productId: line.productId ?? "", quantity: line.quantity, unitPrice: line.unitPrice })),
      customerId: customer.id,
      discount: 0,
      note: `Online order ${order.number}`,
      tax: totals.tax,
      rounding: totals.rounding,
      paid,
      dueOn: null,
    });
    // The delivery fee goes on top of the sale afterwards, as accept_online_order() does, so tax, rounding and points cover the goods only.
    const fee = order.deliveryFee ?? 0;
    if (fee > 0) {
      const sale = await db.demoSales.get(saleId);
      if (sale) await db.demoSales.put({ ...sale, total: sale.total + fee, deliveryFee: fee, paidAmount: paid ? (sale.paidAmount ?? sale.total) + fee : sale.paidAmount ?? 0 });
      if (paid) {
        const payment = await db.demoPayments.where("saleId").equals(saleId).first();
        if (payment) await db.demoPayments.put({ ...payment, amount: payment.amount + fee });
        else await db.demoPayments.put({ id: crypto.randomUUID(), saleId, amount: fee, method, paidAt: new Date().toISOString(), shiftId: sale?.shiftId ?? null });
      }
    }
    await db.demoOnlineOrders.put({ ...order, status: "accepted", saleId, customerId: customer.id, acceptedAt: new Date().toISOString() });
    return saleId;
  });
}

/** Same as set_online_order_status() in Supabase. */
export async function demoSetOnlineOrderStatus(orderId: string, status: "completed" | "cancelled", reason: string) {
  await db.transaction("rw", db.demoOnlineOrders, async () => {
    const order = await db.demoOnlineOrders.get(orderId);
    if (!order) throw new Error("Order not found.");
    const now = new Date().toISOString();
    if (status === "completed" && order.status === "accepted") await db.demoOnlineOrders.put({ ...order, status, completedAt: now });
    else if (status === "cancelled" && order.status === "new") await db.demoOnlineOrders.put({ ...order, status, cancelledAt: now, cancelReason: reason.slice(0, 300) });
    else throw new Error(`Order ${order.number} is ${order.status}: it cannot become ${status}.`);
  });
}
