import Dexie, { type EntityTable } from "dexie";

import type { CatalogProduct } from "@/lib/catalog/types";
import type { Bundle } from "@/lib/bundles/repository";
import type { CapitalMove } from "@/lib/capital/repository";
import type { Payable, PayablePayment } from "@/lib/debts/repository";
import type { StoreSettings, Voucher } from "@/lib/settings/repository";
import type { CashMove, SalePayment, Shift } from "@/lib/shifts/repository";
import type { Customer, LoyaltySettings } from "@/lib/customers/repository";
import type { Expense } from "@/lib/expenses/repository";
import type { Material, MaterialMovement, Supplier } from "@/lib/materials/repository";
import type { InventoryMovement } from "@/lib/inventory/repository";
import type { Invoice } from "@/lib/invoices/repository";
import type { StockCount } from "@/lib/stock-counts/repository";
import type { PriceLevel } from "@/lib/price-lists/repository";
import type { CustomerTier } from "@/lib/tiers/repository";
import type { ManualEntry } from "@/lib/accounting/journal";
import type { SaleReturn } from "@/lib/sales/returns";
import type { Attendance, Staff } from "@/lib/staff/repository";
import type { PayrollRun } from "@/lib/staff/payroll";
import type { ProductPromo, StampSettings } from "@/lib/promos/repository";
import type { Partner, PartnerPayout } from "@/lib/partners/repository";
import type { Consignment } from "@/lib/consignment/repository";
import type { Location, LocationStockRow, StockTransfer } from "@/lib/locations/repository";
import type { FixedAsset } from "@/lib/assets/repository";
import type { OnlineOrder, OnlineStoreSettings } from "@/lib/online-store/repository";
import type { ProductionBatch } from "@/lib/production/repository";
import type { SaleDetail } from "@/lib/sales/history";
import type { HeldSale, SalePayload } from "@/lib/sales/repository";
import type { TeamMember } from "@/lib/supabase/auth";

export type PendingSale = {
  id: string;
  createdAt: string;
  payload: SalePayload;
  syncStatus: "pending" | "syncing" | "failed";
};

/** The rate used once, when stored money switched from US dollars to rupiah (version 10). */
const USD_TO_IDR_AT_SWITCH = 16000;

export class BiznizerDatabase extends Dexie {
  pendingSales!: EntityTable<PendingSale, "id">;
  catalogProducts!: EntityTable<CatalogProduct, "id">;
  // Demo-mode tables: the whole "database" when login is switched off. See src/lib/demo/store.ts.
  demoProducts!: EntityTable<CatalogProduct, "id">;
  demoCategories!: EntityTable<{ id: string; name: string }, "id">;
  demoSales!: EntityTable<SaleDetail, "id">;
  demoMovements!: EntityTable<InventoryMovement, "id">;
  demoBatches!: EntityTable<ProductionBatch, "id">;
  demoMembers!: EntityTable<TeamMember, "userId">;
  demoExpenses!: EntityTable<Expense, "id">;
  demoMaterials!: EntityTable<Material, "id">;
  demoSuppliers!: EntityTable<Supplier, "id">;
  demoMaterialMovements!: EntityTable<MaterialMovement, "id">;
  demoCustomers!: EntityTable<Customer, "id">;
  demoBundles!: EntityTable<Bundle, "id">;
  demoSettings!: EntityTable<LoyaltySettings & { id: string }, "id">;
  demoStoreSettings!: EntityTable<StoreSettings & { id: string }, "id">;
  demoVouchers!: EntityTable<Voucher, "id">;
  demoShifts!: EntityTable<Shift, "id">;
  demoCashMoves!: EntityTable<CashMove, "id">;
  demoPayments!: EntityTable<SalePayment, "id">;
  demoPayables!: EntityTable<Payable, "id">;
  demoPayablePayments!: EntityTable<PayablePayment, "id">;
  demoCapital!: EntityTable<CapitalMove, "id">;
  demoInvoices!: EntityTable<Invoice, "id">;
  demoStockCounts!: EntityTable<StockCount, "id">;
  demoPriceLevels!: EntityTable<PriceLevel, "id">;
  demoTiers!: EntityTable<CustomerTier, "id">;
  demoJournal!: EntityTable<ManualEntry, "id">;
  demoStaff!: EntityTable<Staff, "id">;
  demoAttendance!: EntityTable<Attendance, "id">;
  demoPayrollRuns!: EntityTable<PayrollRun, "id">;
  demoPromos!: EntityTable<ProductPromo, "id">;
  demoStampSettings!: EntityTable<StampSettings & { id: string }, "id">;
  demoPartners!: EntityTable<Partner, "id">;
  // The expense a payout made, so deleting that expense takes the payout back too.
  demoPartnerPayouts!: EntityTable<PartnerPayout & { expenseId: string | null }, "id">;
  demoConsignments!: EntityTable<Consignment, "id">;
  demoLocations!: EntityTable<Location, "id">;
  // One row per branch or warehouse and product; id is "locationId:productId". The main shop has the rest.
  demoLocationStock!: EntityTable<LocationStockRow & { id: string }, "id">;
  demoTransfers!: EntityTable<StockTransfer, "id">;
  demoAssets!: EntityTable<FixedAsset, "id">;
  demoOnlineSettings!: EntityTable<OnlineStoreSettings & { id: string }, "id">;
  // One row per product changed on the Online store page; id is the product's id. Products without a row are sold online.
  demoOnlineListings!: EntityTable<{ id: string; sellOnline: boolean; description: string }, "id">;
  demoOnlineOrders!: EntityTable<OnlineOrder, "id">;
  demoReturns!: EntityTable<SaleReturn, "id">;
  // Sales put aside at the POS. Kept on this device in both modes.
  heldSales!: EntityTable<HeldSale, "id">;

