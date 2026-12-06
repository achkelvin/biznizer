// Connection keys that let an AI assistant read the shop through /api/mcp
// (src/app/api/mcp/route.ts, supabase/migrations/20261205000500_mcp_access.sql). Owners only.
//
// The key is made here, in the browser, and shown to the owner once. Only its SHA-256 hash and
// its last 4 characters are saved, so nobody (the database included) can show it again.

import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type McpKey = {
  id: string;
  name: string;
  /** The last 4 characters, to tell keys apart. */
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export const MAX_ACTIVE_KEYS = 10;
export const KEY_NAME_MAX = 60;

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

/** "bzk_" and 32 random bytes in base64url: 256 bits, far too many to guess. */
function newSecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `bzk_${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

async function sha256Hex(value: string) {
  if (!crypto.subtle) throw new Error("Open Biznizer over https (or on this computer at localhost) to make a key.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function cleanName(name: string) {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Give the key a name, such as the computer or app it is for.");
  if (trimmed.length > KEY_NAME_MAX) throw new Error(`Keep the name to ${KEY_NAME_MAX} characters.`);
  return trimmed;
}

// ---------- Demo mode ----------
// No database, so the list of keys is kept in this browser. The keys themselves are not kept,
// and the demo endpoint answers any key with sample data, so nothing here is secret.

const DEMO_STORAGE = "biznizer-demo-mcp-keys";

function demoKeys(): McpKey[] {
  try {
    const stored = JSON.parse(window.localStorage.getItem(DEMO_STORAGE) ?? "[]");
    return Array.isArray(stored) ? (stored as McpKey[]) : [];
  } catch {
    return [];
  }
}

function saveDemoKeys(keys: McpKey[]) {
  window.localStorage.setItem(DEMO_STORAGE, JSON.stringify(keys));
}

// ---------- The repository ----------

type KeyRow = { id: string; name: string; key_hint: string; created_at: string; last_used_at: string | null; revoked_at: string | null };

export async function getMcpKeys(): Promise<McpKey[]> {
  if (isAuthDisabled()) return demoKeys();
  const storeId = getStoreId();
  if (!storeId) return [];
  // Listed column by column: the hash is not readable by anyone signed in.
  const { data, error } = await createClient().from("mcp_keys").select("id, name, key_hint, created_at, last_used_at, revoked_at").eq("store_id", storeId).order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data as KeyRow[]).map((row) => ({ id: row.id, name: row.name, hint: row.key_hint, createdAt: row.created_at, lastUsedAt: row.last_used_at, revokedAt: row.revoked_at }));
}

/** Makes a key and returns it with its secret, which is shown once and never stored. */
export async function createMcpKey(name: string): Promise<{ key: McpKey; secret: string }> {
  const keyName = cleanName(name);
  const secret = newSecret();
  const hint = secret.slice(-4);

  if (isAuthDisabled()) {
    const keys = demoKeys();
    if (keys.filter((key) => !key.revokedAt).length >= MAX_ACTIVE_KEYS) throw new Error("A shop can have 10 connection keys at most. Revoke one you no longer use first");
    const key: McpKey = { id: crypto.randomUUID(), name: keyName, hint, createdAt: new Date().toISOString(), lastUsedAt: null, revokedAt: null };
    saveDemoKeys([key, ...keys]);
    return { key, secret };
  }

  const keyHash = await sha256Hex(secret);
  const { data, error } = await createClient().rpc("create_mcp_key", { target_store_id: requireStore("making a connection key"), target_name: keyName, target_key_hash: keyHash, target_key_hint: hint });
  if (error) throw new Error(error.message);
  return { key: { id: String(data), name: keyName, hint, createdAt: new Date().toISOString(), lastUsedAt: null, revokedAt: null }, secret };
}

export async function revokeMcpKey(keyId: string) {
  if (isAuthDisabled()) {
    saveDemoKeys(demoKeys().map((key) => (key.id === keyId && !key.revokedAt ? { ...key, revokedAt: new Date().toISOString() } : key)));
    return;
  }
  const { error } = await createClient().rpc("revoke_mcp_key", { target_store_id: requireStore("revoking a connection key"), target_key_id: keyId });
  if (error) throw new Error(error.message);
}
