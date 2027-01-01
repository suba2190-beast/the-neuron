// Local-first IndexedDB storage for The Neuron (schema v1).
// All data stays on this device. Zero external calls.

import { buildStarterTopics, buildSampleDataset } from "./sample-data.js";

const DB_NAME = "hari-gp-second-brain-v1";
const DB_VERSION = 1;
export const BACKUP_SCHEMA = "hari-gp-second-brain";
export const BACKUP_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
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
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txPromise(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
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
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    u.hostname = u.hostname.toLowerCase();
    let out = u.toString();
    if (out.endsWith("/") && u.pathname === "/" && !u.search && !u.hash) {
      out = out.slice(0, -1);
    }
    return out;
  } catch {
    return "";
  }
}

export function isValidHttpUrl(raw) {
  return Boolean(normalizeUrl(raw));
}

export function deriveTitleFromUrl(raw) {
  try {
    const u = new URL(raw.trim());
    const host = u.hostname.replace(/^www\./i, "");
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length > 0) {
      const last = decodeURIComponent(parts[parts.length - 1])
        .replace(/[-_]+/g, " ")
        .replace(/\.(html?|php|aspx?)$/i, "")
        .trim();
      if (last.length >= 3) {
        return last.charAt(0).toUpperCase() + last.slice(1) + " — " + host;
      }
    }
    return host;
  } catch {
    return "Saved link";
  }
}

export async function getAllData() {
  const db = await openDB();
  const tx = db.transaction(["topics", "sources", "notes", "meta"], "readonly");
  const [topics, sources, notes, metaRows] = await Promise.all([
    reqPromise(tx.objectStore("topics").getAll()),
    reqPromise(tx.objectStore("sources").getAll()),
    reqPromise(tx.objectStore("notes").getAll()),
    reqPromise(tx.objectStore("meta").getAll())
  ]);
  const meta = {};
  for (const row of metaRows) meta[row.key] = row.value;
  return { topics, sources, notes, meta };
}

export async function ensureInitialized() {
  const data = await getAllData();
  if (!data.meta.initialized && data.topics.length === 0) {
    const now = new Date().toISOString();
    const starters = buildStarterTopics(now);
    const db = await openDB();
    const tx = db.transaction(["topics", "meta"], "readwrite");
    const topicStore = tx.objectStore("topics");
    for (const t of starters) topicStore.put(t);
    tx.objectStore("meta").put({ key: "initialized", value: true });
    tx.objectStore("meta").put({ key: "schemaVersion", value: BACKUP_VERSION });
    await txPromise(tx);
    return getAllData();
  }
  return data;
}

export async function setMeta(key, value) {
  const db = await openDB();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put({ key, value });
  await txPromise(tx);
}

export async function saveTopic(topic) {
  const db = await openDB();
  const now = new Date().toISOString();
  const record = {
    id: topic.id || generateId("topic"),
    name: String(topic.name || "").trim(),
    parentId: topic.parentId || null,
    order: typeof topic.order === "number" ? topic.order : 99,
    description: String(topic.description || "").trim(),
    createdAt: topic.createdAt || now,
    updatedAt: now
  };
  if (!record.name) throw new Error("Topic name is required.");
  const tx = db.transaction("topics", "readwrite");
  tx.objectStore("topics").put(record);
  await txPromise(tx);
  return record;
}

