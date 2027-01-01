// Local-first IndexedDB storage for The Neuron (schema v2).
// Atomic idempotent migration from Phase 1 (v1), field-preserving writes, PDF hash dedupe + quota checks,
// Trash + purge tombstones, and conflict-safe merge. Zero external network calls. No personal names.

import { buildStarterTopics, buildStarterSourceInventory, buildSampleDataset } from "./sample-data.js?v=2";
import { buildDemoDataset } from "./demo-data.js?v=2";

export const DEMO_DATASET_VERSION = 2;
import { isRestrictedSource, defaultAccessStatusForUrl, normalizeVideoBaseUrl } from "./restricted.js";

export const DB_NAME = "the-neuron-v1";
export const DEMO_DB_NAME = "the-neuron-demo";
export const DB_VERSION = 2;
const DEMO_PREF_KEY = "the-neuron-demo-mode";
let activeDbMode = "real";
let openDbInstance = null;

export function isDemoMode() {
  return activeDbMode === "demo";
}

export function getActiveDbName() {
  return activeDbMode === "demo" ? DEMO_DB_NAME : DB_NAME;
}

export function setDemoMode(enabled, { persist = true } = {}) {
  const next = enabled ? "demo" : "real";
  if (persist && typeof localStorage !== "undefined") {
    try { localStorage.setItem(DEMO_PREF_KEY, enabled ? "on" : "off"); } catch {}
  }
  if (activeDbMode === next) return;
  if (openDbInstance) {
    try { openDbInstance.close(); } catch {}
    openDbInstance = null;
  }
  activeDbMode = next;
  dbPromise = null;
  readyPromise = null;
}

export async function shouldStartInDemoMode() {
  let pref = null;
  if (typeof localStorage !== "undefined") {
    try { pref = localStorage.getItem(DEMO_PREF_KEY); } catch {}
  }
  if (pref === "off") return false;
  if (pref === "on") return true;
  // Brand-new install: initialize real DB (migrating Phase 1 if present) and check if empty
  setDemoMode(false, { persist: false });
  const real = await getAllData({ includeAttachmentBlobs: false });
  const hasRealContent = real.sources.some((s) => !s.deletedAt) || real.notes.some((n) => !n.deletedAt);
  return !hasRealContent;
}
export const BACKUP_SCHEMA = "the-neuron-backup";
// Known exception (plan section 34.1): one-time Phase 1 migration constant only.
export const LEGACY_PHASE1_DB_NAME = "hari-gp-second-brain-v1";
export const BACKUP_VERSION = 2;

export const PDF_MAX_BYTES = 100 * 1024 * 1024;          // 100 MB per file (A)
export const PDF_TOTAL_WARN_BYTES = 1024 * 1024 * 1024;  // 1 GB total warning (A)
export const FULL_BACKUP_WARN_BYTES = 100 * 1024 * 1024; // 100 MB backup warning (A)
export const QUOTA_SAFETY_MARGIN_BYTES = 5 * 1024 * 1024;

export const ALL_STORES = [
  "topics", "sources", "notes", "attachments", "glossary",
  "relations", "reviewItems", "reviewLog", "questions", "flashcards",
  "attempts", "sessions", "sourceInventory", "meta"
];

const EMPTY_URL_ALLOWED_TYPES = new Set(["book", "pdf", "note"]);
const VALID_SOURCE_TYPES = new Set(["link", "article", "pdf", "book", "image", "video", "note"]);

let dbPromise = null;
let readyPromise = null;
let migrationError = null;
const versionChangeListeners = new Set();
const blockedListeners = new Set();

export function onDatabaseVersionChange(fn) {
  versionChangeListeners.add(fn);
  return () => versionChangeListeners.delete(fn);
}

export function onDatabaseBlocked(fn) {
  blockedListeners.add(fn);
  return () => blockedListeners.delete(fn);
}

export function getMigrationError() {
  return migrationError;
}

export function resetDbConnection() {
  dbPromise = null;
  readyPromise = null;
  migrationError = null;
}

export function generateId(prefix = "id") {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return prefix + "-" + crypto.randomUUID().slice(0, 12);
  }
  return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

export function normalizeUrl(raw) {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    u.hostname = u.hostname.toLowerCase();
    let out = u.toString();
    if (out.endsWith("/") && u.pathname === "/" && !u.search && !u.hash) out = out.slice(0, -1);
    return out;
  } catch {
    return "";
  }
}

export function isValidHttpUrl(raw) {
  return Boolean(normalizeUrl(raw));
}

export function validateUrlForType(type, rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    if (EMPTY_URL_ALLOWED_TYPES.has(type)) return { ok: true, normalized: "" };
    return { ok: false, error: "Please enter a valid http:// or https:// URL." };
  }
  const norm = normalizeUrl(trimmed);
  if (!norm) {
    return { ok: false, error: "Only http:// and https:// URLs are allowed." };
  }
  return { ok: true, normalized: norm };
}

export function extractPublisher(rawUrl) {
  try {
    return new URL(String(rawUrl || "").trim()).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

export function deriveTitleFromUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    const host = u.hostname.replace(/^www\./i, "");
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length > 0) {
      const last = decodeURIComponent(parts[parts.length - 1])
        .replace(/[-_]+/g, " ")
        .replace(/\.(html?|php|aspx?)$/i, "")
        .trim();
      if (last.length >= 3) return last.charAt(0).toUpperCase() + last.slice(1) + " — " + host;
    }
    return host;
  } catch {
    return "Saved item";
  }
}

function txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}