  constructor() {
    super("biznizer");
    this.version(3).stores({
      pendingSales: "id, createdAt, syncStatus",
      catalogProducts: "id, category, sku",
    });
    this.version(4).stores({
      demoProducts: "id, sku",
      demoSales: "id, createdAt",
      demoMovements: "id, createdAt",
      demoBatches: "id, createdAt",
      demoMembers: "userId",
    });
    this.version(5).stores({
      demoCategories: "id",
    });
    this.version(6).stores({
      demoExpenses: "id, spentOn",
    });
    this.version(7).stores({
      demoMaterials: "id, name",
      demoSuppliers: "id, name",
      demoMaterialMovements: "id, createdAt, materialId",
    });
    this.version(8).stores({
      demoCustomers: "id, name",
      demoBundles: "id, name",
    });
    this.version(9).stores({
      demoSettings: "id",
    });

    // Version 10: money is now stored in rupiah instead of US dollars. Demo data saved before
    // this is converted once at a fixed Rp 16.000 per $1, so it stays the same size it was.
    this.version(10).upgrade(async (tx) => {
      const toIdr = (value: unknown) => (typeof value === "number" ? Math.round(value * USD_TO_IDR_AT_SWITCH) : value);
      const items = (rows: unknown) => (Array.isArray(rows) ? rows.map((row) => ({ ...row, unitPrice: toIdr(row.unitPrice), unitCost: toIdr(row.unitCost) })) : rows);
      // The offline copy of the live catalog is simply refetched.
      await tx.table("catalogProducts").clear();
      await tx.table("demoProducts").toCollection().modify((row) => { row.price = toIdr(row.price); row.cost = toIdr(row.cost); });
      await tx.table("demoSales").toCollection().modify((row) => { row.total = toIdr(row.total); row.discount = toIdr(row.discount); row.pointsDiscount = toIdr(row.pointsDiscount); row.items = items(row.items); });
      await tx.table("pendingSales").toCollection().modify((row) => { row.payload = { ...row.payload, total: toIdr(row.payload.total), discount: toIdr(row.payload.discount), items: items(row.payload.items) }; });
      await tx.table("demoExpenses").toCollection().modify((row) => { row.amount = toIdr(row.amount); });
      // Per-unit material costs are small (an ml of alcohol), so they keep two decimals.
      await tx.table("demoMaterials").toCollection().modify((row) => { row.avgCost = Math.round(row.avgCost * USD_TO_IDR_AT_SWITCH * 100) / 100; });
      await tx.table("demoMaterialMovements").toCollection().modify((row) => { row.unitCost = Math.round(row.unitCost * USD_TO_IDR_AT_SWITCH * 100) / 100; });
      await tx.table("demoBatches").toCollection().modify((row) => {
        row.totalCost = toIdr(row.totalCost);
        if (row.plannedCosts) row.plannedCosts = Object.fromEntries(Object.entries(row.plannedCosts).map(([kind, value]) => [kind, toIdr(value)]));
      });
      await tx.table("demoBundles").toCollection().modify((row) => { row.price = toIdr(row.price); });
      await tx.table("demoSettings").toCollection().modify((row) => { if (row.id === "loyalty") { row.spendPerPoint = toIdr(row.spendPerPoint); row.pointValue = toIdr(row.pointValue); } });
    });
    this.version(11).stores({
      demoStoreSettings: "id",
      demoVouchers: "id, code",
      demoShifts: "id, openedAt",
      demoCashMoves: "id, shiftId",
      demoPayments: "id, saleId, shiftId",
      demoPayables: "id, createdAt",
      demoPayablePayments: "id, payableId",
      demoCapital: "id, movedOn",
      heldSales: "id, createdAt",
    });
    this.version(12).stores({
      demoInvoices: "id, createdAt",
      demoStockCounts: "id, createdAt",
    });
    this.version(13).stores({
      demoPriceLevels: "id, name",
      demoTiers: "id, name",
    });
    this.version(14).stores({
      demoJournal: "id, date",
    });
    this.version(15).stores({
      demoStaff: "id, name",
      demoAttendance: "id, date, staffId",
      demoPayrollRuns: "id, period",
    });
    this.version(16).stores({
      demoPromos: "id, productId",
      demoStampSettings: "id",
    });
    this.version(17).stores({
      demoPartners: "id, name",
      demoPartnerPayouts: "id, partnerId",
      // Each consignment keeps its lines and moves inside it.
      demoConsignments: "id, createdAt",
    });
    this.version(18).stores({
      demoLocations: "id, name",
      demoLocationStock: "id, locationId, productId",
      demoTransfers: "id, createdAt",
    });
    this.version(19).stores({
      demoAssets: "id, acquiredOn",
    });
    this.version(20).stores({
      demoOnlineSettings: "id",
      demoOnlineListings: "id",
      demoOnlineOrders: "id, createdAt",
    });
    this.version(21).stores({
      demoReturns: "id, saleId, shiftId, createdAt",
    });
  }
}

export const offlineDatabase = new BiznizerDatabase();