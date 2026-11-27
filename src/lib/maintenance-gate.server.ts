// Dashboard Maintenance Gate & Worker Access Codes.
//
// Controls site-wide dashboard lockout stored in Firestore:
//   - admin/maintenance_gate          { enabled, message, updatedAt, updatedBy }
//   - worker_access_codes/{code}      { code, label, createdBy, createdAt, revoked, expiresAt, useCount, lastUsedAt, lastUsedEmail, lastUsedUid }
//
// When enabled, regular users are blocked from the dashboard UI and all
// dashboard APIs (503 reason: "maintenance_gate"). Admins (verified email in
// admin allowlist) and workers holding a valid, active, non-revoked
// `curaq_worker_gate` signed HttpOnly cookie bypass the gate.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getServiceAccount, getGoogleAccessToken } from "./firebase.server";
import { isAdminEmail } from "./admin.server";

export type MaintenanceGateSettings = {
  enabled: boolean;
  message: string;
  updatedAt: string;
  updatedBy: string;
};

export type WorkerCodeRecord = {
  code: string;
  label: string;
  createdBy: string;
  createdAt: string;
  revoked: boolean;
  revokedAt: string;
  revokedBy: string;
  expiresAt: number;
  useCount: number;
  lastUsedAt: string;
  lastUsedEmail: string;
  lastUsedUid: string;
};

export type GateCheckResult = {
  maintenance: boolean;
  allowed: boolean;
  role: "open" | "admin" | "worker" | "blocked";
  workerLabel?: string;
  settings: MaintenanceGateSettings;
};

export const WORKER_GATE_COOKIE = "curaq_worker_gate";
const DEFAULT_MESSAGE =
  "We are currently performing scheduled maintenance. Only authorized team members with an access code can enter right now.";

const GATE_TTL_MS = 15_000;
const CODE_TTL_MS = 15_000;
const WORKER_SESSION_MAX_AGE_SEC = 7 * 24 * 3600; // 7 days

let gateCache: { at: number; value: MaintenanceGateSettings } | null = null;
const codeCache = new Map<
  string,
  { at: number; value: WorkerCodeRecord | null }
>();

export function invalidateMaintenanceGateCache() {
  gateCache = null;
}

export function invalidateWorkerCodeCache(code?: string) {
  if (code) codeCache.delete(code.toUpperCase());
  else codeCache.clear();
}

type FSField = {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  timestampValue?: string;
  nullValue?: null;
};

async function fsGetDoc(
  path: string,
): Promise<{ name?: string; fields?: Record<string, FSField> } | null> {
  const sa = getServiceAccount();
  const token = await getGoogleAccessToken();
  const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/${path}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`fsGet ${path} ${r.status}`);
  return (await r.json()) as {
    name?: string;
    fields?: Record<string, FSField>;
  };
}

async function fsPatchDoc(path: string, fields: Record<string, FSField>) {
  const sa = getServiceAccount();
  const token = await getGoogleAccessToken();
  const mask = Object.keys(fields)
    .map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`)
    .join("&");
  const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/${path}?${mask}`;
  const r = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields }),
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`fsPatch ${path} ${r.status}: ${txt.slice(0, 180)}`);
  }
}