function createStores(db) {
  if (!db.objectStoreNames.contains("topics")) {
    const s = db.createObjectStore("topics", { keyPath: "id" });
    s.createIndex("parentId", "parentId", { unique: false });
  }
  if (!db.objectStoreNames.contains("sources")) {
    const s = db.createObjectStore("sources", { keyPath: "id" });
    s.createIndex("normalizedUrl", "normalizedUrl", { unique: false });
    s.createIndex("status", "status", { unique: false });
  }
  if (!db.objectStoreNames.contains("notes")) {
    const s = db.createObjectStore("notes", { keyPath: "id" });
    s.createIndex("sourceId", "sourceId", { unique: false });
    s.createIndex("topicId", "topicId", { unique: false });
  }
  if (!db.objectStoreNames.contains("attachments")) {
    const s = db.createObjectStore("attachments", { keyPath: "id" });
    s.createIndex("sha256", "sha256", { unique: false });
  }
  if (!db.objectStoreNames.contains("glossary")) {
    db.createObjectStore("glossary", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("relations")) {
    db.createObjectStore("relations", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("reviewItems")) {
    const s = db.createObjectStore("reviewItems", { keyPath: "id" });
    s.createIndex("status", "status", { unique: false });
  }
  if (!db.objectStoreNames.contains("reviewLog")) {
    db.createObjectStore("reviewLog", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("questions")) {
    db.createObjectStore("questions", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("flashcards")) {
    db.createObjectStore("flashcards", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("attempts")) {
    db.createObjectStore("attempts", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("sessions")) {
    db.createObjectStore("sessions", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("sourceInventory")) {
    db.createObjectStore("sourceInventory", { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("meta")) {
    db.createObjectStore("meta", { keyPath: "key" });
  }
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(getActiveDbName(), DB_VERSION);
    req.onupgradeneeded = () => {
      createStores(req.result);
    };
    req.onblocked = () => {
      for (const fn of blockedListeners) {
        try { fn(); } catch {}
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      openDbInstance = db;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
        readyPromise = null;
        for (const fn of versionChangeListeners) {
          try { fn(); } catch {}
        }
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error("Could not open local database."));
    };
  });
  return dbPromise;
}

// Normalize a Phase 1 or partial record to v2 without changing updatedAt or stripping unknown fields.
export function migrateTopicRecord(t) {
  return {
    ...t,
    parentId: t.parentId ?? null,
    order: typeof t.order === "number" ? t.order : 99,
    description: typeof t.description === "string" ? t.description : "",
    archived: Boolean(t.archived),
    deletedAt: t.deletedAt ?? null,
    createdAt: t.createdAt || new Date().toISOString(),
    updatedAt: t.updatedAt || t.createdAt || new Date().toISOString()
  };
}

export function migrateSourceRecord(s, { isSampleFallback = false } = {}) {
  const isSample = s.origin === "sample" || String(s.id || "").startsWith("sample-");
  const type = VALID_SOURCE_TYPES.has(s.type) ? s.type : "link";
  const topicIds = Array.isArray(s.topicIds) ? Array.from(new Set(s.topicIds.filter(Boolean))) : [];
  const base = {
    ...s,
    type,
    title: typeof s.title === "string" && s.title.trim() ? s.title : (s.url ? deriveTitleFromUrl(s.url) : "Untitled source"),
    url: typeof s.url === "string" ? s.url : "",
    normalizedUrl: s.url ? normalizeUrl(s.url) : "",
    publisher: typeof s.publisher === "string" ? s.publisher : (s.url ? extractPublisher(s.url) : ""),
    authors: typeof s.authors === "string" ? s.authors : "",
    jurisdiction: typeof s.jurisdiction === "string" && s.jurisdiction ? s.jurisdiction : "unknown",
    publicationDate: typeof s.publicationDate === "string" && s.publicationDate ? s.publicationDate : "unknown",
    updatedDate: typeof s.updatedDate === "string" && s.updatedDate ? s.updatedDate : "unknown",
    retrievedAt: s.retrievedAt || s.createdAt || new Date().toISOString(),
    lastCheckedAt: s.lastCheckedAt ?? null,
    versionLabel: typeof s.versionLabel === "string" ? s.versionLabel : "",
    accessStatus: ["public", "login_required", "subscription", "unknown"].includes(s.accessStatus)
      ? s.accessStatus
      : defaultAccessStatusForUrl(s.url, s.publisher),
    licenceNote: typeof s.licenceNote === "string" ? s.licenceNote : "",
    topicIds,
    removedTopicIds: (s.removedTopicIds && typeof s.removedTopicIds === "object") ? s.removedTopicIds : {},
    tags: Array.isArray(s.tags) ? Array.from(new Set(s.tags.map((x) => String(x).trim()).filter(Boolean))) : [],
    suggestedTags: Array.isArray(s.suggestedTags) ? s.suggestedTags : [],
    suggestedTopicIds: Array.isArray(s.suggestedTopicIds) ? s.suggestedTopicIds : [],
    status: topicIds.length > 0 ? "filed" : "inbox",
    approvalState: ["approved", "pending", "rejected", "archived"].includes(s.approvalState) ? s.approvalState : "approved",
    staleState: ["none", "possibly_changed", "changed", "superseded", "inaccessible"].includes(s.staleState) ? s.staleState : "none",
    readingState: ["unread", "saved", "reviewed"].includes(s.readingState) ? s.readingState : "unread",
    locators: Array.isArray(s.locators) ? s.locators : [],
    attachmentId: s.attachmentId ?? null,
    fileHash: s.fileHash ?? null,
    book: s.book ?? null,
    image: s.image ?? null,
    video: s.video ?? null,
    excerpt: s.excerpt ?? null,
    origin: s.origin || (isSample ? "sample" : "user"),
    deletedAt: s.deletedAt ?? null,
    createdAt: s.createdAt || new Date().toISOString(),
    updatedAt: s.updatedAt || s.createdAt || new Date().toISOString(),
    lastOpenedAt: s.lastOpenedAt ?? null
  };
  if (isRestrictedSource(base)) {
    if (base.accessStatus === "public" || base.accessStatus === "unknown") base.accessStatus = "login_required";
    base.excerpt = null;
    base.attachmentId = null;
    base.fileHash = null;
  }
  return base;
}

export function migrateNoteRecord(n) {
  return {
    ...n,
    sourceId: n.sourceId ?? null,
    topicId: n.topicId ?? null,
    locatorId: n.locatorId ?? null,
    kind: n.kind === "pearl" ? "pearl" : "note",
    text: typeof n.text === "string" ? n.text : "",
    deletedAt: n.deletedAt ?? null,
    createdAt: n.createdAt || new Date().toISOString(),
    updatedAt: n.updatedAt || n.createdAt || new Date().toISOString()
  };
}

async function readLegacyPhase1Database() {
  try {
    if (typeof indexedDB.databases === "function") {
      const list = await indexedDB.databases();
      if (!list.some((d) => d.name === LEGACY_PHASE1_DB_NAME)) return null;
    } else {
      return null;
    }
    const legacyDb = await new Promise((resolve, reject) => {
      const req = indexedDB.open(LEGACY_PHASE1_DB_NAME);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const names = Array.from(legacyDb.objectStoreNames);
    if (!names.includes("topics") || !names.includes("sources") || !names.includes("notes")) {
      legacyDb.close();
      return null;
    }
    const readStores = ["topics", "sources", "notes"].concat(names.includes("meta") ? ["meta"] : []);
    const ltx = legacyDb.transaction(readStores, "readonly");
    const [topics, sources, notes, metaRows] = await Promise.all([
      reqPromise(ltx.objectStore("topics").getAll()),
      reqPromise(ltx.objectStore("sources").getAll()),
      reqPromise(ltx.objectStore("notes").getAll()),
      names.includes("meta") ? reqPromise(ltx.objectStore("meta").getAll()) : Promise.resolve([])
    ]);
    legacyDb.close();
    if (topics.length === 0 && sources.length === 0 && notes.length === 0) return null;
    return { topics, sources, notes, metaRows };
  } catch {
    return null;
  }
}

// Atomic, idempotent migration gate. All normal reads/writes await ensureReady().
export function ensureReady() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    let tx = null;
    try {
      migrationError = null;
      const db = await openDB();

      // Check whether legacy Phase 1 DB needs one-time migration before opening write tx
      const checkTx = db.transaction(["topics", "sources", "meta"], "readonly");
      const [cTopics, cSources, cMetaRows] = await Promise.all([
        reqPromise(checkTx.objectStore("topics").getAll()),
        reqPromise(checkTx.objectStore("sources").getAll()),
        reqPromise(checkTx.objectStore("meta").getAll())
      ]);
      const cMeta = {};
      for (const r of cMetaRows) cMeta[r.key] = r.value;
      if (activeDbMode === "demo") {
        // Stage 7b: demo databases seeded by the Stage 7 build (dataset v1) are re-seeded once with the
        // corrected demo dataset. Only the separate demo database is touched; the real library is never opened here.
        const staleDemoSeed = Boolean(cMeta.initialized) && cMeta.isDemoDb === true && cMeta.demoDatasetVersion !== DEMO_DATASET_VERSION;
        if ((!cMeta.initialized && cSources.length === 0) || staleDemoSeed) {
          const demo = buildDemoDataset();
          tx = db.transaction(ALL_STORES, "readwrite");
          if (staleDemoSeed) { for (const name of ALL_STORES) tx.objectStore(name).clear(); }
          const now = new Date().toISOString();
          for (const t of demo.topics) tx.objectStore("topics").put(t);
          for (const s of demo.sources) tx.objectStore("sources").put(s);
          for (const n of demo.notes) tx.objectStore("notes").put(n);
          for (const a of demo.attachments) tx.objectStore("attachments").put(a);
          for (const g of demo.glossary) tx.objectStore("glossary").put(g);
          for (const r of demo.relations) tx.objectStore("relations").put(r);
          for (const fc of demo.flashcards) tx.objectStore("flashcards").put(fc);
          for (const q of demo.questions) tx.objectStore("questions").put(q);
          for (const at of demo.attempts) tx.objectStore("attempts").put(at);
          for (const se of demo.sessions) tx.objectStore("sessions").put(se);
          for (const ri of demo.reviewItems) tx.objectStore("reviewItems").put(ri);
          for (const rl of demo.reviewLog) tx.objectStore("reviewLog").put(rl);
          for (const inv of demo.sourceInventory) tx.objectStore("sourceInventory").put(inv);
          tx.objectStore("meta").put({ key: "initialized", value: true });
          tx.objectStore("meta").put({ key: "schemaVersion", value: DB_VERSION });
          tx.objectStore("meta").put({ key: "deviceId", value: "demo-device" });
          tx.objectStore("meta").put({ key: "isDemoDb", value: true });
          tx.objectStore("meta").put({ key: "syncWatermarks", value: {} });
          tx.objectStore("meta").put({ key: "purgedIds", value: {} });
          tx.objectStore("meta").put({
            key: "settings",
            value: { textSize: "default", focusMode: false, leitnerIntervals: [1, 3, 7, 16, 35], backupReminderDays: 7 }
          });
          tx.objectStore("meta").put({ key: "demoSeededAt", value: now });
          tx.objectStore("meta").put({ key: "demoDatasetVersion", value: DEMO_DATASET_VERSION });
          await txPromise(tx);
        }
        return db;
      }

      const legacyData = (!cMeta.initialized && !cMeta.legacyMigrated && cTopics.length === 0 && cSources.length === 0)
        ? await readLegacyPhase1Database()
        : null;

      tx = db.transaction(["topics", "sources", "notes", "sourceInventory", "meta"], "readwrite");
      const [topics, sources, notes, inventory, metaRows] = await Promise.all([
        reqPromise(tx.objectStore("topics").getAll()),
        reqPromise(tx.objectStore("sources").getAll()),
        reqPromise(tx.objectStore("notes").getAll()),
        reqPromise(tx.objectStore("sourceInventory").getAll()),
        reqPromise(tx.objectStore("meta").getAll())
      ]);
      const meta = {};
      for (const r of metaRows) meta[r.key] = r.value;
      const now = new Date().toISOString();

      if (!meta.deviceId) tx.objectStore("meta").put({ key: "deviceId", value: generateId("dev") });
      if (!meta.syncWatermarks) tx.objectStore("meta").put({ key: "syncWatermarks", value: {} });
      if (!meta.purgedIds) tx.objectStore("meta").put({ key: "purgedIds", value: {} });
      if (!meta.settings) {
        tx.objectStore("meta").put({
          key: "settings",
          value: { textSize: "default", focusMode: false, leitnerIntervals: [1, 3, 7, 16, 35], backupReminderDays: 7 }
        });
      }

      if (legacyData) {
        const lMeta = {};
        for (const r of legacyData.metaRows) lMeta[r.key] = r.value;
        const isSampleFallback = Boolean(lMeta.sampleDataLoaded);
        for (const r of legacyData.metaRows) {
          if (r.key !== "schemaVersion") tx.objectStore("meta").put(r);
        }
        for (const t of legacyData.topics) tx.objectStore("topics").put(migrateTopicRecord(t));
        for (const s of legacyData.sources) tx.objectStore("sources").put(migrateSourceRecord(s, { isSampleFallback }));
        for (const n of legacyData.notes) tx.objectStore("notes").put(migrateNoteRecord(n));
        tx.objectStore("meta").put({ key: "initialized", value: true });
        tx.objectStore("meta").put({ key: "legacyMigrated", value: true });
        tx.objectStore("meta").put({ key: "schemaVersion", value: DB_VERSION });
        tx.objectStore("meta").put({ key: "migratedAt", value: now });
      } else {
        if (!meta.initialized && topics.length === 0) {
          for (const t of buildStarterTopics(now)) tx.objectStore("topics").put(t);
          tx.objectStore("meta").put({ key: "initialized", value: true });
        }
        if ((meta.schemaVersion || 1) < DB_VERSION) {
          const isSampleFallback = Boolean(meta.sampleDataLoaded);
          for (const t of topics) tx.objectStore("topics").put(migrateTopicRecord(t));
          for (const s of sources) tx.objectStore("sources").put(migrateSourceRecord(s, { isSampleFallback }));
          for (const n of notes) tx.objectStore("notes").put(migrateNoteRecord(n));
          tx.objectStore("meta").put({ key: "schemaVersion", value: DB_VERSION });
          tx.objectStore("meta").put({ key: "migratedAt", value: now });
        }
      }

      if (inventory.length === 0) {
        for (const inv of buildStarterSourceInventory(now)) tx.objectStore("sourceInventory").put(inv);
      }

      await txPromise(tx);
      return db;
    } catch (err) {
      if (tx) { try { tx.abort(); } catch {} }
      migrationError = err?.message || String(err);
      readyPromise = null;
      throw err;
    }
  })();
  return readyPromise;
}

export async function getAllData({ includeAttachmentBlobs = false } = {}) {
  const db = await ensureReady();
  const tx = db.transaction(ALL_STORES, "readonly");
  const results = await Promise.all(ALL_STORES.map((name) => reqPromise(tx.objectStore(name).getAll())));
  const out = {};
  ALL_STORES.forEach((name, i) => {
    out[name] = results[i];
  });
  const meta = {};
  for (const row of out.meta) meta[row.key] = row.value;
  out.meta = meta;
  if (!includeAttachmentBlobs) {
    out.attachments = out.attachments.map(({ blob, ...rest }) => rest);
  }
  return out;
}

export async function setMeta(key, value) {
  const db = await ensureReady();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put({ key, value });
  await txPromise(tx);
}

// ---------- Field-preserving CRUD ----------

export async function saveTopic(patch) {
  const db = await ensureReady();
  const tx = db.transaction("topics", "readwrite");
  const store = tx.objectStore("topics");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const now = new Date().toISOString();
  const name = String(patch.name ?? existing?.name ?? "").trim();
  if (!name) throw new Error("Topic name is required.");
  const record = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("topic"),
    name,
    parentId: patch.parentId !== undefined ? (patch.parentId || null) : (existing?.parentId ?? null),
    order: typeof patch.order === "number" ? patch.order : (typeof existing?.order === "number" ? existing.order : 99),
    description: patch.description !== undefined ? String(patch.description).trim() : (existing?.description ?? ""),
    archived: patch.archived !== undefined ? Boolean(patch.archived) : Boolean(existing?.archived),
    deletedAt: patch.deletedAt !== undefined ? patch.deletedAt : (existing?.deletedAt ?? null),
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now
  };
  store.put(record);
  await txPromise(tx);
  return record;
}

export async function deleteTopic(topicId) {
  const db = await ensureReady();
  const tx = db.transaction(["topics", "sources", "notes"], "readwrite");
  const topicStore = tx.objectStore("topics");
  const sourceStore = tx.objectStore("sources");
  const noteStore = tx.objectStore("notes");
  const [topics, sources, notes] = await Promise.all([
    reqPromise(topicStore.getAll()),
    reqPromise(sourceStore.getAll()),
    reqPromise(noteStore.getAll())
  ]);
  const now = new Date().toISOString();
  const target = topics.find((t) => t.id === topicId);
  if (target) topicStore.put({ ...target, deletedAt: now, updatedAt: now });

  for (const t of topics) {
    if (t.parentId === topicId && !t.deletedAt) {
      topicStore.put({ ...t, parentId: null, updatedAt: now });
    }
  }
  for (const s of sources) {
    if (Array.isArray(s.topicIds) && s.topicIds.includes(topicId)) {
      const nextTopics = s.topicIds.filter((id) => id !== topicId);
      const removedTopicIds = { ...(s.removedTopicIds || {}), [topicId]: now };
      sourceStore.put({
        ...s,
        topicIds: nextTopics,
        removedTopicIds,
        status: nextTopics.length > 0 ? "filed" : "inbox",
        updatedAt: now
      });
    }
  }
  // Move topic-only notes to Trash instead of hard-deleting them (Condition 5 / FR-02)
  for (const n of notes) {
    if (n.topicId === topicId && !n.deletedAt) {
      if (n.sourceId) {
        noteStore.put({ ...n, topicId: null, updatedAt: now });
      } else {
        noteStore.put({ ...n, deletedAt: now, updatedAt: now });
      }
    }
  }
  await txPromise(tx);
}

export async function saveSource(patch) {
  const db = await ensureReady();
  const tx = db.transaction("sources", "readwrite");
  const store = tx.objectStore("sources");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const now = new Date().toISOString();

  const type = VALID_SOURCE_TYPES.has(patch.type) ? patch.type : (existing?.type || "link");
  const rawUrl = patch.url !== undefined ? String(patch.url || "").trim() : (existing?.url || "");
  const urlCheck = validateUrlForType(type, rawUrl);
  if (!urlCheck.ok) throw new Error(urlCheck.error);

  const prevTopics = Array.isArray(existing?.topicIds) ? existing.topicIds : [];
  const topicIds = patch.topicIds !== undefined
    ? Array.from(new Set((Array.isArray(patch.topicIds) ? patch.topicIds : []).filter(Boolean)))
    : prevTopics;

  const removedTopicIds = { ...(existing?.removedTopicIds || {}), ...(patch.removedTopicIds || {}) };
  for (const oldId of prevTopics) {
    if (!topicIds.includes(oldId)) removedTopicIds[oldId] = now;
  }
  for (const id of topicIds) {
    delete removedTopicIds[id];
  }

  const publisher = patch.publisher !== undefined
    ? String(patch.publisher || "").trim()
    : (existing?.publisher || (rawUrl ? extractPublisher(rawUrl) : ""));

  const title = patch.title !== undefined && String(patch.title).trim()
    ? String(patch.title).trim()
    : (existing?.title || (rawUrl ? deriveTitleFromUrl(rawUrl) : (patch.book?.title || "Untitled source")));

  const accessStatus = patch.accessStatus !== undefined
    ? patch.accessStatus
    : (existing?.accessStatus || defaultAccessStatusForUrl(rawUrl, publisher));

  const candidate = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("src"),
    type,
    title,
    url: rawUrl,
    normalizedUrl: type === "video" && rawUrl ? normalizeVideoBaseUrl(rawUrl) : urlCheck.normalized,
    publisher,
    authors: patch.authors !== undefined ? String(patch.authors || "").trim() : (existing?.authors || ""),
    jurisdiction: patch.jurisdiction !== undefined ? (patch.jurisdiction || "unknown") : (existing?.jurisdiction || "unknown"),
    publicationDate: patch.publicationDate !== undefined ? (String(patch.publicationDate || "").trim() || "unknown") : (existing?.publicationDate || "unknown"),
    updatedDate: patch.updatedDate !== undefined ? (String(patch.updatedDate || "").trim() || "unknown") : (existing?.updatedDate || "unknown"),
    retrievedAt: existing?.retrievedAt || patch.retrievedAt || now,
    lastCheckedAt: patch.lastCheckedAt !== undefined ? patch.lastCheckedAt : (existing?.lastCheckedAt ?? null),
    versionLabel: patch.versionLabel !== undefined ? String(patch.versionLabel || "").trim() : (existing?.versionLabel || ""),
    accessStatus,
    licenceNote: patch.licenceNote !== undefined ? String(patch.licenceNote || "").trim() : (existing?.licenceNote || ""),
    topicIds,
    removedTopicIds,
    tags: patch.tags !== undefined
      ? Array.from(new Set((Array.isArray(patch.tags) ? patch.tags : []).map((t) => String(t).trim()).filter(Boolean)))
      : (existing?.tags || []),
    suggestedTags: patch.suggestedTags !== undefined ? patch.suggestedTags : (existing?.suggestedTags || []),
    suggestedTopicIds: patch.suggestedTopicIds !== undefined ? patch.suggestedTopicIds : (existing?.suggestedTopicIds || []),
    status: topicIds.length > 0 ? "filed" : "inbox",
    approvalState: patch.approvalState || existing?.approvalState || "approved",
    staleState: patch.staleState || existing?.staleState || "none",
    readingState: ["unread", "saved", "reviewed"].includes(patch.readingState) ? patch.readingState : (existing?.readingState || "unread"),
    locators: Array.isArray(patch.locators) ? patch.locators : (existing?.locators || []),
    attachmentId: patch.attachmentId !== undefined ? patch.attachmentId : (existing?.attachmentId ?? null),
    fileHash: patch.fileHash !== undefined ? patch.fileHash : (existing?.fileHash ?? null),
    book: patch.book !== undefined ? patch.book : (existing?.book ?? null),
    image: patch.image !== undefined ? patch.image : (existing?.image ?? null),
    video: patch.video !== undefined ? patch.video : (existing?.video ?? null),
    excerpt: patch.excerpt !== undefined ? patch.excerpt : (existing?.excerpt ?? null),
    origin: existing?.origin || patch.origin || "user",
    deletedAt: patch.deletedAt !== undefined ? patch.deletedAt : (existing?.deletedAt ?? null),
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now,
    lastOpenedAt: patch.lastOpenedAt !== undefined ? patch.lastOpenedAt : (existing?.lastOpenedAt ?? null)
  };

  // Enforce paid/restricted source locator-only rule (Condition 8)
  if (isRestrictedSource(candidate)) {
    if (candidate.accessStatus === "public" || candidate.accessStatus === "unknown") {
      candidate.accessStatus = "login_required";
    }
    if (candidate.attachmentId || candidate.fileHash) {
      throw new Error("Restricted or login-only sources cannot store uploaded PDF files. Save a link or locator only.");
    }
    if (candidate.excerpt && candidate.excerpt.text) {
      throw new Error("Restricted or login-only sources are locator-only and cannot store copied excerpts.");
    }
  }

  store.put(candidate);
  await txPromise(tx);
  return candidate;
}

export async function saveNote(patch) {
  const db = await ensureReady();
  const tx = db.transaction("notes", "readwrite");
  const store = tx.objectStore("notes");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const text = String(patch.text ?? existing?.text ?? "").trim();
  if (!text) throw new Error("Note text cannot be empty.");
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("note"),
    sourceId: patch.sourceId !== undefined ? (patch.sourceId || null) : (existing?.sourceId ?? null),
    topicId: patch.topicId !== undefined ? (patch.topicId || null) : (existing?.topicId ?? null),
    locatorId: patch.locatorId !== undefined ? (patch.locatorId || null) : (existing?.locatorId ?? null),
    kind: (patch.kind ?? existing?.kind) === "pearl" ? "pearl" : "note",
    text,
    deletedAt: patch.deletedAt !== undefined ? patch.deletedAt : (existing?.deletedAt ?? null),
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now
  };
  store.put(record);
  await txPromise(tx);
  return record;
}

export async function saveGlossaryTerm(patch) {
  const db = await ensureReady();
  const tx = db.transaction("glossary", "readwrite");
  const store = tx.objectStore("glossary");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const term = String(patch.term ?? existing?.term ?? "").trim();
  if (!term) throw new Error("Glossary term is required.");
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("gloss"),
    term,
    abbreviation: String(patch.abbreviation ?? existing?.abbreviation ?? "").trim(),
    synonyms: Array.isArray(patch.synonyms) ? patch.synonyms.map((s) => String(s).trim()).filter(Boolean) : (existing?.synonyms || []),
    definition: String(patch.definition ?? existing?.definition ?? "").trim(),
    topicIds: Array.isArray(patch.topicIds) ? Array.from(new Set(patch.topicIds.filter(Boolean))) : (existing?.topicIds || []),
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now
  };
  store.put(record);
  await txPromise(tx);
  return record;
}

export async function saveReviewItem(patch) {
  const db = await ensureReady();
  const tx = db.transaction("reviewItems", "readwrite");
  const store = tx.objectStore("reviewItems");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("rev"),
    status: patch.status || existing?.status || "pending",
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now
  };
  store.put(record);
  await txPromise(tx);
  return record;
}

export async function appendReviewLog(entry) {
  const db = await ensureReady();
  const tx = db.transaction("reviewLog", "readwrite");
  const record = {
    id: entry.id || generateId("rlog"),
    ...entry,
    at: entry.at || new Date().toISOString()
  };
  tx.objectStore("reviewLog").put(record);
  await txPromise(tx);
  return record;
}

// ---------- Trash & purge tombstones ----------

export async function moveToTrash(storeName, id) {
  const allowed = new Set(["sources", "notes", "topics", "questions", "flashcards"]);
  if (!allowed.has(storeName)) throw new Error("Cannot trash store: " + storeName);
  const db = await ensureReady();
  const tx = db.transaction(storeName, "readwrite");
  const store = tx.objectStore(storeName);
  const rec = await reqPromise(store.get(id));
  if (!rec) return null;
  const now = new Date().toISOString();
  const updated = { ...rec, deletedAt: now, updatedAt: now };
  store.put(updated);
  await txPromise(tx);
  return updated;
}

export async function restoreFromTrash(storeName, id) {
  const db = await ensureReady();
  const tx = db.transaction(storeName, "readwrite");
  const store = tx.objectStore(storeName);
  const rec = await reqPromise(store.get(id));
  if (!rec) return null;
  const now = new Date().toISOString();
  const updated = { ...rec, deletedAt: null, updatedAt: now };
  store.put(updated);
  await txPromise(tx);
  return updated;
}

export async function purgeFromTrash(storeName, id) {
  const db = await ensureReady();
  const tx = db.transaction([storeName, "attachments", "sources", "meta"], "readwrite");
  const store = tx.objectStore(storeName);
  const rec = await reqPromise(store.get(id));
  if (rec) store.delete(id);

  // Record purge tombstone so older backups cannot resurrect this record
  const metaRow = await reqPromise(tx.objectStore("meta").get("purgedIds"));
  const purgedIds = { ...(metaRow?.value || {}), [id]: new Date().toISOString() };
  tx.objectStore("meta").put({ key: "purgedIds", value: purgedIds });

  // Clean up unreferenced attachment blob if purging a PDF source
  if (storeName === "sources" && rec?.attachmentId) {
    const allSources = await reqPromise(tx.objectStore("sources").getAll());
    const stillUsed = allSources.some((s) => s.id !== id && s.attachmentId === rec.attachmentId);
    if (!stillUsed) tx.objectStore("attachments").delete(rec.attachmentId);
  }
  await txPromise(tx);
}

// ---------- PDF storage, SHA-256, quota & persistence ----------

export async function sha256Hex(arrayBuffer) {
  if (typeof crypto !== "undefined" && crypto.subtle && crypto.subtle.digest) {
    const hashBuf = await crypto.subtle.digest("SHA-256", arrayBuffer);
    return Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // Pure-JS fallback for insecure origins without crypto.subtle
  const bytes = new Uint8Array(arrayBuffer);
  let h1 = 0xdeadbeef ^ bytes.length, h2 = 0x41c6ce57 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 2654435761);
    h2 = Math.imul(h2 ^ bytes[i], 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(16, "0");
}

export function hasPdfMagicBytes(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer, 0, Math.min(5, arrayBuffer.byteLength));
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

export async function getStorageStatus() {
  const db = await ensureReady();
  const tx = db.transaction(["attachments", "meta"], "readonly");
  const [attachments, persistedRow] = await Promise.all([
    reqPromise(tx.objectStore("attachments").getAll()),
    reqPromise(tx.objectStore("meta").get("storagePersisted"))
  ]);
  const totalPdfBytes = attachments.reduce((sum, a) => sum + (Number(a.size) || 0), 0);
  let usage = 0, quota = 0, estimateAvailable = false;
  if (typeof navigator !== "undefined" && navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      usage = est.usage || 0;
      quota = est.quota || 0;
      estimateAvailable = true;
    } catch {}
  }
  return {
    pdfCount: attachments.length,
    totalPdfBytes,
    overTotalWarn: totalPdfBytes > PDF_TOTAL_WARN_BYTES,
    usage,
    quota,
    remaining: quota > 0 ? Math.max(0, quota - usage) : null,
    estimateAvailable,
    persisted: Boolean(persistedRow?.value)
  };
}

export async function savePdfAttachment(file, { permissionConfirmed = false, estimateOverride = null } = {}) {
  if (!permissionConfirmed) {
    throw new Error("Please confirm that you are allowed to keep a copy of this PDF.");
  }
  if (!file) throw new Error("Please choose a PDF file.");
  if (file.size > PDF_MAX_BYTES) {
    throw new Error("This PDF exceeds the 100 MB per-file limit. Save a link or locator instead.");
  }
  const buf = await file.arrayBuffer();
  if (!hasPdfMagicBytes(buf)) {
    throw new Error("This file is not a valid PDF.");
  }

  // Always check navigator.storage.estimate() before saving.
  let est = estimateOverride;
  if (!est && typeof navigator !== "undefined" && navigator.storage && navigator.storage.estimate) {
    try { est = await navigator.storage.estimate(); } catch { est = null; }
  }
  if (est && typeof est.quota === "number" && est.quota > 0) {
    const remaining = Math.max(0, est.quota - (est.usage || 0));
    if (file.size + QUOTA_SAFETY_MARGIN_BYTES > remaining) {
      throw new Error("Not enough browser storage left for this PDF. Free up space or save a locator only.");
    }
  }

  const sha256 = await sha256Hex(buf);
  const db = await ensureReady();

  // Check duplicate by SHA-256
  const readTx = db.transaction(["attachments", "sources", "meta"], "readonly");
  const [allAtt, allSrc, persistedRow] = await Promise.all([
    reqPromise(readTx.objectStore("attachments").getAll()),
    reqPromise(readTx.objectStore("sources").getAll()),
    reqPromise(readTx.objectStore("meta").get("storagePersisted"))
  ]);
  const existingAtt = allAtt.find((a) => a.sha256 === sha256);
  if (existingAtt) {
    const existingSource = allSrc.find((s) => !s.deletedAt && (s.attachmentId === existingAtt.id || s.fileHash === sha256)) || null;
    return { attachment: existingAtt, duplicate: true, existingSource, overTotalWarn: false };
  }

  // Request persistent storage on first PDF save.
  if (!persistedRow?.value && typeof navigator !== "undefined" && navigator.storage && navigator.storage.persist) {
    try {
      const granted = await navigator.storage.persist();
      await setMeta("storagePersisted", Boolean(granted));
    } catch {}
  }

  const now = new Date().toISOString();
  const blob = new Blob([buf], { type: "application/pdf" });
  const record = {
    id: generateId("att"),
    sha256,
    fileName: String(file.name || "document.pdf"),
    mimeType: "application/pdf",
    size: buf.byteLength,
    blob,
    pageCount: null,
    permissionConfirmed: true,
    missingOnDevice: false,
    addedAt: now,
    updatedAt: now
  };

  try {
    const wTx = db.transaction("attachments", "readwrite");
    wTx.objectStore("attachments").put(record);
    await txPromise(wTx);
  } catch (err) {
    throw new Error("Could not store PDF (browser storage may be full): " + (err?.message || String(err)));
  }

  const totalPdfBytes = allAtt.reduce((s, a) => s + (Number(a.size) || 0), 0) + record.size;
  return {
    attachment: { ...record, blob: undefined },
    duplicate: false,
    existingSource: null,
    overTotalWarn: totalPdfBytes > PDF_TOTAL_WARN_BYTES
  };
}

export async function deleteAttachmentById(attachmentId) {
  if (!attachmentId) return;
  const db = await ensureReady();
  const tx = db.transaction(["attachments"], "readwrite");
  tx.objectStore("attachments").delete(attachmentId);
  await txPromise(tx);
}

export async function getAttachmentBlob(attachmentId) {
  const db = await ensureReady();
  const tx = db.transaction("attachments", "readonly");
  return reqPromise(tx.objectStore("attachments").get(attachmentId));
}

// ---------- Duplicate helpers ----------

export async function findDuplicateSource({ type, url, fileHash, book, title }) {
  const data = await getAllData({ includeAttachmentBlobs: false });
  const active = data.sources.filter((s) => !s.deletedAt);
  if (type === "pdf" && fileHash) {
    const match = active.find((s) => s.fileHash && s.fileHash === fileHash);
    if (match) return { reason: "same_pdf_hash", source: match };
  }
  if (type === "book" && (book?.title || title)) {
    const bTitle = String(book?.title || title || "").trim().toLowerCase();
    const bEd = String(book?.edition || "").trim().toLowerCase();
    const match = active.find((s) =>
      s.type === "book" &&
      String(s.title || "").trim().toLowerCase() === bTitle &&
      String(s.book?.edition || "").trim().toLowerCase() === bEd
    );
    if (match) return { reason: "same_book", source: match };
  }
  if (type === "image" && url) {
    const norm = normalizeUrl(url);
    if (norm) {
      const match = active.find((s) => s.type === "image" && s.normalizedUrl && s.normalizedUrl === norm);
      if (match) return { reason: "same_image_url", source: match };
    }
  }
  if (type === "video" && url) {
    const vBase = normalizeVideoBaseUrl(url);
    if (vBase) {
      const match = active.find((s) => s.type === "video" && (normalizeVideoBaseUrl(s.url) === vBase || s.normalizedUrl === vBase));
      if (match) return { reason: "same_video_url", source: match };
    }
  }
  if (url) {
    const norm = normalizeUrl(url);
    if (norm) {
      const match = active.find((s) => s.normalizedUrl && s.normalizedUrl === norm);
      if (match) return { reason: type === "video" ? "same_video_url" : "same_url", source: match };
    }
  }
  return null;
}

export async function loadSampleLibrary() {
  const { topics, sources, notes, glossary, sourceInventory } = buildSampleDataset();
  const db = await ensureReady();
  const tx = db.transaction(["topics", "sources", "notes", "glossary", "sourceInventory", "meta"], "readwrite");
  for (const t of topics) tx.objectStore("topics").put(t);
  for (const s of sources) tx.objectStore("sources").put(s);
  for (const n of notes) tx.objectStore("notes").put(n);
  for (const g of glossary) tx.objectStore("glossary").put(g);
  for (const inv of sourceInventory) tx.objectStore("sourceInventory").put(inv);
  tx.objectStore("meta").put({ key: "initialized", value: true });
  tx.objectStore("meta").put({ key: "sampleDataLoaded", value: true });
  await txPromise(tx);
  return getAllData();
}

export async function clearAllData({ keepStarterTopics = true } = {}) {
  const db = await ensureReady();
  const tx = db.transaction(ALL_STORES, "readwrite");
  const devRow = await reqPromise(tx.objectStore("meta").get("deviceId"));
  for (const name of ALL_STORES) tx.objectStore(name).clear();
  const now = new Date().toISOString();
  if (keepStarterTopics) {
    for (const t of buildStarterTopics(now)) tx.objectStore("topics").put(t);
  }
  for (const inv of buildStarterSourceInventory(now)) tx.objectStore("sourceInventory").put(inv);
  tx.objectStore("meta").put({ key: "initialized", value: true });
  tx.objectStore("meta").put({ key: "schemaVersion", value: DB_VERSION });
  tx.objectStore("meta").put({ key: "deviceId", value: devRow?.value || generateId("dev") });
  tx.objectStore("meta").put({ key: "syncWatermarks", value: {} });
  tx.objectStore("meta").put({ key: "purgedIds", value: {} });
  tx.objectStore("meta").put({ key: "sampleDataLoaded", value: false });
  tx.objectStore("meta").put({
    key: "settings",
    value: { textSize: "default", focusMode: false, leitnerIntervals: [1, 3, 7, 16, 35], backupReminderDays: 7 }
  });
  await txPromise(tx);
  return getAllData();
}

// ---------- Backup & restore (v1 + v2, full + library-only, conflict-safe merge) ----------

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.slice(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBlob(b64, mimeType = "application/pdf") {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

export async function buildFullBackupPayload() {
  if (isDemoMode()) throw new Error("Backup export is disabled in Demo mode. Switch off Demo mode to export your real library.");
  const data = await getAllData({ includeAttachmentBlobs: true });
  const now = new Date().toISOString();
  const attachments = [];
  let approxBytes = 0;
  let anyMissingPdf = false;
  for (const att of data.attachments) {
    const hasBlob = Boolean(att.blob && !att.missingOnDevice);
    if (!hasBlob) anyMissingPdf = true;
    const dataBase64 = hasBlob ? await blobToBase64(att.blob) : null;
    approxBytes += dataBase64 ? dataBase64.length : 0;
    const { blob, ...rest } = att;
    attachments.push({ ...rest, missingOnDevice: !hasBlob, dataBase64 });
  }
  await setMeta("lastBackupAt", now);
  if (!anyMissingPdf) await setMeta("lastFullBackupAt", now);
  return {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    backupKind: "full",
    incompleteForPdfs: anyMissingPdf,
    deviceId: data.meta.deviceId || generateId("dev"),
    exportedAt: now,
    deviceNote: "Full plain-JSON backup (not encrypted) from The Neuron, including PDFs.",
    overSizeWarn: approxBytes > FULL_BACKUP_WARN_BYTES,
    topics: data.topics,
    sources: data.sources,
    notes: data.notes,
    attachments,
    glossary: data.glossary,
    relations: data.relations,
    reviewItems: data.reviewItems,
    reviewLog: data.reviewLog,
    questions: data.questions,
    flashcards: data.flashcards,
    attempts: data.attempts,
    sessions: data.sessions,
    sourceInventory: data.sourceInventory,
    purgedIds: data.meta.purgedIds || {},
    settings: data.meta.settings || {}
  };
}

export async function buildLibraryBackupPayload() {
  if (isDemoMode()) throw new Error("Backup export is disabled in Demo mode. Switch off Demo mode to export your real library.");
  const data = await getAllData({ includeAttachmentBlobs: false });
  const now = new Date().toISOString();
  const hasPdfs = data.attachments.length > 0 || data.sources.some((s) => !s.deletedAt && Boolean(s.attachmentId));
  await setMeta("lastLibraryBackupAt", now);
  if (!hasPdfs) {
    await setMeta("lastBackupAt", now);
    await setMeta("lastFullBackupAt", now);
  }
  return {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    backupKind: "library",
    incompleteForPdfs: hasPdfs,
    deviceId: data.meta.deviceId || generateId("dev"),
    exportedAt: now,
    deviceNote: "Library-only plain-JSON backup (not encrypted) from The Neuron. Excludes PDF file bytes.",
    topics: data.topics,
    sources: data.sources,
    notes: data.notes,
    attachments: data.attachments.map((a) => ({ ...a, dataBase64: null })),
    glossary: data.glossary,
    relations: data.relations,
    reviewItems: data.reviewItems,
    reviewLog: data.reviewLog,
    questions: data.questions,
    flashcards: data.flashcards,
    attempts: data.attempts,
    sessions: data.sessions,
    sourceInventory: data.sourceInventory,
    purgedIds: data.meta.purgedIds || {},
    settings: data.meta.settings || {}
  };
}

function validateIdRecords(arr, label) {
  if (!Array.isArray(arr)) return { ok: true, items: [] };
  for (const item of arr) {
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.id !== "string" || !item.id.trim()) {
      return { ok: false, error: "Backup contains an invalid " + label + " record (missing valid id)." };
    }
  }
  return { ok: true, items: arr };
}

function validateAndDecodeBase64(b64, mimeType) {
  if (typeof b64 !== "string" || !b64.trim()) {
    throw new Error("Attachment base64 data is empty or invalid.");
  }
  // Strict base64 check before decoding
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) {
    throw new Error("Attachment contains invalid base64 characters.");
  }
  return base64ToBlob(b64.replace(/\s+/g, ""), mimeType || "application/pdf");
}

export function validateBackupPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Backup file must be a JSON object." };
  }
  if (raw.version !== 1 && raw.version !== 2) {
    return { ok: false, error: "Unsupported backup version: " + String(raw.version) + " (this app supports versions 1 and 2)." };
  }
  // D16: Accept Phase 1 backups by version/shape (without hardcoding a personal name); v2 requires neutral schema.
  const isPhase1Shape = raw.version === 1 && typeof raw.schema === "string" && /^[a-z0-9-]+-second-brain$/i.test(raw.schema);
  const isV2Schema = raw.schema === BACKUP_SCHEMA;
  if (!isPhase1Shape && !isV2Schema) {
    return { ok: false, error: "Unrecognised backup format (expected schema '" + BACKUP_SCHEMA + "')." };
  }
  if (!Array.isArray(raw.topics) || !Array.isArray(raw.sources) || !Array.isArray(raw.notes)) {
    return { ok: false, error: "Backup is missing topics, sources, or notes arrays." };
  }

  const topics = [];
  for (const t of raw.topics) {
    if (!t || typeof t.id !== "string" || !t.id.trim() || typeof t.name !== "string" || !t.name.trim()) {
      return { ok: false, error: "Backup contains an invalid topic record." };
    }
    topics.push(migrateTopicRecord(t));
  }

  // Track attachment IDs / hashes belonging to restricted sources so D4 never stores restricted PDF bytes
  const restrictedAttachmentIds = new Set();
  const restrictedHashes = new Set();
  const sources = [];
  for (const s of raw.sources) {
    if (!s || typeof s.id !== "string" || !s.id.trim()) {
      return { ok: false, error: "Backup contains an invalid source record." };
    }
    const type = VALID_SOURCE_TYPES.has(s.type) ? s.type : "link";
    const urlCheck = validateUrlForType(type, s.url || "");
    if (!urlCheck.ok) {
      return { ok: false, error: "Backup contains a source with an invalid or unsafe URL (" + String(s.id) + ")." };
    }
    const migrated = migrateSourceRecord({ ...s, type });
    if (isRestrictedSource(s) || isRestrictedSource(migrated)) {
      if (s.attachmentId) restrictedAttachmentIds.add(s.attachmentId);
      if (s.fileHash) restrictedHashes.add(s.fileHash);
      migrated.attachmentId = null;
      migrated.fileHash = null;
      migrated.excerpt = "";
    }
    sources.push(migrated);
  }

  const notes = [];
  for (const n of raw.notes) {
    if (!n || typeof n.id !== "string" || !n.id.trim() || typeof n.text !== "string") {
      return { ok: false, error: "Backup contains an invalid note record." };
    }
    notes.push(migrateNoteRecord(n));
  }

  // Validate all remaining entity stores strictly BEFORE any DB write (D1)
  const entityStores = [
    ["attachments", "attachment"],
    ["glossary", "glossary"],
    ["relations", "relation"],
    ["reviewItems", "review item"],
    ["reviewLog", "review log"],
    ["questions", "question"],
    ["flashcards", "flashcard"],
    ["attempts", "attempt"],
    ["sessions", "session"],
    ["sourceInventory", "source inventory"]
  ];
  const checked = {};
  for (const [key, label] of entityStores) {
    const res = validateIdRecords(raw[key], label);
    if (!res.ok) return res;
    checked[key] = res.items;
  }

  // Pre-filter restricted attachments (D4) and pre-validate all base64 payloads (D1)
  const filteredAttachments = [];
  for (const att of checked.attachments) {
    if (
      restrictedAttachmentIds.has(att.id) ||
      (att.sha256 && restrictedHashes.has(att.sha256)) ||
      isRestrictedSource({ fileName: att.fileName, title: att.fileName })
    ) {
      continue;
    }
    if (att.dataBase64 !== undefined && att.dataBase64 !== null) {
      try {
        validateAndDecodeBase64(att.dataBase64, att.mimeType || "application/pdf");
      } catch (err) {
        return { ok: false, error: "Backup attachment '" + String(att.fileName || att.id) + "' has invalid PDF data: " + (err?.message || err) };
      }
    }
    filteredAttachments.push(att);
  }

  return {
    ok: true,
    data: {
      sourceVersion: raw.version,
      backupKind: raw.backupKind === "library" ? "library" : "full",
      incompleteForPdfs: Boolean(raw.incompleteForPdfs),
      deviceId: typeof raw.deviceId === "string" ? raw.deviceId : "unknown-device",
      exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : null,
      topics,
      sources,
      notes,
      attachments: filteredAttachments,
      glossary: checked.glossary,
      relations: checked.relations,
      reviewItems: checked.reviewItems,
      reviewLog: checked.reviewLog,
      questions: checked.questions,
      flashcards: checked.flashcards,
      attempts: checked.attempts,
      sessions: checked.sessions,
      sourceInventory: checked.sourceInventory,
      purgedIds: (raw.purgedIds && typeof raw.purgedIds === "object") ? raw.purgedIds : {},
      settings: (raw.settings && typeof raw.settings === "object") ? raw.settings : null
    }
  };
}

