"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { addDays, localDateKey } from "@/lib/reports/summary";
import { monthRange } from "@/lib/staff/payroll";
import { ATTENDANCE_STATUSES, attendanceLabels, clearAttendance, getAttendance, getStaff, saveAttendance, type Attendance, type AttendanceStatus, type Staff } from "@/lib/staff/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type Row = { status: AttendanceStatus; clockIn: string; clockOut: string; overtime: string; note: string };

const toRow = (record: Attendance): Row => ({ status: record.status, clockIn: record.clockIn ?? "", clockOut: record.clockOut ?? "", overtime: record.overtimeHours ? String(record.overtimeHours) : "", note: record.note });
const sameRow = (left: Row | null | undefined, right: Row | null | undefined) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
const nowTime = () => new Date().toTimeString().slice(0, 5);

export default function AttendancePage() {
  const { formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [date, setDate] = useState("");
  // What is on screen for the day, and what is saved, by staff id. null means nothing recorded.
  const [rows, setRows] = useState<Record<string, Row | null>>({});
  const [saved, setSaved] = useState<Record<string, Row | null>>({});
  const [month, setMonth] = useState<Attendance[]>([]);
  const [status, setStatus] = useState<Text>(text("Loading attendance...", "Memuat absensi..."));
  const [isSaving, setIsSaving] = useState(false);

  const load = useCallback(async (day: string, message?: Text) => {
    try {
      const { from, to } = monthRange(day.slice(0, 7));
      const [currentRole, people, records] = await Promise.all([getCurrentUserRole(), getStaff(), getAttendance(from, to)]);
      setRole(currentRole);
      setStaff(people.filter((person) => person.active));
      setMonth(records);
      const today = Object.fromEntries(records.filter((record) => record.date === day).map((record) => [record.staffId, toRow(record)]));
      setRows(today);
      setSaved(today);
      setStatus(message ?? text(`${Object.keys(today).length} recorded`, `${Object.keys(today).length} tercatat`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load attendance.", "Gagal memuat absensi."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => {
      const today = localDateKey(new Date());
      setDate(today);
      void load(today);
    }, 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const canEdit = role === "owner" || role === "manager";
  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Attendance", "Absensi")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Attendance is recorded by managers and owners.", "Absensi dicatat oleh manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const changed = staff.filter((person) => !sameRow(rows[person.id], saved[person.id]));
  const blank = (statusValue: AttendanceStatus = "present"): Row => ({ status: statusValue, clockIn: "", clockOut: "", overtime: "", note: "" });
  const update = (staffId: string, changes: Partial<Row>) => setRows({ ...rows, [staffId]: { ...(rows[staffId] ?? blank()), ...changes } });

  function goTo(day: string) {
    if (changed.length > 0) {
      setStatus(text("Save or undo the changes for this day first.", "Simpan atau batalkan perubahan hari ini dulu."));
      return;
    }
    setDate(day);
    void load(day);
  }

  async function persist(people: Staff[], next: Record<string, Row | null>, done: Text) {
    setIsSaving(true);
    setStatus(text("Saving...", "Menyimpan..."));
    try {
      const toSave = people.filter((person) => next[person.id]);
      const toClear = people.filter((person) => !next[person.id] && saved[person.id]);
      await saveAttendance(toSave.map((person) => {
        const row = next[person.id] as Row;
        return { staffId: person.id, date, status: row.status, clockIn: row.clockIn || null, clockOut: row.clockOut || null, overtimeHours: Number(row.overtime) || 0, note: row.note };
      }));
      for (const person of toClear) await clearAttendance(person.id, date);
      await load(date, done);
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not save attendance.", "Gagal menyimpan absensi."));
    } finally {
      setIsSaving(false);
    }
  }

  /** Clock-in or clock-out at this minute, saved straight away for that person. */
  function clock(person: Staff, which: "clockIn" | "clockOut") {
    const current = rows[person.id] ?? blank();
    const next = { ...rows, [person.id]: { ...current, [which]: nowTime() } };
    setRows(next);
    void persist([person], next, which === "clockIn" ? text(`${person.name} clocked in`, `${person.name} masuk`) : text(`${person.name} clocked out`, `${person.name} pulang`));
  }

  function everyonePresent() {
    const next = { ...rows };
    for (const person of staff) if (!next[person.id]) next[person.id] = blank("present");
    setRows(next);
  }

  const dayTitle = date ? formatDate(`${date}T00:00:00`, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "";
  const monthTitle = date ? formatDate(`${date.slice(0, 7)}-01T00:00:00`, { month: "long", year: "numeric" }) : "";
  const recap = (person: Staff) => {
    const mine = month.filter((record) => record.staffId === person.id);
    const count = (value: AttendanceStatus) => mine.filter((record) => record.status === value).length;
    return { counts: ATTENDANCE_STATUSES.map((value) => count(value)), overtime: Math.round(mine.reduce((sum, record) => sum + record.overtimeHours, 0) * 100) / 100 };
  };

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav right={<Link className="nav-link" href="/staff">{t("Staff", "Karyawan")}</Link>} subtitle={t("Who worked each day, with clock-in, clock-out and overtime", "Siapa bekerja tiap hari, dengan jam masuk, pulang, dan lembur")} title={t("Attendance", "Absensi")} />

      <div className="mx-auto max-w-6xl space-y-6 p-6 sm:p-10">
        <section className="surface p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button aria-label={t("Previous day", "Hari sebelumnya")} className="secondary-btn px-3 py-2 text-sm" onClick={() => goTo(addDays(date, -1))} type="button">‹</button>
              <label className="sr-only" htmlFor="attendance-date">{t("Day", "Hari")}</label>
              <input className="field px-3 py-2 text-sm outline-none" id="attendance-date" type="date" value={date} onChange={(event) => event.target.value && goTo(event.target.value)} />
              <button aria-label={t("Next day", "Hari berikutnya")} className="secondary-btn px-3 py-2 text-sm" onClick={() => goTo(addDays(date, 1))} type="button">›</button>
              <h2 className="ml-2 text-xl font-semibold">{dayTitle}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          {staff.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("No staff yet.", "Belum ada karyawan.")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/staff">{t("Add them on the Staff page", "Tambahkan di halaman Karyawan")}</Link></p> : (
            <div className="space-y-2">
              {staff.map((person) => {
                const row = rows[person.id];
                return (
                  <div className="inset-panel p-3" key={person.id}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-40">
                        <p className="font-semibold">{person.name}</p>
                        <p className="text-xs text-muted">{person.position || "—"}{!row ? ` · ${t("not recorded", "belum dicatat")}` : ""}</p>
                      </div>
                      <div aria-label={t(`Status of ${person.name}`, `Status ${person.name}`)} className="segmented flex flex-wrap text-xs" role="group">
                        {ATTENDANCE_STATUSES.map((value) => <button aria-pressed={row?.status === value} className="px-2.5 py-1.5" key={value} onClick={() => update(person.id, { status: value })} type="button">{tx(attendanceLabels[value])}</button>)}
                      </div>
                    </div>
                    {row ? (
                      <div className="mt-3 flex flex-wrap items-end gap-2 text-xs">
                        <label className="font-semibold">{t("In", "Masuk")}<span className="mt-1 flex gap-1"><input className="field w-24 px-2 py-1.5 text-sm outline-none" type="time" value={row.clockIn} onChange={(event) => update(person.id, { clockIn: event.target.value })} /><button className="rounded-lg px-2 py-1 font-semibold text-muted hover:bg-white/70 hover:text-ink" disabled={isSaving} onClick={() => clock(person, "clockIn")} type="button">{t("Now", "Sekarang")}</button></span></label>
                        <label className="font-semibold">{t("Out", "Pulang")}<span className="mt-1 flex gap-1"><input className="field w-24 px-2 py-1.5 text-sm outline-none" type="time" value={row.clockOut} onChange={(event) => update(person.id, { clockOut: event.target.value })} /><button className="rounded-lg px-2 py-1 font-semibold text-muted hover:bg-white/70 hover:text-ink" disabled={isSaving} onClick={() => clock(person, "clockOut")} type="button">{t("Now", "Sekarang")}</button></span></label>
                        <label className="font-semibold">{t("Overtime (hours)", "Lembur (jam)")}<input className="field mt-1 block w-24 px-2 py-1.5 text-sm outline-none" max="24" min="0" step="0.5" type="number" value={row.overtime} onChange={(event) => update(person.id, { overtime: event.target.value })} /></label>
                        <label className="min-w-40 flex-1 font-semibold">{t("Note", "Catatan")}<input className="field mt-1 block w-full px-2 py-1.5 text-sm outline-none" value={row.note} onChange={(event) => update(person.id, { note: event.target.value })} /></label>
                        <button className="rounded-lg px-2.5 py-1.5 font-semibold text-brand-strong hover:bg-danger-soft" onClick={() => setRows({ ...rows, [person.id]: null })} type="button">{t("Clear", "Kosongkan")}</button>
                      </div>
                    ) : (
                      <div className="mt-2 flex gap-2 text-xs">
                        <button className="secondary-btn px-3 py-1.5 text-xs" disabled={isSaving} onClick={() => clock(person, "clockIn")} type="button">{t("Clock in now", "Masuk sekarang")}</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {staff.length > 0 ? (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button className="primary-btn px-4 py-2.5 text-sm" disabled={isSaving || changed.length === 0} onClick={() => void persist(changed, rows, text("Attendance saved", "Absensi tersimpan"))} type="button">{t("Save day", "Simpan hari ini")}</button>
              <button className="secondary-btn px-4 py-2.5 text-sm" onClick={everyonePresent} type="button">{t("Everyone else present", "Sisanya hadir")}</button>
              {changed.length > 0 ? <><button className="rounded-lg px-3 py-2 text-xs font-semibold text-muted hover:bg-white/70" onClick={() => setRows(saved)} type="button">{t("Undo changes", "Batalkan perubahan")}</button><span className="text-xs font-semibold text-brand-strong">{t(`${changed.length} not saved yet`, `${changed.length} belum disimpan`)}</span></> : null}
            </div>
          ) : null}
        </section>

        {staff.length > 0 ? (
          <section className="surface p-5 sm:p-6">
            <h2 className="text-xl font-semibold">{t(`${monthTitle} so far`, `${monthTitle} sejauh ini`)}</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead><tr className="border-b border-ink/15 text-left text-[11px] font-bold uppercase tracking-[0.14em] text-subtle"><th className="py-2 pr-3" scope="col">{t("Staff", "Karyawan")}</th>{ATTENDANCE_STATUSES.map((value) => <th className="py-2 pr-3 text-right" key={value} scope="col">{tx(attendanceLabels[value])}</th>)}<th className="py-2 text-right" scope="col">{t("Overtime", "Lembur")}</th></tr></thead>
                <tbody>
                  {staff.map((person) => {
                    const row = recap(person);
                    return <tr className="border-b border-ink/10" key={person.id}><td className="py-2 pr-3 font-semibold">{person.name}</td>{row.counts.map((value, index) => <td className={`py-2 pr-3 text-right ${value === 0 ? "text-muted" : index === 5 ? "font-semibold text-brand-strong" : ""}`} key={index}>{value}</td>)}<td className="py-2 text-right">{row.overtime ? t(`${row.overtime} h`, `${row.overtime} jam`) : "—"}</td></tr>;
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">{t("Present and Late are days worked. Sick, Permission and Leave are days off that monthly staff are still paid for. Absent days can be taken off monthly pay.", "Hadir dan Terlambat dihitung hari kerja. Sakit, Izin, dan Cuti adalah hari libur yang tetap dibayar untuk karyawan bulanan. Hari Alpa bisa memotong gaji bulanan.")}</p>
          </section>
        ) : null}
      </div>
    </main>
  );
}
