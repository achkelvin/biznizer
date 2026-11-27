"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { createPayable } from "@/lib/debts/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import {
  createMaterial,
  deleteMaterial,
  getMaterialMovements,
  getMaterials,
  getSuppliers,
  MATERIAL_KINDS,
  materialKindLabels,
  movementReasonLabels,
  recordMaterialMovement,
  updateMaterial,
  type Material,
  type MaterialKind,
  type MaterialMovement,
  type MaterialUnit,
  type Supplier,
} from "@/lib/materials/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type Panel = "purchase" | "adjust" | "material";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyPurchase = { materialId: "", supplierId: "", quantity: "", totalPaid: "", reference: "", unpaid: false, dueOn: "" };
const emptyAdjust = { materialId: "", quantityDelta: "", reason: "adjustment" as "adjustment" | "waste", reference: "" };
const emptyMaterial = { name: "", kind: "oil" as MaterialKind, unit: "ml" as MaterialUnit, avgCost: "", stock: "", lowStockAt: "" };

/** Sensible unit for each kind, so the form fills it in. */
const defaultUnit = (kind: MaterialKind): MaterialUnit => (kind === "oil" || kind === "alcohol" ? "ml" : "pcs");
const isLow = (material: Material) => material.stock <= material.lowStockAt;