function contentSignature(rec, ignoreKeys = ["updatedAt", "createdAt", "retrievedAt", "lastOpenedAt"]) {
  const copy = {};
  for (const k of Object.keys(rec).sort()) {
    if (ignoreKeys.includes(k)) continue;
    copy[k] = rec[k];
  }
  return JSON.stringify(copy);
}

export async function previewBackupImport(validated) {
  const local = await getAllData({ includeAttachmentBlobs: false });
  const localBlobHashes = new Set(local.attachments.filter((a) => !a.missingOnDevice).map((a) => a.sha256));
  const includedPdfs = validated.attachments.filter((a) => Boolean(a.dataBase64)).length;
  const missingPdfs = validated.attachments.filter((a) => !a.dataBase64 && !localBlobHashes.has(a.sha256)).length;
  return {
    sourceVersion: validated.sourceVersion,
    backupKind: validated.backupKind,
    exportedAt: validated.exportedAt,
    counts: {
      topics: validated.topics.length,
      sources: validated.sources.length,
      notes: validated.notes.length,
      glossary: validated.glossary.length,
      flashcards: validated.flashcards.length,
      questions: validated.questions.length,
      attachments: validated.attachments.length,
      includedPdfs,
      missingPdfs
    }
  };
}

// Single atomic transaction across all 14 stores for both replace and merge.
// Pre-validates all records and decodes all base64 blobs BEFORE opening the write tx,
// and calls tx.abort() on any error so a failed restore/merge NEVER commits partial state (D1).
export async function restoreBackup(validated, mode = "merge") {
  // Pre-validate every store & decode all PDF blobs up front so zero writes happen if anything is invalid
  const allStoreArrays = [
    ["topics", validated.topics],
    ["sources", validated.sources],
    ["notes", validated.notes],
    ["attachments", validated.attachments],
    ["glossary", validated.glossary],
    ["relations", validated.relations],
    ["reviewItems", validated.reviewItems],
    ["reviewLog", validated.reviewLog],
    ["questions", validated.questions],
    ["flashcards", validated.flashcards],
    ["attempts", validated.attempts],
    ["sessions", validated.sessions],
    ["sourceInventory", validated.sourceInventory]
  ];
  for (const [label, arr] of allStoreArrays) {
    const check = validateIdRecords(arr, label);
    if (!check.ok) throw new Error(check.error);
  }

  // Re-check restricted PDF exclusion in case caller passed a hand-crafted validated object (D4)
  const restrictedAttIds = new Set();
  const restrictedHashes = new Set();
  const safeSources = validated.sources.map((s) => {
    if (isRestrictedSource(s)) {
      if (s.attachmentId) restrictedAttIds.add(s.attachmentId);
      if (s.fileHash) restrictedHashes.add(s.fileHash);
      return { ...s, attachmentId: null, fileHash: null, excerpt: "" };
    }
    return s;
  });

  const decodedAttachments = [];
  for (const att of validated.attachments) {
    if (
      restrictedAttIds.has(att.id) ||
      (att.sha256 && restrictedHashes.has(att.sha256)) ||
      isRestrictedSource({ fileName: att.fileName, title: att.fileName })
    ) {
      continue;
    }
    const { dataBase64, ...metaPart } = att;
    const blob = dataBase64 ? validateAndDecodeBase64(dataBase64, metaPart.mimeType || "application/pdf") : null;
    decodedAttachments.push({ metaPart, blob });
  }

  const db = await ensureReady();
  const tx = db.transaction(ALL_STORES, "readwrite");
  const now = new Date().toISOString();

  try {
    if (mode === "replace") {
      const existingAtts = await reqPromise(tx.objectStore("attachments").getAll());
      const existingBlobByHash = new Map(existingAtts.filter((a) => a.blob && !a.missingOnDevice).map((a) => [a.sha256, a]));
      const devRow = await reqPromise(tx.objectStore("meta").get("deviceId"));

      for (const name of ALL_STORES) tx.objectStore(name).clear();

      for (const t of validated.topics) tx.objectStore("topics").put(t);
      for (const s of safeSources) tx.objectStore("sources").put(s);
      for (const n of validated.notes) tx.objectStore("notes").put(n);
      for (const g of validated.glossary) tx.objectStore("glossary").put(g);
      for (const r of validated.relations) tx.objectStore("relations").put(r);
      for (const ri of validated.reviewItems) tx.objectStore("reviewItems").put(ri);
      for (const rl of validated.reviewLog) tx.objectStore("reviewLog").put(rl);
      for (const q of validated.questions) tx.objectStore("questions").put(q);
      for (const fc of validated.flashcards) tx.objectStore("flashcards").put(fc);
      for (const at of validated.attempts) tx.objectStore("attempts").put(at);
      for (const se of validated.sessions) tx.objectStore("sessions").put(se);

      const invList = validated.sourceInventory.length > 0 ? validated.sourceInventory : buildStarterSourceInventory(now);
      for (const inv of invList) tx.objectStore("sourceInventory").put(inv);

      let missingPdfs = 0;
      for (const { metaPart, blob } of decodedAttachments) {
        if (blob) {
          tx.objectStore("attachments").put({ ...metaPart, blob, missingOnDevice: false });
        } else if (metaPart.sha256 && existingBlobByHash.has(metaPart.sha256)) {
          // Library-only replace preserves matching local blob
          const localMatch = existingBlobByHash.get(metaPart.sha256);
          tx.objectStore("attachments").put({ ...metaPart, blob: localMatch.blob, missingOnDevice: false });
        } else {
          // D9: Preserve missing-PDF metadata with missingOnDevice: true so filename & incompleteForPdfs are never lost
          tx.objectStore("attachments").put({ ...metaPart, blob: null, missingOnDevice: true });
          missingPdfs++;
        }
      }

      tx.objectStore("meta").put({ key: "initialized", value: true });
      tx.objectStore("meta").put({ key: "schemaVersion", value: DB_VERSION });
      tx.objectStore("meta").put({ key: "deviceId", value: devRow?.value || generateId("dev") });
      tx.objectStore("meta").put({ key: "syncWatermarks", value: {} });
      tx.objectStore("meta").put({ key: "purgedIds", value: validated.purgedIds || {} });
      tx.objectStore("meta").put({ key: "lastRestoreAt", value: now });
      if (validated.settings) tx.objectStore("meta").put({ key: "settings", value: validated.settings });

      await txPromise(tx);
      return { mode: "replace", added: safeSources.length, updated: 0, unchanged: 0, conflicts: 0, missingPdfs };
    }

    // ---------- MERGE MODE (atomic) ----------
    const [
      curTopics, curSources, curNotes, curAtts, curGloss, curRels,
      curRev, curLog, curQ, curFc, curAttempts, curSessions, curInv, curMetaRows
    ] = await Promise.all(ALL_STORES.map((name) => reqPromise(tx.objectStore(name).getAll())));

    const meta = {};
    for (const r of curMetaRows) meta[r.key] = r.value;
    const watermark = (meta.syncWatermarks || {})[validated.deviceId] || null;
    const incomingPurgedIds = validated.purgedIds || {};
    const purgedIds = { ...(meta.purgedIds || {}), ...incomingPurgedIds };

    // Index existing pending import_conflict items by targetType::targetId (D2 & D8)
    const pendingConflicts = new Map();
    for (const ri of curRev) {
      if (ri.kind === "import_conflict" && ri.status === "pending") {
        pendingConflicts.set(ri.targetType + "::" + ri.targetId, ri);
      }
    }

    let added = 0, updated = 0, unchanged = 0, conflicts = 0, missingPdfs = 0;

    function recordOrUpdateConflict(storeName, localRec, incomingRec) {
      const key = storeName + "::" + localRec.id;
      const existing = pendingConflicts.get(key);
      if (existing) {
        // D8: Idempotent conflict import — never create a duplicate pending conflict
        if (existing.proposal?.incoming && contentSignature(existing.proposal.incoming) === contentSignature(incomingRec)) {
          unchanged++;
          return;
        }
        // D2: Update the pending conflict's incoming proposal while keeping the local record untouched
        const nextConflict = {
          ...existing,
          proposal: { local: localRec, incoming: incomingRec },
          provenance: "Import merge from device " + validated.deviceId + " (" + (validated.exportedAt || "unknown date") + ")",
          updatedAt: now
        };
        pendingConflicts.set(key, nextConflict);
        tx.objectStore("reviewItems").put(nextConflict);
        unchanged++;
        return;
      }
      conflicts++;
      const created = {
        id: generateId("conflict"),
        kind: "import_conflict",
        targetType: storeName,
        targetId: localRec.id,
        proposal: { local: localRec, incoming: incomingRec },
        provenance: "Import merge from device " + validated.deviceId + " (" + (validated.exportedAt || "unknown date") + ")",
        status: "pending",
        createdAt: now,
        updatedAt: now
      };
      pendingConflicts.set(key, created);
      tx.objectStore("reviewItems").put(created);
    }

    // D7: Apply incoming permanent deletions (purgedIds) to existing local records
    function applyIncomingPurges(storeName, currentList) {
      const surviving = [];
      for (const cur of currentList) {
        const purgedAt = incomingPurgedIds[cur.id];
        if (!purgedAt) {
          surviving.push(cur);
          continue;
        }
        if ((cur.updatedAt || "") <= purgedAt) {
          tx.objectStore(storeName).delete(cur.id);
          tx.objectStore("reviewLog").put({
            id: generateId("log"),
            action: "incoming_purge_applied",
            targetType: storeName,
            targetId: cur.id,
            detail: "Permanently removed because it was purged on device " + validated.deviceId + " at " + purgedAt,
            createdAt: now
          });
        } else {
          // Local copy was edited more recently than the remote purge -> keep local & flag conflict
          surviving.push(cur);
          recordOrUpdateConflict(storeName, cur, { id: cur.id, deleted: true, purgedAt });
        }
      }
      return surviving;
    }

    const liveTopics = applyIncomingPurges("topics", curTopics);
    const liveSources = applyIncomingPurges("sources", curSources);
    const liveNotes = applyIncomingPurges("notes", curNotes);
    const liveGloss = applyIncomingPurges("glossary", curGloss);
    const liveRels = applyIncomingPurges("relations", curRels);
    const liveQ = applyIncomingPurges("questions", curQ);
    const liveFc = applyIncomingPurges("flashcards", curFc);

    function mergeById(storeName, currentList, incomingList, { isStarterMatch = null } = {}) {
      const map = new Map(currentList.map((r) => [r.id, r]));
      for (const inc of incomingList) {
        if (purgedIds[inc.id] && (!inc.updatedAt || inc.updatedAt <= purgedIds[inc.id])) continue;
        const cur = map.get(inc.id);
        if (!cur) {
          map.set(inc.id, inc);
          added++;
          continue;
        }
        // D2: If an unresolved conflict already exists for this record, NEVER overwrite local
        if (pendingConflicts.has(storeName + "::" + cur.id)) {
          recordOrUpdateConflict(storeName, cur, inc);
          continue;
        }
        if (contentSignature(cur) === contentSignature(inc) || (isStarterMatch && isStarterMatch(cur, inc))) {
          unchanged++;
          continue;
        }
        const curChanged = !watermark || (cur.updatedAt || "") > watermark;
        const incChanged = !watermark || (inc.updatedAt || "") > watermark;
        if (curChanged && !incChanged) {
          unchanged++;
        } else if (!curChanged && incChanged) {
          map.set(inc.id, inc);
          updated++;
        } else {
          recordOrUpdateConflict(storeName, cur, inc);
        }
      }
      for (const r of map.values()) tx.objectStore(storeName).put(r);
      return map;
    }

    mergeById("topics", liveTopics, validated.topics, {
      isStarterMatch: (a, b) => a.name === b.name && a.parentId === b.parentId && a.order === b.order && a.description === b.description
    });

    // Merge sources with non-empty URL / fileHash deduplication and child ID remapping
    const sourceById = new Map(liveSources.map((s) => [s.id, s]));
    const sourceByUrl = new Map();
    const sourceByHash = new Map();
    for (const s of liveSources) {
      if (!s.deletedAt && s.normalizedUrl) sourceByUrl.set(s.normalizedUrl, s);
      if (!s.deletedAt && s.fileHash) sourceByHash.set(s.fileHash, s);
    }
    const remappedSourceIds = new Map();

    function mergeTopicIdsRespectingRemovals(cur, inc) {
      const removed = { ...(cur.removedTopicIds || {}), ...(inc.removedTopicIds || {}) };
      const union = Array.from(new Set([...(cur.topicIds || []), ...(inc.topicIds || [])]));
      const filtered = union.filter((tid) => {
        const remAt = removed[tid];
        if (!remAt) return true;
        return (inc.updatedAt || "") > remAt && (inc.topicIds || []).includes(tid) && !(inc.removedTopicIds || {})[tid];
      });
      return { topicIds: filtered, removedTopicIds: removed };
    }

    for (const inc of safeSources) {
      if (purgedIds[inc.id] && (!inc.updatedAt || inc.updatedAt <= purgedIds[inc.id])) continue;
      const byId = sourceById.get(inc.id);
      const byHash = (!byId && inc.fileHash) ? sourceByHash.get(inc.fileHash) : null;
      const byUrl = (!byId && !byHash && inc.normalizedUrl) ? sourceByUrl.get(inc.normalizedUrl) : null;
      const existing = byId || byHash || byUrl;

      if (!existing) {
        sourceById.set(inc.id, inc);
        if (!inc.deletedAt && inc.normalizedUrl) sourceByUrl.set(inc.normalizedUrl, inc);
        if (!inc.deletedAt && inc.fileHash) sourceByHash.set(inc.fileHash, inc);
        added++;
        continue;
      }

      if (existing.id !== inc.id) {
        remappedSourceIds.set(inc.id, existing.id);
      }

      // D2: Unresolved conflict on this source -> never overwrite local
      if (pendingConflicts.has("sources::" + existing.id)) {
        recordOrUpdateConflict("sources", existing, { ...inc, id: existing.id });
        continue;
      }

      if (contentSignature(existing) === contentSignature(inc)) {
        unchanged++;
        continue;
      }

      const { topicIds, removedTopicIds } = mergeTopicIdsRespectingRemovals(existing, inc);
      const curChanged = !watermark || (existing.updatedAt || "") > watermark;
      const incChanged = !watermark || (inc.updatedAt || "") > watermark;

      if (curChanged && !incChanged) {
        unchanged++;
      } else if (!curChanged && incChanged) {
        const merged = { ...inc, id: existing.id, topicIds, removedTopicIds, status: topicIds.length > 0 ? "filed" : "inbox" };
        sourceById.set(existing.id, merged);
        updated++;
      } else {
        recordOrUpdateConflict("sources", existing, { ...inc, id: existing.id });
      }
    }
    for (const s of sourceById.values()) tx.objectStore("sources").put(s);

    const remapSourceId = (sid) => (sid && remappedSourceIds.has(sid) ? remappedSourceIds.get(sid) : sid);
    const remappedNotes = validated.notes.map((n) => ({ ...n, sourceId: remapSourceId(n.sourceId) }));
    const remappedQuestions = validated.questions.map((q) => ({ ...q, sourceId: remapSourceId(q.sourceId) }));
    const remappedFlashcards = validated.flashcards.map((f) => ({ ...f, sourceId: remapSourceId(f.sourceId) }));
    const remappedRelations = validated.relations.map((r) => ({
      ...r,
      fromId: r.fromType === "source" ? remapSourceId(r.fromId) : r.fromId,
      toId: r.toType === "source" ? remapSourceId(r.toId) : r.toId
    }));
    const remappedReview = validated.reviewItems.map((ri) => ({
      ...ri,
      targetId: ri.targetType === "sources" ? remapSourceId(ri.targetId) : ri.targetId
    }));

    mergeById("notes", liveNotes, remappedNotes);
    mergeById("glossary", liveGloss, validated.glossary);
    mergeById("relations", liveRels, remappedRelations);
    mergeById("reviewItems", curRev, remappedReview);
    mergeById("questions", liveQ, remappedQuestions);
    mergeById("flashcards", liveFc, remappedFlashcards);
    mergeById("sourceInventory", curInv, validated.sourceInventory);

    for (const [storeName, cur, inc] of [
      ["attempts", curAttempts, validated.attempts],
      ["sessions", curSessions, validated.sessions],
      ["reviewLog", curLog, validated.reviewLog]
    ]) {
      const ids = new Set(cur.map((r) => r.id));
      for (const item of inc) {
        if (!ids.has(item.id)) {
          tx.objectStore(storeName).put(item);
          ids.add(item.id);
        }
      }
    }

    // Attachments: deduplicate by sha256, fill in missing local blobs when full backup arrives, preserve metadata (D9)
    const curAttByHash = new Map(curAtts.filter((a) => a.sha256).map((a) => [a.sha256, a]));
    const curAttById = new Map(curAtts.map((a) => [a.id, a]));
    for (const { metaPart, blob } of decodedAttachments) {
      const existing = (metaPart.sha256 && curAttByHash.get(metaPart.sha256)) || curAttById.get(metaPart.id);
      if (existing) {
        if ((!existing.blob || existing.missingOnDevice) && blob) {
          tx.objectStore("attachments").put({ ...existing, ...metaPart, id: existing.id, blob, missingOnDevice: false });
        }
        continue;
      }
      if (blob) {
        const rec = { ...metaPart, blob, missingOnDevice: false };
        tx.objectStore("attachments").put(rec);
        if (rec.sha256) curAttByHash.set(rec.sha256, rec);
        curAttById.set(rec.id, rec);
      } else {
        const rec = { ...metaPart, blob: null, missingOnDevice: true };
        tx.objectStore("attachments").put(rec);
        if (rec.sha256) curAttByHash.set(rec.sha256, rec);
        curAttById.set(rec.id, rec);
        missingPdfs++;
      }
    }

    // D2: Only advance watermark when no pending conflicts exist for this device
    const nextWatermarks = { ...(meta.syncWatermarks || {}) };
    if (pendingConflicts.size === 0) {
      nextWatermarks[validated.deviceId] = now;
    }
    tx.objectStore("meta").put({ key: "syncWatermarks", value: nextWatermarks });
    tx.objectStore("meta").put({ key: "purgedIds", value: purgedIds });
    tx.objectStore("meta").put({ key: "lastRestoreAt", value: now });

    await txPromise(tx);
    return { mode: "merge", added, updated, unchanged, conflicts, missingPdfs };
  } catch (err) {
    try { tx.abort(); } catch {}
    throw err;
  }
}