export async function deleteTopic(topicId) {
  const db = await openDB();
  const { topics, sources, notes } = await getAllData();
  const tx = db.transaction(["topics", "sources", "notes"], "readwrite");
  const topicStore = tx.objectStore("topics");
  const sourceStore = tx.objectStore("sources");
  const noteStore = tx.objectStore("notes");

  topicStore.delete(topicId);
  // Promote any direct children to top-level so nothing is orphaned
  for (const t of topics) {
    if (t.parentId === topicId) {
      topicStore.put({ ...t, parentId: null, updatedAt: new Date().toISOString() });
    }
  }
  // Remove topicId from sources; move to inbox if no topics remain
  for (const s of sources) {
    if (Array.isArray(s.topicIds) && s.topicIds.includes(topicId)) {
      const nextTopics = s.topicIds.filter((id) => id !== topicId);
      sourceStore.put({
        ...s,
        topicIds: nextTopics,
        status: nextTopics.length > 0 ? "filed" : "inbox",
        updatedAt: new Date().toISOString()
      });
    }
  }
  // Detach topicId from notes
  for (const n of notes) {
    if (n.topicId === topicId) {
      if (n.sourceId) {
        noteStore.put({ ...n, topicId: null, updatedAt: new Date().toISOString() });
      } else {
        noteStore.delete(n.id);
      }
    }
  }
  await txPromise(tx);
}

export async function saveSource(source) {
  const norm = normalizeUrl(source.url);
  if (!norm) throw new Error("Please enter a valid http:// or https:// URL.");
  const now = new Date().toISOString();
  const topicIds = Array.isArray(source.topicIds)
    ? Array.from(new Set(source.topicIds.filter(Boolean)))
    : [];
  const record = {
    id: source.id || generateId("src"),
    type: "link",
    title: String(source.title || "").trim() || deriveTitleFromUrl(source.url),
    url: source.url.trim(),
    normalizedUrl: norm,
    publisher: String(source.publisher || "").trim() || extractPublisher(source.url),
    jurisdiction: source.jurisdiction || "AU",
    publicationDate: source.publicationDate || "unknown",
    accessStatus: source.accessStatus || "public",
    topicIds,
    status: topicIds.length > 0 ? "filed" : "inbox",
    readingState: source.readingState === "reviewed" ? "reviewed" : "unread",
    createdAt: source.createdAt || now,
    updatedAt: now,
    lastOpenedAt: source.lastOpenedAt || null
  };
  const db = await openDB();
  const tx = db.transaction("sources", "readwrite");
  tx.objectStore("sources").put(record);
  await txPromise(tx);
  return record;
}

