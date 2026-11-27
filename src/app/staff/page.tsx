"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { createStaff, DEFAULT_PAY, deleteStaff, getStaff, updateStaff, type PayType, type Staff } from "@/lib/staff/repository";
import { getCurrentUserRole, getTeamMembers, type StoreRole, type TeamMember } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { name: "", phone: "", position: "", userId: "", joinedOn: "", active: true, notes: "", payType: "monthly" as PayType, basePay: "", allowance: "", overtimeRate: "", absenceDeduction: "", commissionPct: "" };

export default function StaffPage() {
  const { currency, formatMoney, convertInput, parseInput, roleLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading staff...", "Memuat karyawan..."));

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows] = await Promise.all([getCurrentUserRole(), getStaff()]);
      setRole(currentRole);
      setStaff(rows);
      // Only the owner can list logins; managers can still keep the staff list.
      setMembers(currentRole === "owner" ? await getTeamMembers().catch(() => []) : []);
      const active = rows.filter((row) => row.active).length;
      setStatus(message ?? text(`${active} working`, `${active} aktif`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load staff.", "Gagal memuat karyawan."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const isOwner = role === "owner";
  const canEdit = isOwner || role === "manager";
  const money = (value: number) => (value ? String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2))) : "");
  const toRupiah = (value: string) => (value.trim() === "" ? 0 : Math.round(parseInput(value)));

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

  function startEdit(row: Staff) {
    setConfirmingDelete(null);
    setEditingId(row.id);
    const pay = row.pay ?? DEFAULT_PAY;
    setForm({ name: row.name, phone: row.phone, position: row.position, userId: row.userId ?? "", joinedOn: row.joinedOn ?? "", active: row.active, notes: row.notes, payType: pay.payType, basePay: money(pay.basePay), allowance: money(pay.allowance), overtimeRate: money(pay.overtimeRate), absenceDeduction: money(pay.absenceDeduction), commissionPct: pay.commissionPct ? String(pay.commissionPct) : "" });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { name: form.name, phone: form.phone, position: form.position, userId: form.userId || null, joinedOn: form.joinedOn || null, active: form.active, notes: form.notes };
    // Managers cannot see or change pay, so it is only sent by the owner.
    const pay = isOwner ? { payType: form.payType, basePay: toRupiah(form.basePay), allowance: toRupiah(form.allowance), overtimeRate: toRupiah(form.overtimeRate), absenceDeduction: form.payType === "monthly" ? toRupiah(form.absenceDeduction) : 0, commissionPct: Number(form.commissionPct) || 0 } : null;
    const name = form.name.trim();
    const saved = editingId
      ? await run(text("Saving...", "Menyimpan..."), text(`${name} updated`, `${name} diperbarui`), () => updateStaff(editingId, input, pay))
      : await run(text("Adding...", "Menambah..."), text(`${name} added`, `${name} ditambahkan`), () => createStaff(input, pay));
    if (saved) cancelEdit();
  }

  async function handleDelete(row: Staff) {
    setConfirmingDelete(null);
    if (await run(text("Deleting...", "Menghapus..."), text(`${row.name} deleted`, `${row.name} dihapus`), () => deleteStaff(row.id)) && editingId === row.id) cancelEdit();
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Staff", "Karyawan")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("The staff list is kept by managers and owners.", "Daftar karyawan diurus oleh manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const memberLabel = (userId: string) => {
    const member = members.find((row) => row.userId === userId);
    return member ? `${roleLabel(member.role)} · ${userId.slice(0, 8)}` : userId.slice(0, 8);
  };
  const payText = (row: Staff) => {
    if (!row.pay) return "";
    if (!row.pay.basePay && !row.pay.allowance && !row.pay.commissionPct) return t("No pay set", "Gaji belum diatur");
    const base = row.pay.payType === "monthly" ? t(`${formatMoney(row.pay.basePay)} / month`, `${formatMoney(row.pay.basePay)} / bulan`) : t(`${formatMoney(row.pay.basePay)} / day`, `${formatMoney(row.pay.basePay)} / hari`);
    return [base, row.pay.allowance ? t(`+ ${formatMoney(row.pay.allowance)} allowance`, `+ tunjangan ${formatMoney(row.pay.allowance)}`) : "", row.pay.commissionPct ? t(`${row.pay.commissionPct}% commission`, `komisi ${row.pay.commissionPct}%`) : ""].filter(Boolean).join(" · ");
  };
  const labelClass = "block text-sm font-semibold text-ink";

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav right={<><Link className="nav-link" href="/attendance">{t("Attendance", "Absensi")}</Link>{isOwner ? <Link className="nav-link" href="/payroll">{t("Payroll", "Penggajian")}</Link> : null}</>} subtitle={t("The people who work for the shop", "Orang-orang yang bekerja di toko")} title={t("Staff", "Karyawan")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Team", "Tim")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Staff", "Karyawan")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          <div className="space-y-2">
            {staff.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("No staff yet. Add the people who work in the shop or in production, with or without a login.", "Belum ada karyawan. Tambahkan orang yang bekerja di toko atau produksi, punya login atau tidak.")}</p> : staff.map((row) => (
              <div className={`inset-panel flex flex-wrap items-start justify-between gap-3 p-4 ${editingId === row.id ? "bg-white/70" : ""} ${row.active ? "" : "opacity-60"}`} key={row.id}>
                <div className="min-w-0">
                  <p className="font-semibold text-ink">{row.name}{row.active ? null : <span className="ml-2 rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-semibold text-muted">{t("Left", "Keluar")}</span>}</p>
                  <p className="mt-0.5 text-xs text-muted">{[row.position, row.phone, row.userId ? t(`login ${memberLabel(row.userId)}`, `login ${memberLabel(row.userId)}`) : ""].filter(Boolean).join(" · ") || "—"}</p>
                  {isOwner ? <p className="mt-1 text-xs font-semibold text-ink">{payText(row)}</p> : null}
                </div>
                <div className="flex gap-1">
                  {confirmingDelete === row.id ? (
                    <>
                      <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(row)} type="button">{t("Confirm", "Konfirmasi")}</button>
                      <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                    </>
                  ) : (
                    <>
                      <button aria-label={t(`Edit ${row.name}`, `Ubah ${row.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(row)} type="button">{t("Edit", "Ubah")}</button>
                      <button aria-label={t(`Delete ${row.name}`, `Hapus ${row.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(row.id)} type="button">{t("Delete", "Hapus")}</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-4 text-xs leading-5 text-muted">{t("Someone who leaves: untick Still working, so their past attendance and payslips stay. Delete removes their attendance too.", "Karyawan yang keluar: hapus centang Masih bekerja, agar absensi dan slip gaji lama tetap ada. Hapus juga menghapus absensinya.")}</p>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit staff member", "Ubah karyawan") : t("New staff member", "Karyawan baru")}</h2>
          <div className="mt-5 space-y-4">
            <label className={labelClass}>{t("Name", "Nama")}<input className="input-field" required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className={labelClass}>{t("Job", "Jabatan")}<input className="input-field" placeholder={t("e.g. Cashier", "mis. Kasir")} value={form.position} onChange={(event) => setForm({ ...form, position: event.target.value })} /></label>
              <label className={labelClass}>{t("Phone / WhatsApp", "Telepon / WhatsApp")}<input className="input-field" inputMode="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className={labelClass}>{t("Started on", "Mulai bekerja")}<input className="input-field" type="date" value={form.joinedOn} onChange={(event) => setForm({ ...form, joinedOn: event.target.value })} /></label>
              {isOwner ? (
                <label className={labelClass}>{t("Their login", "Login mereka")}
                  <select className="input-field" value={form.userId} onChange={(event) => setForm({ ...form, userId: event.target.value })}>
                    <option value="">{t("No login", "Tanpa login")}</option>
                    {members.map((member) => <option key={member.userId} value={member.userId}>{memberLabel(member.userId)}</option>)}
                  </select>
                </label>
              ) : null}
            </div>
            <label className="flex items-center gap-3 text-sm font-semibold text-ink"><input checked={form.active} className="h-4 w-4 accent-[var(--brand)]" type="checkbox" onChange={(event) => setForm({ ...form, active: event.target.checked })} />{t("Still working here", "Masih bekerja")}</label>

            {isOwner ? (
              <fieldset className="space-y-3 border-t border-ink/10 pt-4">
                <legend className="text-sm font-semibold text-ink">{t("Pay (only you can see this)", "Gaji (hanya Anda yang bisa melihat)")}</legend>
                <div aria-label={t("Pay type", "Jenis gaji")} className="segmented flex text-sm" role="group">
                  <button aria-pressed={form.payType === "monthly"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, payType: "monthly" })} type="button">{t("Monthly salary", "Gaji bulanan")}</button>
                  <button aria-pressed={form.payType === "daily"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, payType: "daily" })} type="button">{t("Daily wage", "Upah harian")}</button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className={labelClass}>{form.payType === "monthly" ? t("Salary per month", "Gaji per bulan") : t("Wage per day worked", "Upah per hari kerja")} ({currency})<input className="input-field" min="0" placeholder="0" step="any" type="number" value={form.basePay} onChange={(event) => setForm({ ...form, basePay: event.target.value })} /></label>
                  <label className={labelClass}>{t("Allowance per month", "Tunjangan per bulan")} ({currency})<input className="input-field" min="0" placeholder="0" step="any" type="number" value={form.allowance} onChange={(event) => setForm({ ...form, allowance: event.target.value })} /></label>
                  <label className={labelClass}>{t("Overtime per hour", "Lembur per jam")} ({currency})<input className="input-field" min="0" placeholder="0" step="any" type="number" value={form.overtimeRate} onChange={(event) => setForm({ ...form, overtimeRate: event.target.value })} /></label>
                  <label className={labelClass}>{t("Commission on sales", "Komisi penjualan")} (%)<input className="input-field" max="100" min="0" placeholder="0" step="0.5" type="number" value={form.commissionPct} onChange={(event) => setForm({ ...form, commissionPct: event.target.value })} /></label>
                  {form.payType === "monthly" ? <label className={`${labelClass} col-span-2`}>{t("Taken off per day absent without leave", "Potongan per hari alpa")} ({currency})<input className="input-field" min="0" placeholder="0" step="any" type="number" value={form.absenceDeduction} onChange={(event) => setForm({ ...form, absenceDeduction: event.target.value })} /></label> : null}
                </div>
                <p className="text-xs leading-5 text-muted">{t("Commission counts sales rung up under their login, before tax. Sick days, permission and leave are paid for monthly staff; daily staff are paid for days worked.", "Komisi dihitung dari penjualan dengan login mereka, sebelum pajak. Sakit, izin, dan cuti tetap dibayar untuk karyawan bulanan; karyawan harian dibayar per hari kerja.")}</p>
              </fieldset>
            ) : null}

            <label className={labelClass}>{t("Notes", "Catatan")}<textarea className="input-field min-h-16 resize-none" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></label>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add staff member", "Tambah karyawan")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
        </form>
      </div>
    </main>
  );
}