// ---------- P2c / P3a / P3b CRUD helpers (field-preserving, atomic) ----------

export async function reorderTopics(orderedTopicIds) {
  const db = await ensureReady();
  const tx = db.transaction("topics", "readwrite");
  const store = tx.objectStore("topics");
  const now = new Date().toISOString();
  for (let i = 0; i < orderedTopicIds.length; i++) {
    const rec = await reqPromise(store.get(orderedTopicIds[i]));
    if (rec) store.put({ ...rec, order: i + 1, updatedAt: now });
  }
  await txPromise(tx);
}

export async function deleteGlossaryTerm(id) {
  const db = await ensureReady();
  const tx = db.transaction(["glossary", "meta"], "readwrite");
  tx.objectStore("glossary").delete(id);
  const metaRow = await reqPromise(tx.objectStore("meta").get("purgedIds"));
  const purgedIds = { ...(metaRow?.value || {}), [id]: new Date().toISOString() };
  tx.objectStore("meta").put({ key: "purgedIds", value: purgedIds });
  await txPromise(tx);
}

export async function saveRelation(patch) {
  const db = await ensureReady();
  const tx = db.transaction("relations", "readwrite");
  const store = tx.objectStore("relations");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("rel"),
    fromType: patch.fromType || existing?.fromType || "topic",
    fromId: patch.fromId || existing?.fromId || "",
    toType: patch.toType || existing?.toType || "topic",
    toId: patch.toId || existing?.toId || "",
    kind: patch.kind || existing?.kind || "related_topic",
    status: patch.status || existing?.status || "accepted",
    provenance: patch.provenance !== undefined ? patch.provenance : (existing?.provenance || "Added manually"),
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now,
    decidedAt: patch.decidedAt !== undefined ? patch.decidedAt : (existing?.decidedAt || now)
  };
  if (!record.fromId || !record.toId) throw new Error("Choose both From and To items.");
  if (record.fromType === record.toType && record.fromId === record.toId) {
    throw new Error("From and To cannot be the same item.");
  }
  store.put(record);
  await txPromise(tx);
  return record;
}

