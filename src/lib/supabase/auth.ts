import { createClient } from "@/lib/supabase/client";
import { DEMO_ROLE, demoGetTeamMembers, demoRemoveTeamMember, demoSetTeamMemberRole } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";

export type StoreRole = "owner" | "manager" | "staff";

export type TeamMember = {
  userId: string;
  role: StoreRole;
};

/** How long a looked-up role is reused, so moving between pages does not ask the database each time. */
const ROLE_CACHE_MS = 60_000;
let cachedRole: { key: string; at: number; role: Promise<StoreRole | null> } | null = null;

/** Forgets the remembered role, so the next page asks the database again (after changing team roles). */
export function forgetCurrentRole() {
  cachedRole = null;
}

/**
 * The signed-in person's role in this store, for showing or hiding parts of a page. It uses the
 * session kept in this browser rather than asking the Auth server again (getUser): the proxy
 * checks the login on every page load and the database checks it on every request, so a
 * tampered session still gets no data.
 */
export async function getCurrentUserRole(): Promise<StoreRole | null> {
  if (isAuthDisabled()) return DEMO_ROLE;
  const supabase = createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const user = session?.user;
  if (!user) return null;

  const storeId = getStoreId();
  if (!storeId) return null;

  const key = `${user.id}:${storeId}`;
  if (cachedRole && cachedRole.key === key && Date.now() - cachedRole.at < ROLE_CACHE_MS) return cachedRole.role;
  const role = lookUpRole(supabase, storeId, user.id);
  cachedRole = { key, at: Date.now(), role };
  // No role found, or the lookup failed: ask again next time rather than remember it.
  const forgetIfEmpty = (value: StoreRole | null) => {
    if (value === null && cachedRole?.role === role) cachedRole = null;
  };
  role.then(forgetIfEmpty, () => forgetIfEmpty(null));
  return role;
}

async function lookUpRole(supabase: ReturnType<typeof createClient>, storeId: string, userId: string): Promise<StoreRole | null> {
  const { data: roleFromDatabase, error: roleError } = await supabase.rpc("store_member_role", {
    target_store_id: storeId,
  });
  if (!roleError && isStoreRole(roleFromDatabase)) return roleFromDatabase;

  const { data: store, error: storeError } = await supabase.from("stores").select("organization_id").eq("id", storeId).maybeSingle();
  if (storeError || !store) return null;

  const { data: membership, error: membershipError } = await supabase
    .from("organization_members")
    .select("role")
    .eq("organization_id", store.organization_id)
    .eq("user_id", userId)
    .maybeSingle();

  if (membershipError || !membership) return null;
  return isStoreRole(membership.role) ? membership.role : null;
}

function isStoreRole(value: unknown): value is StoreRole {
  return value === "owner" || value === "manager" || value === "staff";
}

export async function getTeamMembers(): Promise<TeamMember[]> {
  if (isAuthDisabled()) return demoGetTeamMembers();
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const storeId = getStoreId();
  if (!user || !storeId) return [];

  const { data: store } = await supabase.from("stores").select("organization_id").eq("id", storeId).maybeSingle();
  if (!store) return [];

  const { data: members, error } = await supabase.from("organization_members").select("user_id, role").eq("organization_id", store.organization_id).order("created_at");
  if (error) throw error;
  return (members ?? []).filter((member) => isStoreRole(member.role)).map((member) => ({ userId: member.user_id, role: member.role }));
}

export async function setTeamMemberRole(userId: string, role: StoreRole) {
  if (isAuthDisabled()) return demoSetTeamMemberRole(userId, role);
  const supabase = createClient();
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a store before managing team roles.");

  const { data: store, error: storeError } = await supabase.from("stores").select("organization_id").eq("id", storeId).single();
  if (storeError) throw storeError;

  const { error } = await supabase.from("organization_members").upsert({ organization_id: store.organization_id, user_id: userId, role }, { onConflict: "organization_id,user_id" });
  forgetCurrentRole();
  if (error) throw error;
}

/** Removes a user from the store's organization. You cannot remove yourself, so you can never lock yourself out. */
export async function removeTeamMember(userId: string) {
  if (isAuthDisabled()) return demoRemoveTeamMember(userId);
  const supabase = createClient();
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a store before managing team roles.");

  const { data: { user } } = await supabase.auth.getUser();
  if (user?.id === userId) throw new Error("You cannot remove yourself from the team.");

  const { data: store, error: storeError } = await supabase.from("stores").select("organization_id").eq("id", storeId).single();
  if (storeError) throw storeError;

  const { error } = await supabase.from("organization_members").delete().eq("organization_id", store.organization_id).eq("user_id", userId);
  forgetCurrentRole();
  if (error) throw error;
}