export function extractPublisher(rawUrl) {
  try {
    return new URL(rawUrl.trim()).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

export async function deleteSource(sourceId) {
  const db = await openDB();
  const { notes } = await getAllData();
  const tx = db.transaction(["sources", "notes"], "readwrite");
  tx.objectStore("sources").delete(sourceId);
  for (const n of notes) {
    if (n.sourceId === sourceId) tx.objectStore("notes").delete(n.id);
  }
  await txPromise(tx);
}

export async function saveNote(note) {
  const text = String(note.text || "").trim();
  if (!text) throw new Error("Note text cannot be empty.");
  const now = new Date().toISOString();
  const record = {
    id: note.id || generateId("note"),
    sourceId: note.sourceId || null,
    topicId: note.topicId || null,
    kind: note.kind === "pearl" ? "pearl" : "note",
    text,
    createdAt: note.createdAt || now,
    updatedAt: now
  };
  const db = await openDB();
  const tx = db.transaction("notes", "readwrite");
  tx.objectStore("notes").put(record);
  await txPromise(tx);
  return record;
}

export async function deleteNote(noteId) {
  const db = await openDB();
  const tx = db.transaction("notes", "readwrite");
  tx.objectStore("notes").delete(noteId);
  await txPromise(tx);
}

export async function loadSampleLibrary() {
  const { topics, sources, notes } = buildSampleDataset();
  const db = await openDB();
  const tx = db.transaction(["topics", "sources", "notes", "meta"], "readwrite");
  for (const t of topics) tx.objectStore("topics").put(t);
  for (const s of sources) tx.objectStore("sources").put(s);
  for (const n of notes) tx.objectStore("notes").put(n);
  tx.objectStore("meta").put({ key: "initialized", value: true });
  tx.objectStore("meta").put({ key: "sampleDataLoaded", value: true });
  await txPromise(tx);
  return getAllData();
}

export async function clearAllData({ keepStarterTopics = true } = {}) {
  const db = await openDB();
  const tx = db.transaction(["topics", "sources", "notes", "meta"], "readwrite");
  tx.objectStore("topics").clear();
  tx.objectStore("sources").clear();
  tx.objectStore("notes").clear();
  tx.objectStore("meta").clear();
  if (keepStarterTopics) {
    const now = new Date().toISOString();
    for (const t of buildStarterTopics(now)) tx.objectStore("topics").put(t);
  }
  tx.objectStore("meta").put({ key: "initialized", value: true });
  tx.objectStore("meta").put({ key: "schemaVersion", value: BACKUP_VERSION });
  tx.objectStore("meta").put({ key: "sampleDataLoaded", value: false });
  await txPromise(tx);
  return getAllData();
}

export async function buildBackupPayload() {
  const { topics, sources, notes } = await getAllData();
  const now = new Date().toISOString();
  await setMeta("lastBackupAt", now);
  return {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    exportedAt: now,
    deviceNote: "Local-first backup from The Neuron. Keep this file safe; transfer manually between phone and PC.",
    topics,
    sources,
    notes
  };
}

export function validateBackupPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Backup file must be a JSON object." };
  }
  if (raw.schema !== BACKUP_SCHEMA) {
    return { ok: false, error: "Unrecognised backup format (expected schema '" + BACKUP_SCHEMA + "')." };
  }
  if (raw.version !== BACKUP_VERSION) {
    return { ok: false, error: "Unsupported backup version: " + String(raw.version) };
  }
  if (!Array.isArray(raw.topics) || !Array.isArray(raw.sources) || !Array.isArray(raw.notes)) {
    return { ok: false, error: "Backup is missing topics, sources, or notes arrays." };
  }

  const topics = [];
  for (const t of raw.topics) {
    if (!t || typeof t.id !== "string" || typeof t.name !== "string" || !t.name.trim()) {
      return { ok: false, error: "Backup contains an invalid topic record." };
    }
    topics.push({
      id: t.id,
      name: t.name.trim(),
      parentId: typeof t.parentId === "string" ? t.parentId : null,
      order: typeof t.order === "number" ? t.order : 99,
      description: typeof t.description === "string" ? t.description : "",
      createdAt: typeof t.createdAt === "string" ? t.createdAt : new Date().toISOString(),
      updatedAt: typeof t.updatedAt === "string" ? t.updatedAt : new Date().toISOString()
    });
  }

  const sources = [];
  for (const s of raw.sources) {
    if (!s || typeof s.id !== "string" || typeof s.url !== "string" || !isValidHttpUrl(s.url)) {
      return { ok: false, error: "Backup contains a source with an invalid or unsafe URL." };
    }
    const topicIds = Array.isArray(s.topicIds) ? s.topicIds.filter((id) => typeof id === "string") : [];
    sources.push({
      id: s.id,
      type: "link",
      title: typeof s.title === "string" && s.title.trim() ? s.title.trim() : deriveTitleFromUrl(s.url),
      url: s.url.trim(),
      normalizedUrl: normalizeUrl(s.url),
      publisher: typeof s.publisher === "string" ? s.publisher : extractPublisher(s.url),
      jurisdiction: typeof s.jurisdiction === "string" ? s.jurisdiction : "AU",
      publicationDate: typeof s.publicationDate === "string" ? s.publicationDate : "unknown",
      accessStatus: ["public", "login_required", "subscription", "unknown"].includes(s.accessStatus) ? s.accessStatus : "public",
      topicIds,
      status: topicIds.length > 0 ? "filed" : "inbox",
      readingState: s.readingState === "reviewed" ? "reviewed" : "unread",
      createdAt: typeof s.createdAt === "string" ? s.createdAt : new Date().toISOString(),
      updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : new Date().toISOString(),
      lastOpenedAt: typeof s.lastOpenedAt === "string" ? s.lastOpenedAt : null
    });
  }

  const notes = [];
  for (const n of raw.notes) {
    if (!n || typeof n.id !== "string" || typeof n.text !== "string") {
      return { ok: false, error: "Backup contains an invalid note record." };
    }
    notes.push({
      id: n.id,
      sourceId: typeof n.sourceId === "string" ? n.sourceId : null,
      topicId: typeof n.topicId === "string" ? n.topicId : null,
      kind: n.kind === "pearl" ? "pearl" : "note",
      text: n.text,
      createdAt: typeof n.createdAt === "string" ? n.createdAt : new Date().toISOString(),
      updatedAt: typeof n.updatedAt === "string" ? n.updatedAt : new Date().toISOString()
    });
  }

  return {
    ok: true,
    data: {
      exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : null,
      topics,
      sources,
      notes
    }
  };
}