export async function deleteRelation(id) {
  const db = await ensureReady();
  const tx = db.transaction(["relations", "meta"], "readwrite");
  tx.objectStore("relations").delete(id);
  const metaRow = await reqPromise(tx.objectStore("meta").get("purgedIds"));
  const purgedIds = { ...(metaRow?.value || {}), [id]: new Date().toISOString() };
  tx.objectStore("meta").put({ key: "purgedIds", value: purgedIds });
  await txPromise(tx);
}

export async function saveFlashcard(patch) {
  const db = await ensureReady();
  const tx = db.transaction("flashcards", "readwrite");
  const store = tx.objectStore("flashcards");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const front = String(patch.front ?? existing?.front ?? "").trim();
  const back = String(patch.back ?? existing?.back ?? "").trim();
  if (!front || !back) throw new Error("Flashcard front and back are required.");
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("fc"),
    topicIds: Array.isArray(patch.topicIds) ? Array.from(new Set(patch.topicIds.filter(Boolean))) : (existing?.topicIds || []),
    front,
    back,
    sourceId: patch.sourceId !== undefined ? (patch.sourceId || null) : (existing?.sourceId ?? null),
    locatorId: patch.locatorId !== undefined ? (patch.locatorId || null) : (existing?.locatorId ?? null),
    origin: patch.origin || existing?.origin || "manual",
    sched: patch.sched || existing?.sched || { box: 1, dueAt: now, lastResult: null, lapses: 0 },
    deletedAt: patch.deletedAt !== undefined ? patch.deletedAt : (existing?.deletedAt ?? null),
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now
  };
  store.put(record);
  await txPromise(tx);
  return record;
}