async function fsDeleteDoc(path: string) {
  const sa = getServiceAccount();
  const token = await getGoogleAccessToken();
  const url = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/${path}`;
  const r = await fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok && r.status !== 404)
    throw new Error(`fsDelete ${path} ${r.status}`);
}

export async function loadMaintenanceGateSettings(
  force = false,
): Promise<MaintenanceGateSettings> {
  if (!force && gateCache && Date.now() - gateCache.at < GATE_TTL_MS) {
    return gateCache.value;
  }
  const value: MaintenanceGateSettings = {
    enabled: false,
    message: DEFAULT_MESSAGE,
    updatedAt: "",
    updatedBy: "",
  };
  try {
    const doc = await fsGetDoc("admin/maintenance_gate");
    const f = doc?.fields || {};
    if (typeof f.enabled?.booleanValue === "boolean") {
      value.enabled = f.enabled.booleanValue;
    }
    if (
      typeof f.message?.stringValue === "string" &&
      f.message.stringValue.trim()
    ) {
      value.message = f.message.stringValue.trim().slice(0, 400);
    }
    value.updatedAt = String(
      f.updatedAt?.timestampValue || f.updatedAt?.stringValue || "",
    );
    value.updatedBy = String(f.updatedBy?.stringValue || "");
    gateCache = { at: Date.now(), value };
  } catch {
    // Keep defaults without poisoning cache if Firestore is temporarily unreachable
  }
  return value;
}

export async function saveMaintenanceGateSettings(
  patch: { enabled?: boolean; message?: string },
  actorEmail: string,
): Promise<MaintenanceGateSettings> {
  const cur = await loadMaintenanceGateSettings(true);
  const next: MaintenanceGateSettings = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : cur.enabled,
    message:
      typeof patch.message === "string"
        ? patch.message.trim().slice(0, 400) || DEFAULT_MESSAGE
        : cur.message,
    updatedAt: new Date().toISOString(),
    updatedBy: actorEmail.slice(0, 160),
  };
  await fsPatchDoc("admin/maintenance_gate", {
    enabled: { booleanValue: next.enabled },
    message: { stringValue: next.message },
    updatedAt: { timestampValue: next.updatedAt },
    updatedBy: { stringValue: next.updatedBy },
  });
  invalidateMaintenanceGateCache();
  gateCache = { at: Date.now(), value: next };
  return next;
}

export function normalizeWorkerCode(raw: unknown): string {
  const cleaned = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "");
  // Accept WKXXXXXXXX without dashes and normalize to WK-XXXX-XXXX
  if (/^WK[A-Z0-9]{8}$/.test(cleaned)) {
    return `WK-${cleaned.slice(2, 6)}-${cleaned.slice(6, 10)}`;
  }
  return cleaned;
}

function docToWorkerCode(doc: {
  name?: string;
  fields?: Record<string, FSField>;
}): WorkerCodeRecord {
  const f = doc.fields || {};
  const id = doc.name ? doc.name.split("/").pop() || "" : "";
  return {
    code: String(f.code?.stringValue || id),
    label: String(f.label?.stringValue || ""),
    createdBy: String(f.createdBy?.stringValue || ""),
    createdAt: String(
      f.createdAt?.timestampValue || f.createdAt?.stringValue || "",
    ),
    revoked: f.revoked?.booleanValue === true,
    revokedAt: String(
      f.revokedAt?.timestampValue || f.revokedAt?.stringValue || "",
    ),
    revokedBy: String(f.revokedBy?.stringValue || ""),
    expiresAt: Number(f.expiresAt?.integerValue || 0),
    useCount: Number(f.useCount?.integerValue || 0),
    lastUsedAt: String(
      f.lastUsedAt?.timestampValue || f.lastUsedAt?.stringValue || "",
    ),
    lastUsedEmail: String(f.lastUsedEmail?.stringValue || ""),
    lastUsedUid: String(f.lastUsedUid?.stringValue || ""),
  };
}

async function getWorkerCodeRecord(
  code: string,
  force = false,
): Promise<WorkerCodeRecord | null> {
  const norm = normalizeWorkerCode(code);
  if (!norm || norm.length < 4 || norm.length > 40) return null;
  const cached = codeCache.get(norm);
  if (!force && cached && Date.now() - cached.at < CODE_TTL_MS) {
    return cached.value;
  }
  try {
    const doc = await fsGetDoc(`worker_access_codes/${norm}`);
    const rec = doc ? docToWorkerCode(doc) : null;
    codeCache.set(norm, { at: Date.now(), value: rec });
    return rec;
  } catch {
    return null;
  }
}

export async function createWorkerCode(opts: {
  label?: string;
  expiresDays?: number;
  createdBy: string;
}): Promise<WorkerCodeRecord> {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let body = "";
  for (let i = 0; i < 8; i++) body += alphabet[bytes[i] % alphabet.length];
  const code = `WK-${body.slice(0, 4)}-${body.slice(4, 8)}`;

  const label = String(opts.label || "")
    .trim()
    .slice(0, 100);
  const days = Number(opts.expiresDays || 0);
  const expiresAt =
    Number.isFinite(days) && days > 0
      ? Date.now() + Math.min(3650, Math.floor(days)) * 86_400_000
      : 0;
  const createdAt = new Date().toISOString();

  await fsPatchDoc(`worker_access_codes/${code}`, {
    code: { stringValue: code },
    label: { stringValue: label },
    createdBy: { stringValue: opts.createdBy.slice(0, 160) },
    createdAt: { timestampValue: createdAt },
    revoked: { booleanValue: false },
    revokedAt: { nullValue: null },
    revokedBy: { nullValue: null },
    expiresAt: { integerValue: String(expiresAt) },
    useCount: { integerValue: "0" },
    lastUsedAt: { nullValue: null },
    lastUsedEmail: { nullValue: null },
    lastUsedUid: { nullValue: null },
  });

  const rec: WorkerCodeRecord = {
    code,
    label,
    createdBy: opts.createdBy,
    createdAt,
    revoked: false,
    revokedAt: "",
    revokedBy: "",
    expiresAt,
    useCount: 0,
    lastUsedAt: "",
    lastUsedEmail: "",
    lastUsedUid: "",
  };
  codeCache.set(code, { at: Date.now(), value: rec });
  return rec;
}

export async function listWorkerCodes(): Promise<WorkerCodeRecord[]> {
  const sa = getServiceAccount();
  const token = await getGoogleAccessToken();
  const docs: Array<{ name?: string; fields?: Record<string, FSField> }> = [];
  let pageToken = "";
  while (true) {
    const params = new URLSearchParams({ pageSize: "300" });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(
      `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/worker_access_codes?${params}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (res.status === 404) break;
    if (!res.ok) throw new Error(`Failed to list worker codes: ${res.status}`);
    const data = (await res.json()) as {
      documents?: Array<{ name?: string; fields?: Record<string, FSField> }>;
      nextPageToken?: string;
    };
    for (const doc of data.documents || []) docs.push(doc);
    pageToken = data.nextPageToken || "";
    if (!pageToken) break;
  }
  return docs
    .map(docToWorkerCode)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 200);
}

