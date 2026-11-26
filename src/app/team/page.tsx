"use client";

import { useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { getCurrentUserRole, getTeamMembers, removeTeamMember, setTeamMemberRole, type StoreRole, type TeamMember } from "@/lib/supabase/auth";

// Both language versions of each role, for messages kept in state.
const roleNames: Record<StoreRole, Text> = { owner: text("Owner", "Pemilik"), manager: text("Manager", "Manajer"), staff: text("Staff", "Staf") };

export default function TeamPage() {
  const { roleLabel, t, tx } = useLocale();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<StoreRole>("staff");
  const [status, setStatus] = useState<Text>(text("Loading team...", "Memuat tim..."));
  const [isOwner, setIsOwner] = useState(false);
  // Remove asks twice: the first click arms the row, the second removes.
  const [confirmingRemove, setConfirmingRemove] = useState<string | null>(null);

  async function loadTeam() {
    try {
      const currentRole = await getCurrentUserRole();
      setIsOwner(currentRole === "owner");
      if (currentRole !== "owner") {
        setStatus(text("Only owners can manage team roles.", "Hanya pemilik yang dapat mengelola peran tim."));
        return;
      }
      setMembers(await getTeamMembers());
      setStatus(text("Assign roles to your store members.", "Tetapkan peran untuk anggota toko Anda."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load the team.", "Gagal memuat tim."));
    }
  }

  useEffect(() => {
    const task = window.setTimeout(() => void loadTeam(), 0);
    return () => window.clearTimeout(task);
  }, []);

  async function saveRole() {
    try {
      await setTeamMemberRole(userId.trim(), role);
      setUserId("");
      await loadTeam();
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not save the role.", "Gagal menyimpan peran."));
    }
  }

  async function changeRole(memberId: string, next: StoreRole) {
    try {
      await setTeamMemberRole(memberId, next);
      await loadTeam();
      setStatus(text(`Role changed to ${roleNames[next].en}.`, `Peran diubah menjadi ${roleNames[next].id}.`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not change the role.", "Gagal mengubah peran."));
    }
  }

  async function removeMember(memberId: string) {
    setConfirmingRemove(null);
    try {
      await removeTeamMember(memberId);
      await loadTeam();
      setStatus(text("Member removed.", "Anggota dihapus."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not remove the member.", "Gagal menghapus anggota."));
    }
  }

  return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Team", "Tim")} subtitle={t("Roles and access for your store", "Peran dan akses toko Anda")} /><div className="mx-auto max-w-3xl space-y-6 p-6 sm:p-10"><p aria-live="polite" className="text-sm text-muted">{tx(status)}</p>{isOwner ? <><section className="surface p-6"><h2 className="text-xl font-semibold">{t("Assign a user", "Tambahkan pengguna")}</h2><p className="mt-2 text-sm text-muted">{t("Copy the user UUID from Supabase Authentication -> Users.", "Salin UUID pengguna dari Supabase Authentication -> Users.")}</p><div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px_auto]"><input className="field px-3 py-3 text-sm outline-none" aria-label={t("User UUID", "UUID pengguna")} placeholder={t("User UUID", "UUID pengguna")} value={userId} onChange={(event) => setUserId(event.target.value)} /><select aria-label={t("Role", "Peran")} className="field px-3 py-3 text-sm outline-none" value={role} onChange={(event) => setRole(event.target.value as StoreRole)}><option value="staff">{roleLabel("staff")}</option><option value="manager">{roleLabel("manager")}</option><option value="owner">{roleLabel("owner")}</option></select><button className="primary-btn" disabled={!userId.trim()} onClick={() => void saveRole()} type="button">{t("Save role", "Simpan peran")}</button></div></section><section className="surface p-6"><h2 className="text-xl font-semibold">{t("Current members", "Anggota saat ini")}</h2><div className="mt-4 divide-y divide-ink/10">{members.map((member) => <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm" key={member.userId}><span className="min-w-0 break-all font-mono text-xs">{member.userId}</span><div className="flex items-center gap-2"><select aria-label={t(`Role of ${member.userId}`, `Peran ${member.userId}`)} className="field px-2 py-1.5 text-sm outline-none" value={member.role} onChange={(event) => void changeRole(member.userId, event.target.value as StoreRole)}><option value="staff">{roleLabel("staff")}</option><option value="manager">{roleLabel("manager")}</option><option value="owner">{roleLabel("owner")}</option></select>{confirmingRemove === member.userId ? <><button className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition bg-brand-strong text-white hover:bg-ink" onClick={() => void removeMember(member.userId)} type="button">{t("Confirm", "Konfirmasi")}</button><button className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition text-muted hover:bg-white/70" onClick={() => setConfirmingRemove(null)} type="button">{t("Cancel", "Batal")}</button></> : <button aria-label={t(`Remove ${member.userId}`, `Hapus ${member.userId}`)} className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition text-brand-strong hover:bg-danger-soft" onClick={() => setConfirmingRemove(member.userId)} type="button">{t("Remove", "Hapus")}</button>}</div></div>)}</div></section></> : null}</div></main>;
}