export async function saveQuestion(patch) {
  const db = await ensureReady();
  const tx = db.transaction("questions", "readwrite");
  const store = tx.objectStore("questions");
  const existing = patch.id ? await reqPromise(store.get(patch.id)) : null;
  const prompt = String(patch.prompt ?? existing?.prompt ?? "").trim();
  if (!prompt) throw new Error("Question prompt is required.");
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...patch,
    id: existing?.id || patch.id || generateId("q"),
    topicIds: Array.isArray(patch.topicIds) ? Array.from(new Set(patch.topicIds.filter(Boolean))) : (existing?.topicIds || []),
    prompt,
    answerText: patch.answerText !== undefined ? String(patch.answerText || "").trim() : (existing?.answerText || ""),
    sourceId: patch.sourceId !== undefined ? (patch.sourceId || null) : (existing?.sourceId ?? null),
    locatorId: patch.locatorId !== undefined ? (patch.locatorId || null) : (existing?.locatorId ?? null),
    origin: patch.origin || existing?.origin || "manual",
    sched: patch.sched || existing?.sched || { box: 1, dueAt: now, lastResult: null, lapses: 0 },
    deletedAt: patch.deletedAt !== undefined ? patch.deletedAt : (existing?.deletedAt ?? null),
    createdAt: existing?.createdAt || patch.createdAt || now,
    updatedAt: now
  };
  store.put(record);
  await txPromise(tx);
  return record;
}