export default function MaterialsPage() {
  const { currency, rate, locale, formatMoney, convertInput, parseInput, formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [movements, setMovements] = useState<MaterialMovement[]>([]);
  const [panel, setPanel] = useState<Panel>("purchase");
  const [purchase, setPurchase] = useState(emptyPurchase);
  const [adjust, setAdjust] = useState(emptyAdjust);
  const [materialForm, setMaterialForm] = useState(emptyMaterial);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading materials...", "Memuat bahan..."));

  const canEdit = role === "owner" || role === "manager";

  // Per-unit costs are small (an ml of alcohol is about Rp 150), so they get more decimals than prices.
  const unitMoney = (idrValue: number) => new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: currency === "IDR" ? 2 : 4 }).format(currency === "IDR" ? idrValue : idrValue / rate);
  const quantity = (value: number, unit: MaterialUnit) => `${value.toLocaleString(locale, { maximumFractionDigits: 2 })} ${unit}`;
  const shownInput = (idrValue: number, digits: number) => String(Number(convertInput(idrValue).toFixed(currency === "IDR" ? 2 : digits)));

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, materialRows, supplierRows, movementRows] = await Promise.all([getCurrentUserRole(), getMaterials(), getSuppliers(), getMaterialMovements()]);
      setRole(currentRole);
      setMaterials(materialRows);
      setSuppliers(supplierRows);
      setMovements(movementRows);
      setStatus(message ?? text(`${materialRows.length} materials`, `${materialRows.length} bahan`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load materials.", "Gagal memuat bahan."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const summary = useMemo(() => ({ value: materials.reduce((sum, material) => sum + material.stock * material.avgCost, 0), low: materials.filter(isLow).length }), [materials]);
  const purchaseMaterial = materials.find((material) => material.id === purchase.materialId);
  const adjustMaterial = materials.find((material) => material.id === adjust.materialId);
  const purchasePerUnit = Number(purchase.quantity) > 0 && purchase.totalPaid ? parseInput(purchase.totalPaid) / Number(purchase.quantity) : null;

  async function run(working: Text, done: Text, action: () => Promise<unknown>) {
    setIsSaving(true);
    setStatus(working);
    try {
      await action();
      await load(done);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function handlePurchase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const bought = Number(purchase.quantity);
    const unitCost = bought > 0 ? parseInput(purchase.totalPaid) / bought : 0;
    const name = purchaseMaterial?.name ?? "";
    const unit = purchaseMaterial?.unit ?? "";
    const done = purchase.unpaid ? text(`Purchase of ${name} recorded, bill added to Debts`, `Pembelian ${name} tercatat, tagihan masuk Utang piutang`) : text(`Purchase of ${name} recorded`, `Pembelian ${name} tercatat`);
    if (await run(text("Recording purchase...", "Mencatat pembelian..."), done, async () => {
      const movementId = await recordMaterialMovement({ materialId: purchase.materialId, quantityDelta: bought, reason: "purchase", unitCost, supplierId: purchase.supplierId || null, reference: purchase.reference });
      // Bought on credit: the stock is in, and the bill waits on the Debts page. The bill points at
      // the purchase, so the books record it as owed to the supplier instead of paid in cash.
      if (purchase.unpaid) await createPayable({ supplierId: purchase.supplierId || null, description: `${name} ${bought} ${unit}${purchase.reference ? ` · ${purchase.reference}` : ""}`, amount: parseInput(purchase.totalPaid), dueOn: purchase.dueOn || null, materialMovementId: movementId });
    })) setPurchase(emptyPurchase);
  }

  async function handleAdjust(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const delta = Number(adjust.quantityDelta);
    // Waste always takes stock away, whichever sign was typed.
    const quantityDelta = adjust.reason === "waste" ? -Math.abs(delta) : delta;
    if (await run(text("Updating stock...", "Memperbarui stok..."), text("Material stock updated", "Stok bahan diperbarui"), () => recordMaterialMovement({ materialId: adjust.materialId, quantityDelta, reason: adjust.reason, reference: adjust.reference }))) setAdjust(emptyAdjust);
  }

  function startEdit(material: Material) {
    setConfirmingDelete(null);
    setEditingId(material.id);
    setPanel("material");
    setMaterialForm({ name: material.name, kind: material.kind, unit: material.unit, avgCost: shownInput(material.avgCost, 4), stock: String(material.stock), lowStockAt: String(material.lowStockAt) });
  }

  function cancelEdit() {
    setEditingId(null);
    setMaterialForm(emptyMaterial);
  }

  async function handleMaterial(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { name: materialForm.name, kind: materialForm.kind, unit: materialForm.unit, avgCost: parseInput(materialForm.avgCost || "0"), lowStockAt: Number(materialForm.lowStockAt) || 0 };
    const saved = editingId
      ? await run(text("Saving material...", "Menyimpan bahan..."), text(`${input.name} updated`, `${input.name} diperbarui`), () => updateMaterial(editingId, input))
      : await run(text("Adding material...", "Menambah bahan..."), text(`${input.name} added`, `${input.name} ditambahkan`), () => createMaterial({ ...input, stock: Number(materialForm.stock) || 0 }));
    if (saved) cancelEdit();
  }

  async function handleDelete(material: Material) {
    setConfirmingDelete(null);
    if (await run(text("Deleting material...", "Menghapus bahan..."), text(`${material.name} deleted`, `${material.name} dihapus`), () => deleteMaterial(material.id)) && editingId === material.id) cancelEdit();
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Materials", "Bahan baku")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Materials are restricted to managers and owners.", "Halaman bahan baku hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const panels: Array<{ id: Panel; label: string }> = [
    { id: "purchase", label: t("Purchase", "Pembelian") },
    { id: "adjust", label: t("Adjust", "Sesuaikan") },
    { id: "material", label: editingId ? t("Edit", "Ubah") : t("New material", "Bahan baru") },
  ];

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Materials", "Bahan baku")} subtitle={t("Oils, alcohol, bottles and packaging", "Minyak, alkohol, botol, dan kemasan")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="min-w-0 space-y-6">
          <div className="surface p-5 sm:p-6">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-sm text-muted">{t("Stock value at cost", "Nilai stok (HPP)")}</p>
                <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{formatMoney(summary.value)}</h2>
                <p className={`mt-1 text-sm ${summary.low > 0 ? "text-brand-strong" : "text-muted"}`}>{t(`${summary.low} material(s) at or below their alert level`, `${summary.low} bahan di bawah batas peringatan`)}</p>
              </div>
              <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
            </div>

            <div className="inset-panel overflow-x-auto">
              <div className="min-w-[640px]">
                <div className="grid grid-cols-[minmax(150px,1fr)_100px_110px_90px_120px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                  <span>{t("Material", "Bahan")}</span>
                  <span className="text-right">{t("Stock", "Stok")}</span>
                  <span className="text-right">{t("Avg cost", "Biaya rata-rata")}</span>
                  <span className="text-right">{t("Value", "Nilai")}</span>
                  <span className="text-right">{t("Actions", "Aksi")}</span>
                </div>
                {materials.length === 0 ? <p className="p-8 text-sm text-muted">{t("No materials yet. Add your oils, alcohol, bottles and packaging.", "Belum ada bahan. Tambahkan minyak, alkohol, botol, dan kemasan.")}</p> : materials.map((material) => (
                  <div className={`grid grid-cols-[minmax(150px,1fr)_100px_110px_90px_120px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === material.id ? "bg-white/70" : ""}`} key={material.id}>
                    <div className="min-w-0">
                      <p className="font-semibold leading-snug text-ink">{material.name}</p>
                      <p className="mt-1 text-xs text-muted">{tx(materialKindLabels[material.kind])}{isLow(material) ? <span className="font-semibold text-brand-strong"> · {t("Low", "Menipis")}</span> : null}</p>
                    </div>
                    <span className={`text-right text-sm font-semibold ${isLow(material) ? "text-brand-strong" : "text-ink"}`}>{quantity(material.stock, material.unit)}</span>
                    <span className="text-right text-sm text-muted">{unitMoney(material.avgCost)}<span className="text-xs">/{material.unit}</span></span>
                    <span className="text-right text-sm font-semibold">{formatMoney(material.stock * material.avgCost)}</span>
                    <div className="flex justify-end gap-1">
                      {confirmingDelete === material.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(material)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button aria-label={t(`Edit ${material.name}`, `Ubah ${material.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(material)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete ${material.name}`, `Hapus ${material.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(material.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="surface p-5 sm:p-6">
            <h3 className="text-xl font-semibold text-ink">{t("Material movements", "Pergerakan bahan")}</h3>
            <p className="mt-1 text-sm text-muted">{t("Purchases, production use and stock takes, newest first.", "Pembelian, pemakaian produksi, dan stok opname, terbaru di atas.")}</p>
            <div className="mt-4 space-y-3">
              {movements.length === 0 ? <p className="text-sm text-muted">{t("Nothing recorded yet.", "Belum ada catatan.")}</p> : movements.map((movement) => (
                <div className="flex items-center justify-between gap-4 border-b border-ink/10 pb-3 last:border-0" key={movement.id}>
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-ink">{movement.materialName}</p>
                    <p className="truncate text-xs text-muted">{tx(movementReasonLabels[movement.reason])}{movement.supplierName ? ` · ${movement.supplierName}` : ""}{movement.reference ? ` · ${movement.reference}` : ""}{movement.reason === "purchase" ? ` · ${formatMoney(movement.quantityDelta * movement.unitCost)}` : ""}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={`font-semibold ${movement.quantityDelta > 0 ? "text-success" : "text-brand-strong"}`}>{movement.quantityDelta > 0 ? "+" : ""}{quantity(movement.quantityDelta, movement.unit)}</p>
                    <p className="text-xs text-muted">{formatDate(movement.createdAt)}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <aside className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24">
          <div aria-label={t("Choose a form", "Pilih formulir")} className="segmented flex text-sm" role="group">
            {panels.map((option) => <button aria-pressed={panel === option.id} className="flex-1 px-3 py-2" key={option.id} onClick={() => setPanel(option.id)} type="button">{option.label}</button>)}
          </div>

          {panel === "purchase" ? (
            <form className="mt-5 space-y-4" onSubmit={(event) => void handlePurchase(event)}>
              <p className="text-sm leading-6 text-muted">{t("Adds the stock and updates the material's average cost.", "Menambah stok dan memperbarui biaya rata-rata bahan.")}</p>
              <label className="block text-sm font-semibold text-ink">
                {t("Material", "Bahan")}
                <select required className="input-field" value={purchase.materialId} onChange={(event) => setPurchase({ ...purchase, materialId: event.target.value })}>
                  <option value="">{t("Select material", "Pilih bahan")}</option>
                  {materials.map((material) => <option key={material.id} value={material.id}>{material.name}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Supplier", "Pemasok")}
                <select className="input-field" value={purchase.supplierId} onChange={(event) => setPurchase({ ...purchase, supplierId: event.target.value })}>
                  <option value="">{t("No supplier", "Tanpa pemasok")}</option>
                  {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                </select>
                <Link className="mt-1 inline-block text-xs font-semibold text-brand-strong underline-offset-2 hover:underline" href="/suppliers">{t("Manage suppliers", "Kelola pemasok")}</Link>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-semibold text-ink">
                  {t("Quantity", "Jumlah")}{purchaseMaterial ? ` (${purchaseMaterial.unit})` : ""}
                  <input required className="input-field" min="0" step="any" type="number" value={purchase.quantity} onChange={(event) => setPurchase({ ...purchase, quantity: event.target.value })} />
                </label>
                <label className="block text-sm font-semibold text-ink">
                  {t("Total paid", "Total bayar")} ({currency})
                  <input required className="input-field" min="0" step="any" type="number" value={purchase.totalPaid} onChange={(event) => setPurchase({ ...purchase, totalPaid: event.target.value })} />
                </label>
              </div>
              {purchasePerUnit !== null && purchaseMaterial ? <p className="text-xs text-muted">{t("Price per unit", "Harga per unit")}: <strong className="text-ink">{unitMoney(purchasePerUnit)}/{purchaseMaterial.unit}</strong> · {t("current average", "rata-rata saat ini")} {unitMoney(purchaseMaterial.avgCost)}</p> : null}
              <label className="block text-sm font-semibold text-ink">
                {t("Invoice / note", "Faktur / catatan")}
                <input className="input-field" value={purchase.reference} onChange={(event) => setPurchase({ ...purchase, reference: event.target.value })} />
              </label>
              <label className="flex items-center gap-2 text-sm font-semibold text-ink">
                <input checked={purchase.unpaid} type="checkbox" onChange={(event) => setPurchase({ ...purchase, unpaid: event.target.checked })} />
                {t("Not paid yet (add the bill to Debts)", "Belum dibayar (tagihan masuk Utang piutang)")}
              </label>
              {purchase.unpaid ? <label className="block text-sm font-semibold text-ink">{t("Due on", "Jatuh tempo")}<input className="input-field" type="date" value={purchase.dueOn} onChange={(event) => setPurchase({ ...purchase, dueOn: event.target.value })} /></label> : null}
              <button className="primary-btn w-full py-4" disabled={isSaving} type="submit">{t("Record purchase", "Catat pembelian")}</button>
            </form>
          ) : null}

          {panel === "adjust" ? (
            <form className="mt-5 space-y-4" onSubmit={(event) => void handleAdjust(event)}>
              <p className="text-sm leading-6 text-muted">{t("For stock takes and spills. Production use is recorded when you finish a batch.", "Untuk stok opname dan tumpahan. Pemakaian produksi tercatat saat batch diselesaikan.")}</p>
              <label className="block text-sm font-semibold text-ink">
                {t("Material", "Bahan")}
                <select required className="input-field" value={adjust.materialId} onChange={(event) => setAdjust({ ...adjust, materialId: event.target.value })}>
                  <option value="">{t("Select material", "Pilih bahan")}</option>
                  {materials.map((material) => <option key={material.id} value={material.id}>{material.name} · {quantity(material.stock, material.unit)}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Reason", "Alasan")}
                <select className="input-field" value={adjust.reason} onChange={(event) => setAdjust({ ...adjust, reason: event.target.value as "adjustment" | "waste" })}>
                  <option value="adjustment">{tx(movementReasonLabels.adjustment)}</option>
                  <option value="waste">{tx(movementReasonLabels.waste)}</option>
                </select>
              </label>
              <label className="block text-sm font-semibold text-ink">
                {adjust.reason === "waste" ? t("Amount lost", "Jumlah hilang") : t("Quantity change", "Perubahan jumlah")}{adjustMaterial ? ` (${adjustMaterial.unit})` : ""}
                <input required className="input-field" placeholder={adjust.reason === "waste" ? t("e.g. 15", "mis. 15") : t("e.g. 100 or -20", "mis. 100 atau -20")} step="any" type="number" value={adjust.quantityDelta} onChange={(event) => setAdjust({ ...adjust, quantityDelta: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Note", "Catatan")}
                <input className="input-field" value={adjust.reference} onChange={(event) => setAdjust({ ...adjust, reference: event.target.value })} />
              </label>
              <button className="primary-btn w-full py-4" disabled={isSaving} type="submit">{t("Apply", "Terapkan")}</button>
            </form>
          ) : null}

          {panel === "material" ? (
            <form className="mt-5 space-y-4" onSubmit={(event) => void handleMaterial(event)}>
              <label className="block text-sm font-semibold text-ink">
                {t("Name", "Nama")}
                <input required className="input-field" placeholder={t("e.g. Oud fragrance oil", "mis. Minyak fragrance oud")} value={materialForm.name} onChange={(event) => setMaterialForm({ ...materialForm, name: event.target.value })} />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-semibold text-ink">
                  {t("Used as", "Dipakai sebagai")}
                  <select className="input-field" value={materialForm.kind} onChange={(event) => { const kind = event.target.value as MaterialKind; setMaterialForm({ ...materialForm, kind, unit: editingId ? materialForm.unit : defaultUnit(kind) }); }}>
                    {MATERIAL_KINDS.map((kind) => <option key={kind} value={kind}>{tx(materialKindLabels[kind])}</option>)}
                  </select>
                </label>
                <label className="block text-sm font-semibold text-ink">
                  {t("Unit", "Satuan")}
                  <select className="input-field" value={materialForm.unit} onChange={(event) => setMaterialForm({ ...materialForm, unit: event.target.value as MaterialUnit })}>
                    <option value="ml">ml</option>
                    <option value="g">g</option>
                    <option value="pcs">pcs</option>
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-semibold text-ink">
                  {t("Cost per unit", "Biaya per unit")} ({currency})
                  <input className="input-field" min="0" step="any" type="number" value={materialForm.avgCost} onChange={(event) => setMaterialForm({ ...materialForm, avgCost: event.target.value })} />
                </label>
                <label className="block text-sm font-semibold text-ink">
                  {editingId ? t("Stock (read only)", "Stok (hanya baca)") : t("Stock on hand", "Stok sekarang")}
                  <input className="input-field disabled:opacity-60" disabled={Boolean(editingId)} min="0" step="any" type="number" value={materialForm.stock} onChange={(event) => setMaterialForm({ ...materialForm, stock: event.target.value })} />
                </label>
              </div>
              <label className="block text-sm font-semibold text-ink">
                {t("Low stock alert at", "Peringatan stok di")} ({materialForm.unit})
                <input className="input-field" min="0" step="any" type="number" value={materialForm.lowStockAt} onChange={(event) => setMaterialForm({ ...materialForm, lowStockAt: event.target.value })} />
              </label>
              <p className="text-xs leading-5 text-muted">{editingId ? t("Change stock with a purchase or an adjustment, so every change is logged.", "Ubah stok lewat pembelian atau penyesuaian, agar setiap perubahan tercatat.") : t("Purchases update the cost per unit automatically after this.", "Setelah ini, pembelian akan memperbarui biaya per unit secara otomatis.")}</p>
              <button className="primary-btn w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add material", "Tambah bahan")}</button>
              {editingId ? <button className="secondary-btn w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
            </form>
          ) : null}
        </aside>
      </div>
    </main>
  );
}