export async function revokeWorkerCode(
  codeRaw: string,
  actorEmail: string,
): Promise<boolean> {
  const code = normalizeWorkerCode(codeRaw);
  if (!code) return false;
  const existing = await getWorkerCodeRecord(code, true);
  if (!existing) return false;
  await fsPatchDoc(`worker_access_codes/${code}`, {
    revoked: { booleanValue: true },
    revokedAt: { timestampValue: new Date().toISOString() },
    revokedBy: { stringValue: actorEmail.slice(0, 160) },
  });
  invalidateWorkerCodeCache(code);
  return true;
}

export async function deleteWorkerCode(codeRaw: string): Promise<boolean> {
  const code = normalizeWorkerCode(codeRaw);
  if (!code) return false;
  await fsDeleteDoc(`worker_access_codes/${code}`);
  invalidateWorkerCodeCache(code);
  return true;
}

// ---------- Signed worker session cookie ----------

function getGateSecret(): string {
  const explicit = process.env.WORKER_GATE_SECRET || process.env.DRM_MASTER;
  if (explicit && explicit.length >= 16) return explicit;
  try {
    const sa = getServiceAccount();
    return createHash("sha256")
      .update(`${sa.private_key}:curaq-worker-gate-v1`)
      .digest("hex");
  } catch {
    return "dev-fallback-worker-gate-secret";
  }
}

function b64urlEncode(buf: Uint8Array | string): string {
  const raw =
    typeof buf === "string" ? Buffer.from(buf, "utf8") : Buffer.from(buf);
  return raw
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64urlDecode(s: string): string {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b64, "base64").toString("utf8");
}

function signWorkerToken(code: string, expMs: number): string {
  const payload = b64urlEncode(
    JSON.stringify({ c: code, iat: Date.now(), exp: expMs }),
  );
  const sig = b64urlEncode(
    createHmac("sha256", getGateSecret()).update(payload).digest(),
  );
  return `${payload}.${sig}`;
}

function verifyWorkerTokenSignature(
  token: string,
): { code: string; exp: number } | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return null;
  const expected = b64urlEncode(
    createHmac("sha256", getGateSecret()).update(payload).digest(),
  );
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(b64urlDecode(payload)) as {
      c?: unknown;
      exp?: unknown;
    };
    const code = normalizeWorkerCode(parsed.c);
    const exp = Number(parsed.exp || 0);
    if (!code || !Number.isFinite(exp) || exp <= Date.now()) return null;
    return { code, exp };
  } catch {
    return null;
  }
}

function getCookieValue(request: Request, name: string): string {
  const header = request.headers.get("cookie") || "";
  if (!header) return "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return "";
      }
    }
  }
  return "";
}

export function buildWorkerCookieHeader(
  token: string,
  maxAgeSec: number,
  request: Request,
): string {
  const isHttps =
    request.url.startsWith("https://") ||
    request.headers.get("x-forwarded-proto") === "https";
  return `${WORKER_GATE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}${isHttps ? "; Secure" : ""}`;
}