export async function recordAttempt(attempt) {
  const db = await ensureReady();
  const tx = db.transaction("attempts", "readwrite");
  const record = {
    id: attempt.id || generateId("attm"),
    sessionId: attempt.sessionId || null,
    itemType: attempt.itemType || "flashcard",
    itemId: attempt.itemId || "",
    topicIds: Array.isArray(attempt.topicIds) ? attempt.topicIds : [],
    result: attempt.result || "good",
    at: attempt.at || new Date().toISOString()
  };
  tx.objectStore("attempts").put(record);
  await txPromise(tx);
  return record;
}

export async function recordSession(session) {
  const db = await ensureReady();
  const tx = db.transaction("sessions", "readwrite");
  const record = {
    id: session.id || generateId("sess"),
    mode: session.mode || "self",
    topicIds: Array.isArray(session.topicIds) ? session.topicIds : [],
    startedAt: session.startedAt || new Date().toISOString(),
    endedAt: session.endedAt || new Date().toISOString(),
    itemCount: Number(session.itemCount) || 0,
    suggestionReason: session.suggestionReason || ""
  };
  tx.objectStore("sessions").put(record);
  await txPromise(tx);
  return record;
}

export async function emptyTrash() {
  const db = await ensureReady();
  const trashStores = ["sources", "notes", "topics", "questions", "flashcards"];
  const tx = db.transaction([...trashStores, "attachments", "meta"], "readwrite");
  const now = new Date().toISOString();
  const metaRow = await reqPromise(tx.objectStore("meta").get("purgedIds"));
  const purgedIds = { ...(metaRow?.value || {}) };
  let purgedCount = 0;

  for (const name of trashStores) {
    const store = tx.objectStore(name);
    const rows = await reqPromise(store.getAll());
    for (const r of rows) {
      if (r.deletedAt) {
        store.delete(r.id);
        purgedIds[r.id] = now;
        purgedCount++;
      }
    }
  }

  // Clean up unreferenced PDF attachments
  const remainingSources = await reqPromise(tx.objectStore("sources").getAll());
  const usedAttIds = new Set(remainingSources.map((s) => s.attachmentId).filter(Boolean));
  const allAtts = await reqPromise(tx.objectStore("attachments").getAll());
  for (const att of allAtts) {
    if (!usedAttIds.has(att.id)) tx.objectStore("attachments").delete(att.id);
  }

  tx.objectStore("meta").put({ key: "purgedIds", value: purgedIds });
  await txPromise(tx);
  return purgedCount;
}