export async function restoreBackup(validatedData, mode = "replace") {
  const db = await openDB();
  if (mode === "replace") {
    const tx = db.transaction(["topics", "sources", "notes", "meta"], "readwrite");
    tx.objectStore("topics").clear();
    tx.objectStore("sources").clear();
    tx.objectStore("notes").clear();
    for (const t of validatedData.topics) tx.objectStore("topics").put(t);
    for (const s of validatedData.sources) tx.objectStore("sources").put(s);
    for (const n of validatedData.notes) tx.objectStore("notes").put(n);
    tx.objectStore("meta").put({ key: "initialized", value: true });
    tx.objectStore("meta").put({ key: "schemaVersion", value: BACKUP_VERSION });
    tx.objectStore("meta").put({ key: "lastRestoreAt", value: new Date().toISOString() });
    await txPromise(tx);
    return getAllData();
  }

  // Merge mode: keep newer updatedAt per ID, and deduplicate sources by normalizedUrl
  const existing = await getAllData();
  const topicById = new Map(existing.topics.map((t) => [t.id, t]));
  for (const t of validatedData.topics) {
    const cur = topicById.get(t.id);
    if (!cur || (t.updatedAt || "") >= (cur.updatedAt || "")) {
      topicById.set(t.id, t);
    }
  }

  const sourceById = new Map(existing.sources.map((s) => [s.id, s]));
  const sourceByUrl = new Map(existing.sources.map((s) => [s.normalizedUrl, s]));
  for (const s of validatedData.sources) {
    const byId = sourceById.get(s.id);
    const byUrl = sourceByUrl.get(s.normalizedUrl);
    if (byId) {
      const mergedTopics = Array.from(new Set([...(byId.topicIds || []), ...(s.topicIds || [])]));
      const newer = (s.updatedAt || "") >= (byId.updatedAt || "") ? s : byId;
      sourceById.set(s.id, { ...newer, topicIds: mergedTopics, status: mergedTopics.length > 0 ? "filed" : "inbox" });
    } else if (byUrl) {
      const mergedTopics = Array.from(new Set([...(byUrl.topicIds || []), ...(s.topicIds || [])]));
      sourceById.set(byUrl.id, { ...byUrl, topicIds: mergedTopics, status: mergedTopics.length > 0 ? "filed" : "inbox" });
    } else {
      sourceById.set(s.id, s);
      sourceByUrl.set(s.normalizedUrl, s);
    }
  }

  const noteById = new Map(existing.notes.map((n) => [n.id, n]));
  for (const n of validatedData.notes) {
    const cur = noteById.get(n.id);
    if (!cur || (n.updatedAt || "") >= (cur.updatedAt || "")) {
      noteById.set(n.id, n);
    }
  }

  const tx = db.transaction(["topics", "sources", "notes", "meta"], "readwrite");
  for (const t of topicById.values()) tx.objectStore("topics").put(t);
  for (const s of sourceById.values()) tx.objectStore("sources").put(s);
  for (const n of noteById.values()) tx.objectStore("notes").put(n);
  tx.objectStore("meta").put({ key: "initialized", value: true });
  tx.objectStore("meta").put({ key: "lastRestoreAt", value: new Date().toISOString() });
  await txPromise(tx);
  return getAllData();
}