export async function verifyWorkerSession(
  request: Request,
): Promise<{ valid: boolean; record?: WorkerCodeRecord }> {
  const rawToken =
    getCookieValue(request, WORKER_GATE_COOKIE) ||
    request.headers.get("x-worker-gate") ||
    "";
  if (!rawToken) return { valid: false };
  const parsed = verifyWorkerTokenSignature(rawToken);
  if (!parsed) return { valid: false };
  const rec = await getWorkerCodeRecord(parsed.code);
  if (!rec || rec.revoked) return { valid: false };
  if (rec.expiresAt > 0 && rec.expiresAt <= Date.now()) return { valid: false };
  return { valid: true, record: rec };
}

export async function redeemWorkerCode(
  codeRaw: string,
  request: Request,
  user?: { sub?: string; email?: string } | null,
): Promise<
  | { ok: true; cookieHeader: string; record: WorkerCodeRecord }
  | { ok: false; error: string }
> {
  const code = normalizeWorkerCode(codeRaw);
  if (!code || code.length < 4 || code.length > 40) {
    return { ok: false, error: "Please enter a valid worker access code." };
  }
  const rec = await getWorkerCodeRecord(code, true);
  if (!rec) return { ok: false, error: "Invalid worker access code." };
  if (rec.revoked)
    return { ok: false, error: "This worker access code has been revoked." };
  if (rec.expiresAt > 0 && rec.expiresAt <= Date.now()) {
    return { ok: false, error: "This worker access code has expired." };
  }

  const nowIso = new Date().toISOString();
  const nextUseCount = (rec.useCount || 0) + 1;
  const patch: Record<string, FSField> = {
    useCount: { integerValue: String(nextUseCount) },
    lastUsedAt: { timestampValue: nowIso },
  };
  if (user?.email)
    patch.lastUsedEmail = { stringValue: String(user.email).slice(0, 160) };
  if (user?.sub)
    patch.lastUsedUid = { stringValue: String(user.sub).slice(0, 128) };
  try {
    await fsPatchDoc(`worker_access_codes/${rec.code}`, patch);
  } catch {
    /* non-fatal usage audit failure */
  }
  rec.useCount = nextUseCount;
  rec.lastUsedAt = nowIso;
  if (user?.email) rec.lastUsedEmail = user.email;
  if (user?.sub) rec.lastUsedUid = user.sub;
  codeCache.set(rec.code, { at: Date.now(), value: rec });

  const sessionMs =
    rec.expiresAt > 0
      ? Math.min(WORKER_SESSION_MAX_AGE_SEC * 1000, rec.expiresAt - Date.now())
      : WORKER_SESSION_MAX_AGE_SEC * 1000;
  const maxAgeSec = Math.max(60, Math.floor(sessionMs / 1000));
  const token = signWorkerToken(rec.code, Date.now() + maxAgeSec * 1000);
  return {
    ok: true,
    cookieHeader: buildWorkerCookieHeader(token, maxAgeSec, request),
    record: rec,
  };
}

export async function checkGateAccess(
  request: Request,
  user?: { email?: string; email_verified?: boolean } | null,
): Promise<GateCheckResult> {
  const settings = await loadMaintenanceGateSettings();
  if (!settings.enabled) {
    return { maintenance: false, allowed: true, role: "open", settings };
  }
  if (
    user &&
    user.email_verified !== false &&
    (await isAdminEmail(user.email))
  ) {
    return { maintenance: true, allowed: true, role: "admin", settings };
  }
  const worker = await verifyWorkerSession(request);
  if (worker.valid && worker.record) {
    return {
      maintenance: true,
      allowed: true,
      role: "worker",
      workerLabel: worker.record.label || worker.record.code,
      settings,
    };
  }
  return { maintenance: true, allowed: false, role: "blocked", settings };
}

export async function enforceMaintenanceGate(
  request: Request,
  user: { email?: string; email_verified?: boolean } | null,
  cors: Record<string, string>,
): Promise<Response | null> {
  const check = await checkGateAccess(request, user);
  if (check.allowed) return null;
  return new Response(
    JSON.stringify({
      error: check.settings.message || DEFAULT_MESSAGE,
      reason: "maintenance_gate",
      maintenance: true,
    }),
    {
      status: 503,
      headers: { "content-type": "application/json", ...cors },
    },
  );
}