export async function flagSourceStale(sourceId, staleReason, note = "") {
  const db = await ensureReady();
  const tx = db.transaction(["sources", "reviewItems", "reviewLog"], "readwrite");
  const src = await reqPromise(tx.objectStore("sources").get(sourceId));
  if (!src) throw new Error("Source not found.");
  const now = new Date().toISOString();
  const revItem = {
    id: generateId("rev"),
    kind: "stale_flag",
    targetType: "sources",
    targetId: sourceId,
    proposal: { staleState: staleReason || "possibly_changed", note: String(note || "").trim(), savedVersion: src.versionLabel || "unknown", lastCheckedAt: src.lastCheckedAt || null },
    provenance: "Flagged manually on " + now.slice(0, 10),
    status: "pending",
    createdAt: now,
    updatedAt: now
  };
  tx.objectStore("reviewItems").put(revItem);
  tx.objectStore("reviewLog").put({
    id: generateId("rlog"),
    reviewItemId: revItem.id,
    sourceId,
    action: "flagged_stale",
    summary: (staleReason || "possibly_changed") + (note ? ": " + note : ""),
    at: now
  });
  await txPromise(tx);
  return revItem;
}

export async function proposeSourceRemoval(sourceId, reason = "") {
  const db = await ensureReady();
  const tx = db.transaction(["sources", "reviewItems", "reviewLog"], "readwrite");
  const src = await reqPromise(tx.objectStore("sources").get(sourceId));
  if (!src) throw new Error("Source not found.");
  const now = new Date().toISOString();
  const revItem = {
    id: generateId("rev"),
    kind: "suggested_removal",
    targetType: "sources",
    targetId: sourceId,
    proposal: { reason: String(reason || "").trim() || "Suggested for removal" },
    provenance: "Proposed removal on " + now.slice(0, 10),
    status: "pending",
    createdAt: now,
    updatedAt: now
  };
  tx.objectStore("reviewItems").put(revItem);
  tx.objectStore("reviewLog").put({
    id: generateId("rlog"),
    reviewItemId: revItem.id,
    sourceId,
    action: "proposed_removal",
    summary: revItem.proposal.reason,
    at: now
  });
  await txPromise(tx);
  return revItem;
}

export async function resetDemoDatabase() {
  const wasDemo = isDemoMode();
  setDemoMode(true, { persist: wasDemo });
  const db = await openDB();
  const tx = db.transaction(ALL_STORES, "readwrite");
  try {
    for (const name of ALL_STORES) tx.objectStore(name).clear();
    const demo = buildDemoDataset();
    const now = new Date().toISOString();
    for (const t of demo.topics) tx.objectStore("topics").put(t);
    for (const s of demo.sources) tx.objectStore("sources").put(s);
    for (const n of demo.notes) tx.objectStore("notes").put(n);
    for (const a of demo.attachments) tx.objectStore("attachments").put(a);
    for (const g of demo.glossary) tx.objectStore("glossary").put(g);
    for (const r of demo.relations) tx.objectStore("relations").put(r);
    for (const fc of demo.flashcards) tx.objectStore("flashcards").put(fc);
    for (const q of demo.questions) tx.objectStore("questions").put(q);
    for (const at of demo.attempts) tx.objectStore("attempts").put(at);
    for (const se of demo.sessions) tx.objectStore("sessions").put(se);
    for (const ri of demo.reviewItems) tx.objectStore("reviewItems").put(ri);
    for (const rl of demo.reviewLog) tx.objectStore("reviewLog").put(rl);
    for (const inv of demo.sourceInventory) tx.objectStore("sourceInventory").put(inv);
    tx.objectStore("meta").put({ key: "initialized", value: true });
    tx.objectStore("meta").put({ key: "schemaVersion", value: DB_VERSION });
    tx.objectStore("meta").put({ key: "deviceId", value: "demo-device" });
    tx.objectStore("meta").put({ key: "isDemoDb", value: true });
    tx.objectStore("meta").put({ key: "syncWatermarks", value: {} });
    tx.objectStore("meta").put({ key: "purgedIds", value: {} });
    tx.objectStore("meta").put({
      key: "settings",
      value: { textSize: "default", focusMode: false, leitnerIntervals: [1, 3, 7, 16, 35], backupReminderDays: 7 }
    });
    tx.objectStore("meta").put({ key: "demoSeededAt", value: now });
    tx.objectStore("meta").put({ key: "demoDatasetVersion", value: DEMO_DATASET_VERSION });
    await txPromise(tx);
  } catch (err) {
    try { tx.abort(); } catch {}
    throw err;
  }
  if (!wasDemo) setDemoMode(false, { persist: false });
}

export async function removeLegacySampleItems() {
  if (isDemoMode()) throw new Error("Switch off Demo mode before modifying your real library.");
  const data = await getAllData({ includeAttachmentBlobs: false });
  const sampleSourceIds = new Set(data.sources.filter((s) => s.origin === "sample").map((s) => s.id));
  if (sampleSourceIds.size === 0) return { removedSources: 0 };
  const db = await ensureReady();
  return await new Promise((resolve, reject) => {
    const tx = db.transaction(["sources", "notes", "meta"], "readwrite");
    for (const sid of sampleSourceIds) tx.objectStore("sources").delete(sid);
    for (const n of data.notes) {
      if (n.sourceId && sampleSourceIds.has(n.sourceId)) tx.objectStore("notes").delete(n.id);
    }
    tx.objectStore("meta").put({ key: "sampleDataLoaded", value: false });
    tx.oncomplete = () => resolve({ removedSources: sampleSourceIds.size });
    tx.onerror = () => reject(tx.error || new Error("Failed to remove legacy sample items"));
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}
