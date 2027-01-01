// The Neuron — Phase 1 Monday Slice
// Local-first PWA: zero external/paid calls, AI off, IndexedDB + JSON backup/restore.

import {
  ensureInitialized,
  getAllData,
  saveTopic,
  deleteTopic,
  saveSource,
  deleteSource,
  saveNote,
  deleteNote,
  loadSampleLibrary,
  clearAllData,
  buildBackupPayload,
  validateBackupPayload,
  restoreBackup,
  normalizeUrl,
  isValidHttpUrl
} from "./db.js";
import {
  escapeHtml,
  highlightMatches,
  runSearch,
  parseShareTargetParams
} from "./search.js";

const state = {
  topics: [],
  sources: [],
  notes: [],
  meta: {},
  view: "home", // home | inbox | library | topic | source | search | backup
  activeTopicId: null,
  activeSourceId: null,
  inboxFilter: "all", // all | unread | reviewed
  searchQuery: "",
  previousView: "home"
};

const $main = document.getElementById("main-content");
const $sidebarTopics = document.getElementById("sidebar-topics");
const $sidebarInboxCount = document.getElementById("sidebar-inbox-count");
const $mobileInboxCount = document.getElementById("mobile-inbox-count");
const $searchInput = document.getElementById("global-search");
const $searchClear = document.getElementById("search-clear-btn");
const $modalBackdrop = document.getElementById("modal-backdrop");
const $modalCard = document.getElementById("modal-card");
const $toast = document.getElementById("toast");

let toastTimer = null;

function showToast(msg) {
  $toast.textContent = msg;
  $toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.add("hidden"), 3200);
}

function formatDate(iso) {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString("en-AU", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
}

function accessLabel(status) {
  if (status === "login_required") return "Login required";
  if (status === "subscription") return "Subscription";
  if (status === "unknown") return "Access unknown";
  return "Public";
}

function getTopicById(id) {
  return state.topics.find((t) => t.id === id) || null;
}

function getSourceById(id) {
  return state.sources.find((s) => s.id === id) || null;
}

function getInboxSources() {
  return state.sources
    .filter((s) => s.status === "inbox" || !s.topicIds || s.topicIds.length === 0)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
}

function getSourcesForTopic(topicId, includeChildren = false) {
  const ids = new Set([topicId]);
  if (includeChildren) {
    for (const t of state.topics) {
      if (t.parentId === topicId) ids.add(t.id);
    }
  }
  return state.sources
    .filter((s) => Array.isArray(s.topicIds) && s.topicIds.some((id) => ids.has(id)))
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

function getSortedTopics() {
  return [...state.topics].sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name));
}

function getHierarchicalTopics() {
  const sorted = getSortedTopics();
  const parents = sorted.filter((t) => !t.parentId);
  const out = [];
  for (const p of parents) {
    out.push(p);
    for (const c of sorted.filter((x) => x.parentId === p.id)) {
      out.push(c);
    }
  }
  const seen = new Set(out.map((t) => t.id));
  for (const t of sorted) {
    if (!seen.has(t.id)) out.push(t);
  }
  return out;
}

function topicOptionsHtml(selectedId = "") {
  const sorted = getSortedTopics();
  const parents = sorted.filter((t) => !t.parentId);
  let html = "";
  for (const p of parents) {
    html += `<option value="${escapeHtml(p.id)}" ${selectedId === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`;
    const children = sorted.filter((c) => c.parentId === p.id);
    for (const c of children) {
      html += `<option value="${escapeHtml(c.id)}" ${selectedId === c.id ? "selected" : ""}>&nbsp;&nbsp;↳ ${escapeHtml(c.name)}</option>`;
    }
  }
  return html;
}

async function refreshData() {
  const data = await getAllData();
  state.topics = data.topics;
  state.sources = data.sources;
  state.notes = data.notes;
  state.meta = data.meta;
  renderChrome();
  renderMain();
}

function navigate(view, opts = {}) {
  if (view !== "search" && state.view !== view) {
    state.previousView = state.view;
  }
  state.view = view;
  if (opts.topicId !== undefined) state.activeTopicId = opts.topicId;
  if (opts.sourceId !== undefined) state.activeSourceId = opts.sourceId;
  if (view !== "search" && !opts.keepSearch) {
    state.searchQuery = "";
    $searchInput.value = "";
    $searchClear.classList.add("hidden");
  }
  renderChrome();
  renderMain();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderChrome() {
  const inboxCount = getInboxSources().length;
  $sidebarInboxCount.textContent = String(inboxCount);
  $mobileInboxCount.textContent = String(inboxCount);

  document.querySelectorAll("[data-nav]").forEach((btn) => {
    const target = btn.getAttribute("data-nav");
    const isActive =
      state.view === target ||
      (target === "library" && state.view === "topic");
    btn.classList.toggle("active", isActive);
  });

  // Render book-style sidebar topics
  const sorted = getSortedTopics();
  const parents = sorted.filter((t) => !t.parentId);
  let html = "";
  for (const p of parents) {
    const pCount = getSourcesForTopic(p.id, true).length;
    const pActive = state.view === "topic" && state.activeTopicId === p.id;
    html += `<button type="button" class="tree-topic-btn ${pActive ? "active" : ""}" data-open-topic="${escapeHtml(p.id)}" role="treeitem">
      <span>${escapeHtml(p.name)}</span>
      <span class="tree-count">${pCount}</span>
    </button>`;
    const children = sorted.filter((c) => c.parentId === p.id);
    for (const c of children) {
      const cCount = getSourcesForTopic(c.id, false).length;
      const cActive = state.view === "topic" && state.activeTopicId === c.id;
      html += `<button type="button" class="tree-topic-btn tree-subtopic ${cActive ? "active" : ""}" data-open-topic="${escapeHtml(c.id)}" role="treeitem">
        <span>↳ ${escapeHtml(c.name)}</span>
        <span class="tree-count">${cCount}</span>
      </button>`;
    }
  }
  $sidebarTopics.innerHTML = html || `<p class="muted">No topics yet.</p>`;
}

function renderMain() {
  switch (state.view) {
    case "home":
      renderHome();
      break;
    case "inbox":
      renderInbox();
      break;
    case "library":
      renderLibrary();
      break;
    case "topic":
      renderTopicDetail();
      break;
    case "source":
      renderSourceDetail();
      break;
    case "search":
      renderSearchResults();
      break;
    case "backup":
      renderBackup();
      break;
    default:
      renderHome();
  }
}

function renderSourceCard(source, { showFileControl = false, highlightQuery = "" } = {}) {
  const noteCount = state.notes.filter((n) => n.sourceId === source.id).length;
  const titleHtml = highlightQuery
    ? highlightMatches(source.title, highlightQuery)
    : escapeHtml(source.title);
  const urlHtml = highlightQuery
    ? highlightMatches(source.url, highlightQuery)
    : escapeHtml(source.url);

  const topicBadges = (source.topicIds || [])
    .map((tid) => {
      const t = getTopicById(tid);
      if (!t) return "";
      return `<button type="button" class="badge badge-topic" data-open-topic="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>`;
    })
    .join("");

  const accessBadge =
    source.accessStatus === "login_required" || source.accessStatus === "subscription"
      ? `<span class="badge badge-warning">${escapeHtml(accessLabel(source.accessStatus))}</span>`
      : "";

  const readBadge =
    source.readingState === "reviewed"
      ? `<span class="badge badge-success">Reviewed</span>`
      : `<span class="badge">Unread</span>`;

  const fileHtml = showFileControl
    ? `<div class="actions-row" style="margin-top:4px;">
        <label class="sr-only" for="file-select-${escapeHtml(source.id)}">Choose topic</label>
        <select id="file-select-${escapeHtml(source.id)}" class="select" style="width:auto;min-width:190px;padding:6px 10px;">
          <option value="">Choose a topic…</option>
          ${topicOptionsHtml()}
        </select>
        <button type="button" class="btn btn-primary btn-sm" data-quick-file="${escapeHtml(source.id)}">File to topic</button>
      </div>`
    : "";

  return `
    <article class="source-card" data-source-id="${escapeHtml(source.id)}">
      <div class="source-header">
        <div>
          <button type="button" class="source-title-btn" data-open-source="${escapeHtml(source.id)}">${titleHtml}</button>
          <div class="source-url">${urlHtml}</div>
        </div>
      </div>
      <div class="badges-row">
        ${topicBadges || `<span class="badge badge-info">Inbox (unfiled)</span>`}
        ${accessBadge}
        ${readBadge}
        <span class="badge">${noteCount} ${noteCount === 1 ? "note" : "notes"}</span>
      </div>
      ${fileHtml}
      <div class="actions-row">
        <a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary" data-mark-opened="${escapeHtml(source.id)}">Open original ↗</a>
        <button type="button" class="btn btn-sm" data-open-source="${escapeHtml(source.id)}">Notes &amp; details</button>
        <button type="button" class="btn btn-sm" data-toggle-read="${escapeHtml(source.id)}">${source.readingState === "reviewed" ? "Mark unread" : "Mark reviewed"}</button>
      </div>
    </article>
  `;
}

function renderHome() {
  const inboxCount = getInboxSources().length;
  const filedCount = state.sources.length - inboxCount;
  const lastBackup = state.meta.lastBackupAt ? formatDate(state.meta.lastBackupAt) : "Not backed up yet";
  const recent = [...state.sources]
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
    .slice(0, 6);

  const emptyCallout =
    state.sources.length === 0
      ? `<div class="card">
          <h2>Welcome to The Neuron</h2>
          <p class="muted">Everything you save stays in this browser on this device. No cloud account, no recurring cost, and AI is off.</p>
          <div class="actions-row">
            <button type="button" class="btn btn-primary" id="home-first-save-btn">+ Save your first link</button>
            <button type="button" class="btn" id="home-load-sample-btn">Load sample library (demo data)</button>
          </div>
        </div>`
      : "";

  $main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Home</h1>
        <p class="muted">Find a saved guideline in seconds, or save a link for later.</p>
      </div>
    </div>

    <div class="card">
      <h2>Quick save a link</h2>
      <form id="quick-save-form" class="quick-capture-form">
        <label for="quick-url" class="sr-only">Link URL</label>
        <input id="quick-url" type="url" placeholder="Paste a link (https://…)" required>
        <button type="submit" class="btn btn-primary">Save to Inbox</button>
        <button type="button" class="btn" id="quick-more-btn">Add with title &amp; note</button>
      </form>
    </div>

    <div class="stats-grid">
      <button type="button" class="stat-card" data-nav="inbox">
        <div class="stat-value">${inboxCount}</div>
        <div class="stat-label">Inbox (unfiled)</div>
      </button>
      <button type="button" class="stat-card" data-nav="library">
        <div class="stat-value">${filedCount}</div>
        <div class="stat-label">Filed sources</div>
      </button>
      <button type="button" class="stat-card" data-nav="library">
        <div class="stat-value">${state.topics.length}</div>
        <div class="stat-label">Topics</div>
      </button>
      <button type="button" class="stat-card" data-nav="backup">
        <div class="stat-value" style="font-size:1rem;padding-top:4px;">${escapeHtml(lastBackup)}</div>
        <div class="stat-label">Last backup (local only)</div>
      </button>
    </div>

    ${emptyCallout}

    ${recent.length > 0 ? `
      <section aria-label="Recently saved">
        <h2>Recently saved</h2>
        ${recent.map((s) => renderSourceCard(s)).join("")}
      </section>
    ` : ""}
  `;

  document.getElementById("quick-save-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const urlInput = document.getElementById("quick-url");
    const rawUrl = urlInput.value.trim();
    if (!isValidHttpUrl(rawUrl)) {
      showToast("Please paste a valid http:// or https:// link.");
      return;
    }
    const dup = state.sources.find((s) => s.normalizedUrl === normalizeUrl(rawUrl));
    if (dup) {
      openSaveModal({ url: rawUrl, duplicateSource: dup });
      return;
    }
    await saveSource({ url: rawUrl, topicIds: [] });
    urlInput.value = "";
    showToast("Saved to Inbox.");
    await refreshData();
  });

  document.getElementById("quick-more-btn")?.addEventListener("click", () => {
    const rawUrl = document.getElementById("quick-url")?.value.trim() || "";
    openSaveModal({ url: rawUrl });
  });

  document.getElementById("home-first-save-btn")?.addEventListener("click", () => openSaveModal());
  document.getElementById("home-load-sample-btn")?.addEventListener("click", async () => {
    await loadSampleLibrary();
    showToast("Loaded sample library.");
    await refreshData();
  });
}

function renderInbox() {
  const allInbox = getInboxSources();
  const filtered = allInbox.filter((s) => {
    if (state.inboxFilter === "unread") return s.readingState !== "reviewed";
    if (state.inboxFilter === "reviewed") return s.readingState === "reviewed";
    return true;
  });

  $main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Inbox (${allInbox.length})</h1>
        <p class="muted">Links saved for later. File them under a topic when you are ready.</p>
      </div>
      <button type="button" class="btn btn-primary" id="inbox-save-btn">+ Save link</button>
    </div>

    <div class="tabs-row" role="tablist" aria-label="Filter inbox">
      <button type="button" class="tab-btn ${state.inboxFilter === "all" ? "active" : ""}" data-inbox-filter="all">All (${allInbox.length})</button>
      <button type="button" class="tab-btn ${state.inboxFilter === "unread" ? "active" : ""}" data-inbox-filter="unread">Unread (${allInbox.filter((s) => s.readingState !== "reviewed").length})</button>
      <button type="button" class="tab-btn ${state.inboxFilter === "reviewed" ? "active" : ""}" data-inbox-filter="reviewed">Reviewed (${allInbox.filter((s) => s.readingState === "reviewed").length})</button>
    </div>

    ${filtered.length === 0
      ? `<div class="card">
          <h2>Inbox is clear</h2>
          <p class="muted">Save any link without choosing a topic and it will wait for you here.</p>
        </div>`
      : filtered.map((s) => renderSourceCard(s, { showFileControl: true })).join("")
    }
  `;

  document.getElementById("inbox-save-btn")?.addEventListener("click", () => openSaveModal());
  document.querySelectorAll("[data-inbox-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.inboxFilter = btn.getAttribute("data-inbox-filter");
      renderInbox();
    });
  });
}

function renderLibrary() {
  const sorted = getSortedTopics();
  const parents = sorted.filter((t) => !t.parentId);

  const chaptersHtml = parents
    .map((p) => {
      const children = sorted.filter((c) => c.parentId === p.id);
      const totalCount = getSourcesForTopic(p.id, true).length;
      const directCount = getSourcesForTopic(p.id, false).length;

      return `
        <section class="chapter-card" aria-label="${escapeHtml(p.name)}">
          <div class="chapter-header">
            <div>
              <button type="button" class="chapter-title-btn" data-open-topic="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>
              <span class="badge" style="margin-left:8px;">${totalCount} ${totalCount === 1 ? "source" : "sources"}</span>
              ${p.description ? `<div class="muted" style="margin-top:2px;">${escapeHtml(p.description)}</div>` : ""}
            </div>
            <div class="actions-row">
              <button type="button" class="btn btn-sm" data-add-subtopic="${escapeHtml(p.id)}">+ Subtopic</button>
              <button type="button" class="btn btn-sm" data-rename-topic="${escapeHtml(p.id)}">Rename</button>
              <button type="button" class="btn btn-sm" data-open-topic="${escapeHtml(p.id)}">Open</button>
            </div>
          </div>
          ${children.length > 0 ? `
            <ul class="subtopic-list">
              ${children.map((c) => {
                const cCount = getSourcesForTopic(c.id, false).length;
                return `
                  <li class="subtopic-row">
                    <div>
                      <button type="button" class="source-title-btn" data-open-topic="${escapeHtml(c.id)}">↳ ${escapeHtml(c.name)}</button>
                      <span class="badge" style="margin-left:6px;">${cCount}</span>
                      ${c.description ? `<div class="muted">${escapeHtml(c.description)}</div>` : ""}
                    </div>
                    <div class="actions-row">
                      <button type="button" class="btn btn-sm" data-rename-topic="${escapeHtml(c.id)}">Rename</button>
                      <button type="button" class="btn btn-sm" data-open-topic="${escapeHtml(c.id)}">Open</button>
                    </div>
                  </li>
                `;
              }).join("")}
            </ul>
          ` : `<div style="padding:10px 16px;" class="muted">No subtopics yet.</div>`}
        </section>
      `;
    })
    .join("");

  $main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Library (Contents)</h1>
        <p class="muted">Book-style chapters and subtopics. One source can be filed under multiple topics.</p>
      </div>
      <div class="actions-row">
        <button type="button" class="btn btn-primary" id="library-add-chapter-btn">+ New chapter</button>
      </div>
    </div>
    ${chaptersHtml || `<div class="card"><p class="muted">No topics yet. Add your first chapter above.</p></div>`}
  `;

  document.getElementById("library-add-chapter-btn")?.addEventListener("click", () => openTopicModal());
}

function renderTopicDetail() {
  const topic = getTopicById(state.activeTopicId);
  if (!topic) {
    navigate("library");
    return;
  }
  const parent = topic.parentId ? getTopicById(topic.parentId) : null;
  const subtopics = getSortedTopics().filter((t) => t.parentId === topic.id);
  const sources = getSourcesForTopic(topic.id, subtopics.length > 0);
  const topicNotes = state.notes
    .filter((n) => n.topicId === topic.id && !n.sourceId)
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

  $main.innerHTML = `
    <div class="breadcrumb">
      <button type="button" data-nav="library">Library</button>
      ${parent ? `<span>/</span><button type="button" data-open-topic="${escapeHtml(parent.id)}">${escapeHtml(parent.name)}</button>` : ""}
      <span>/</span>
      <span>${escapeHtml(topic.name)}</span>
    </div>

    <div class="page-header">
      <div>
        <h1>${escapeHtml(topic.name)}</h1>
        ${topic.description ? `<p class="muted">${escapeHtml(topic.description)}</p>` : ""}
      </div>
      <div class="actions-row">
        <button type="button" class="btn btn-primary" id="topic-save-link-btn">+ Save link here</button>
        <button type="button" class="btn" data-rename-topic="${escapeHtml(topic.id)}">Rename</button>
        <button type="button" class="btn" data-delete-topic="${escapeHtml(topic.id)}">Delete topic</button>
      </div>
    </div>

    ${subtopics.length > 0 ? `
      <div class="card card-subtle">
        <h3>Subtopics</h3>
        <div class="badges-row" style="margin-top:6px;">
          ${subtopics.map((c) => `<button type="button" class="badge badge-topic" data-open-topic="${escapeHtml(c.id)}">${escapeHtml(c.name)} (${getSourcesForTopic(c.id, false).length})</button>`).join("")}
        </div>
      </div>
    ` : ""}

    <section aria-label="Saved sources">
      <h2>Saved sources (${sources.length})</h2>
      ${sources.length === 0
        ? `<div class="card"><p class="muted">No sources filed under this topic yet.</p></div>`
        : sources.map((s) => renderSourceCard(s)).join("")
      }
    </section>

    <section aria-label="Topic notes" style="margin-top:20px;">
      <h2>Your notes on ${escapeHtml(topic.name)} (Hari's own)</h2>
      <div class="privacy-banner">
        Privacy reminder: Do not enter any patient data (no names, DOBs, Medicare numbers, or identifiable details).
      </div>
      ${topicNotes.map((n) => renderNoteCard(n)).join("")}
      <div class="card">
        <form id="topic-note-form">
          <div class="field">
            <label for="topic-note-text">Add a personal note or clinical pearl for this topic</label>
            <textarea id="topic-note-text" class="textarea" placeholder="Write your own summary or clinical pearl…" required></textarea>
          </div>
          <div class="actions-row">
            <select id="topic-note-kind" class="select" style="width:auto;">
              <option value="note">Your note</option>
              <option value="pearl">Clinical pearl</option>
            </select>
            <button type="submit" class="btn btn-primary">Save note</button>
          </div>
        </form>
      </div>
    </section>
  `;

  document.getElementById("topic-save-link-btn")?.addEventListener("click", () => {
    openSaveModal({ topicId: topic.id });
  });

  document.getElementById("topic-note-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = document.getElementById("topic-note-text").value.trim();
    const kind = document.getElementById("topic-note-kind").value;
    if (!text) return;
    await saveNote({ topicId: topic.id, sourceId: null, kind, text });
    showToast("Note saved.");
    await refreshData();
  });
}

function renderNoteCard(note, { highlightQuery = "", showParent = false } = {}) {
  const textHtml = highlightQuery ? highlightMatches(note.text, highlightQuery) : escapeHtml(note.text);
  const label = note.kind === "pearl" ? "Clinical pearl — Hari's own" : "Your note — Hari's own";
  let parentHtml = "";
  if (showParent) {
    const src = note.sourceId ? getSourceById(note.sourceId) : null;
    const top = note.topicId ? getTopicById(note.topicId) : null;
    if (src) {
      parentHtml = `<button type="button" class="text-btn" data-open-source="${escapeHtml(src.id)}">Source: ${escapeHtml(src.title)}</button>`;
    } else if (top) {
      parentHtml = `<button type="button" class="text-btn" data-open-topic="${escapeHtml(top.id)}">Topic: ${escapeHtml(top.name)}</button>`;
    }
  }
  return `
    <article class="note-card" data-note-id="${escapeHtml(note.id)}">
      <div class="note-meta">
        <span><strong>${escapeHtml(label)}</strong> &middot; Updated ${escapeHtml(formatDate(note.updatedAt))}</span>
        <div class="actions-row">
          ${parentHtml}
          <button type="button" class="text-btn" data-edit-note="${escapeHtml(note.id)}">Edit</button>
          <button type="button" class="text-btn" data-delete-note="${escapeHtml(note.id)}">Delete</button>
        </div>
      </div>
      <p class="note-text">${textHtml}</p>
    </article>
  `;
}

function renderSourceDetail() {
  const source = getSourceById(state.activeSourceId);
  if (!source) {
    navigate("home");
    return;
  }
  const sourceNotes = state.notes
    .filter((n) => n.sourceId === source.id)
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  const sortedTopics = getHierarchicalTopics();

  $main.innerHTML = `
    <div class="breadcrumb">
      <button type="button" id="source-back-btn">← Back</button>
      <span>/</span>
      <span>Source details</span>
    </div>

    <div class="card">
      <div class="page-header" style="margin-bottom:10px;">
        <div>
          <h1>${escapeHtml(source.title)}</h1>
          <div class="source-url">${escapeHtml(source.url)}</div>
        </div>
        <div class="actions-row">
          <a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" data-mark-opened="${escapeHtml(source.id)}">Open original ↗</a>
          <button type="button" class="btn" id="edit-source-meta-btn">Edit details</button>
        </div>
      </div>

      <div class="badges-row" style="margin-bottom:10px;">
        <span class="badge">Publisher: ${escapeHtml(source.publisher || "Unknown")}</span>
        <span class="badge">Jurisdiction: ${escapeHtml(source.jurisdiction || "AU")}</span>
        <span class="badge">Published: ${escapeHtml(source.publicationDate || "unknown")}</span>
        <span class="badge ${source.accessStatus === "public" ? "" : "badge-warning"}">${escapeHtml(accessLabel(source.accessStatus))}</span>
        <span class="badge ${source.readingState === "reviewed" ? "badge-success" : ""}">${source.readingState === "reviewed" ? "Reviewed" : "Unread"}</span>
      </div>

      ${source.accessStatus === "login_required" || source.accessStatus === "subscription"
        ? `<p class="muted">This source requires your own login or subscription. Clicking "Open original" opens the website normally in a new tab.</p>`
        : ""
      }

      <div class="actions-row">
        <button type="button" class="btn btn-sm" data-toggle-read="${escapeHtml(source.id)}">${source.readingState === "reviewed" ? "Mark unread" : "Mark reviewed"}</button>
        <button type="button" class="btn btn-sm" id="delete-source-btn">Delete source</button>
      </div>
    </div>

    <div class="card">
      <h2>Filed under topics</h2>
      <p class="muted">Tick one or more topics. Unticking all topics returns this link to your Inbox.</p>
      <div class="checkbox-grid" id="source-topics-grid">
        ${sortedTopics.map((t) => {
          const checked = (source.topicIds || []).includes(t.id);
          const prefix = t.parentId ? "↳ " : "";
          return `
            <label class="checkbox-item">
              <input type="checkbox" value="${escapeHtml(t.id)}" ${checked ? "checked" : ""}>
              <span>${escapeHtml(prefix + t.name)}</span>
            </label>
          `;
        }).join("")}
      </div>
    </div>

    <section aria-label="Personal notes on this source">
      <h2>Your notes (Hari's own)</h2>
      <div class="privacy-banner">
        Privacy reminder: Do not enter any patient data (no names, DOBs, Medicare numbers, or identifiable details).
      </div>

      ${sourceNotes.length === 0
        ? `<p class="muted">No personal notes on this source yet.</p>`
        : sourceNotes.map((n) => renderNoteCard(n)).join("")
      }

      <div class="card">
        <form id="source-note-form">
          <div class="field">
            <label for="source-note-text">Add your own note or clinical pearl</label>
            <textarea id="source-note-text" class="textarea" placeholder="Write your key takeaway or reminder for this source…" required></textarea>
          </div>
          <div class="actions-row">
            <select id="source-note-kind" class="select" style="width:auto;">
              <option value="note">Your note</option>
              <option value="pearl">Clinical pearl</option>
            </select>
            <button type="submit" class="btn btn-primary">Add note</button>
          </div>
        </form>
      </div>
    </section>
  `;

  document.getElementById("source-back-btn")?.addEventListener("click", () => {
    navigate(state.previousView === "source" ? "home" : state.previousView);
  });

  document.getElementById("edit-source-meta-btn")?.addEventListener("click", () => {
    openEditSourceModal(source);
  });

  document.getElementById("delete-source-btn")?.addEventListener("click", () => {
    openConfirmModal({
      title: "Delete this source?",
      message: `This will remove "${source.title}" and its personal notes from this device.`,
      confirmLabel: "Delete source",
      danger: true,
      onConfirm: async () => {
        await deleteSource(source.id);
        showToast("Source deleted.");
        navigate("home");
        await refreshData();
      }
    });
  });

  document.getElementById("source-topics-grid")?.addEventListener("change", async () => {
    const checked = Array.from(
      document.querySelectorAll("#source-topics-grid input[type='checkbox']:checked")
    ).map((el) => el.value);
    await saveSource({ ...source, topicIds: checked });
    showToast(checked.length > 0 ? "Updated topics." : "Moved back to Inbox.");
    await refreshData();
  });

  document.getElementById("source-note-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = document.getElementById("source-note-text").value.trim();
    const kind = document.getElementById("source-note-kind").value;
    if (!text) return;
    await saveNote({
      sourceId: source.id,
      topicId: (source.topicIds && source.topicIds[0]) || null,
      kind,
      text
    });
    showToast("Note added.");
    await refreshData();
  });
}

function renderSearchResults() {
  const t0 = performance.now();
  const res = runSearch(state.searchQuery, state);
  const elapsedMs = Math.max(1, Math.round(performance.now() - t0));

  $main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Search results for “${escapeHtml(res.query)}”</h1>
        <p class="muted">${res.total} ${res.total === 1 ? "match" : "matches"} found locally in ${elapsedMs} ms.</p>
      </div>
    </div>

    ${res.total === 0 ? `
      <div class="card">
        <h2>No matches found</h2>
        <p class="muted">Try fewer or broader keywords. Search checks topic names, source titles, URLs, and your notes.</p>
      </div>
    ` : ""}

    ${res.topics.length > 0 ? `
      <section aria-label="Matching topics" style="margin-bottom:18px;">
        <h2>Topics (${res.topics.length})</h2>
        <div class="badges-row">
          ${res.topics.map((t) => `<button type="button" class="badge badge-topic" style="padding:6px 12px;font-size:0.9rem;" data-open-topic="${escapeHtml(t.id)}">${highlightMatches(t.name, res.query)}</button>`).join("")}
        </div>
      </section>
    ` : ""}

    ${res.sources.length > 0 ? `
      <section aria-label="Matching sources" style="margin-bottom:18px;">
        <h2>Sources (${res.sources.length})</h2>
        ${res.sources.map((entry) => renderSourceCard(entry.item, { highlightQuery: res.query })).join("")}
      </section>
    ` : ""}

    ${res.notes.length > 0 ? `
      <section aria-label="Matching notes">
        <h2>Your notes (${res.notes.length})</h2>
        ${res.notes.map((n) => renderNoteCard(n, { highlightQuery: res.query, showParent: true })).join("")}
      </section>
    ` : ""}
  `;
}

function renderBackup() {
  const lastBackup = state.meta.lastBackupAt ? formatDate(state.meta.lastBackupAt) : "Not backed up yet";
  const appUrl = window.location.origin + window.location.pathname;
  const bookmarkletHref =
    "javascript:(function(){window.open(" +
    JSON.stringify(appUrl) +
    "+'?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title),'_blank');})();";

  $main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Backup &amp; Data</h1>
        <p class="muted">Export or restore your entire library in a single JSON file.</p>
      </div>
    </div>

    <div class="info-banner">
      <strong>This device only:</strong> Your links, topics, and notes are stored in this browser's local database (IndexedDB). They do not sync automatically between your phone and computer. To move or back up your library, export a backup file and import it on your other device.
    </div>

    <div class="card">
      <h2>Library status</h2>
      <p><strong>Topics:</strong> ${state.topics.length} &nbsp;&middot;&nbsp; <strong>Sources:</strong> ${state.sources.length} &nbsp;&middot;&nbsp; <strong>Notes:</strong> ${state.notes.length}</p>
      <p class="muted">Last backup exported: <strong>${escapeHtml(lastBackup)}</strong></p>
      <p class="muted">AI features: <strong>Off</strong> (zero external or paid calls; all search and filing run locally).</p>

      <div class="actions-row" style="margin-top:12px;">
        <button type="button" class="btn btn-primary" id="export-backup-btn">Export backup (.json)</button>
        <label class="btn" for="import-backup-input" style="cursor:pointer;">
          Import backup (.json)
          <input id="import-backup-input" type="file" accept="application/json,.json" class="sr-only">
        </label>
      </div>
      <div id="import-error" class="form-error hidden" role="alert"></div>
    </div>

    <div class="card">
      <h2>Sample data &amp; reset</h2>
      <p class="muted">Use sample data for testing and demos. Sample items use public Australian GP guideline homepages only (no patient data, no invented citations).</p>
      <div class="actions-row">
        <button type="button" class="btn" id="backup-load-sample-btn">Load sample library</button>
        <button type="button" class="btn btn-danger" id="backup-clear-all-btn">Clear all data</button>
      </div>
    </div>

    <div class="card">
      <h2>Quick-save setup (Android &amp; Desktop)</h2>
      <h3>Android phone (Share menu)</h3>
      <p class="muted">Open this app in Chrome on Android and tap <strong>Menu ⋮ → Add to Home screen / Install app</strong>. Once installed, you can share any link from Chrome or another app directly to <strong>The Neuron</strong> and tap Save.</p>
      <h3>Desktop browser (Bookmarklet)</h3>
      <p class="muted">If your browser allows bookmarks, drag this button to your bookmarks bar to save any open webpage in 2 clicks:</p>
      <div class="actions-row">
        <a href="${escapeHtml(bookmarkletHref)}" class="btn btn-sm" id="bookmarklet-link">Save to The Neuron</a>
      </div>
    </div>

    <div class="privacy-banner">
      Privacy rule: Never store patient names, DOBs, Medicare numbers, clinical photos, or any identifiable patient information in this app.
    </div>
  `;

  document.getElementById("export-backup-btn")?.addEventListener("click", async () => {
    const payload = await buildBackupPayload();
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const a = document.createElement("a");
    a.href = url;
    a.download = "the-neuron-backup-" + dateStamp + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Backup downloaded.");
    await refreshData();
  });

  document.getElementById("import-backup-input")?.addEventListener("change", async (e) => {
    const errEl = document.getElementById("import-error");
    errEl.classList.add("hidden");
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const check = validateBackupPayload(parsed);
      if (!check.ok) {
        errEl.textContent = check.error;
        errEl.classList.remove("hidden");
        return;
      }
      openRestoreConfirmModal(check.data, file.name);
    } catch {
      errEl.textContent = "Could not read file. Please choose a valid JSON backup file.";
      errEl.classList.remove("hidden");
    }
  });

  document.getElementById("backup-load-sample-btn")?.addEventListener("click", async () => {
    await loadSampleLibrary();
    showToast("Sample library loaded.");
    await refreshData();
  });

  document.getElementById("backup-clear-all-btn")?.addEventListener("click", () => {
    openConfirmModal({
      title: "Clear all data on this device?",
      message: "This deletes all saved sources and notes from this browser. Export a backup first if you want to keep them. Starter topics will be kept.",
      confirmLabel: "Clear all data",
      danger: true,
      onConfirm: async () => {
        await clearAllData({ keepStarterTopics: true });
        showToast("All sources and notes cleared.");
        await refreshData();
      }
    });
  });
}

/* ---------------- Modals ---------------- */

function openModal(html) {
  $modalCard.innerHTML = html;
  $modalBackdrop.classList.remove("hidden");
  const firstInput = $modalCard.querySelector("input, textarea, select, button");
  if (firstInput) firstInput.focus();
}

function closeModal() {
  $modalBackdrop.classList.add("hidden");
  $modalCard.innerHTML = "";
}

function openSaveModal({ url = "", title = "", note = "", topicId = "", fromShare = false, duplicateSource = null } = {}) {
  const shareBanner = fromShare
    ? `<div class="info-banner" style="margin-bottom:12px;">Shared to The Neuron — check the details below and tap Save.</div>`
    : "";

  openModal(`
    <div class="modal-header">
      <h2 id="modal-title">Save a link</h2>
      <button type="button" class="btn btn-sm" id="modal-close-btn" aria-label="Close">Close</button>
    </div>
    ${shareBanner}
    <div id="save-dup-warning" class="privacy-banner ${duplicateSource ? "" : "hidden"}">
      This link is already in your library.
      <button type="button" class="text-btn" id="open-dup-btn" style="margin-left:6px;">Open existing</button>
    </div>
    <form id="save-link-form">
      <div class="field">
        <label for="save-url">URL (required)</label>
        <input id="save-url" type="url" class="input" value="${escapeHtml(url)}" placeholder="https://…" required>
      </div>
      <div class="field">
        <label for="save-title">Title (optional — auto-filled from URL if blank)</label>
        <input id="save-title" type="text" class="input" value="${escapeHtml(title)}" placeholder="e.g. AJGP Thyroid Disorders Guide">
      </div>
      <div class="field">
        <label for="save-topic">Topic (optional — leave blank for Inbox)</label>
        <select id="save-topic" class="select">
          <option value="">Save to Inbox (file later)</option>
          ${topicOptionsHtml(topicId)}
        </select>
      </div>
      <div class="field">
        <label for="save-access">Source access</label>
        <select id="save-access" class="select">
          <option value="public">Public webpage</option>
          <option value="login_required">Login required (e.g. RACGP gplearning)</option>
          <option value="subscription">Subscription (e.g. eTG, AMH)</option>
        </select>
      </div>
      <div class="field">
        <label for="save-note">Optional note (your own — no patient data)</label>
        <textarea id="save-note" class="textarea" placeholder="Optional takeaway or why you saved this link…">${escapeHtml(note)}</textarea>
      </div>
      <div id="save-form-error" class="form-error hidden" role="alert"></div>
      <div class="modal-footer">
        <button type="button" class="btn" id="save-cancel-btn">Cancel</button>
        <button type="submit" class="btn btn-primary" id="save-submit-btn">${topicId ? "Save & File" : "Save to Inbox"}</button>
      </div>
    </form>
  `);

  let currentDup = duplicateSource;
  const urlEl = document.getElementById("save-url");
  const topicEl = document.getElementById("save-topic");
  const submitBtn = document.getElementById("save-submit-btn");
  const dupBox = document.getElementById("save-dup-warning");

  function checkDup() {
    const norm = normalizeUrl(urlEl.value);
    currentDup = norm ? state.sources.find((s) => s.normalizedUrl === norm) || null : null;
    dupBox.classList.toggle("hidden", !currentDup);
  }

  urlEl.addEventListener("input", checkDup);
  topicEl.addEventListener("change", () => {
    submitBtn.textContent = topicEl.value ? "Save & File" : "Save to Inbox";
  });

  document.getElementById("open-dup-btn")?.addEventListener("click", () => {
    if (currentDup) {
      closeModal();
      navigate("source", { sourceId: currentDup.id });
    }
  });

  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("save-cancel-btn")?.addEventListener("click", closeModal);

  document.getElementById("save-link-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("save-form-error");
    errEl.classList.add("hidden");
    const rawUrl = urlEl.value.trim();
    if (!isValidHttpUrl(rawUrl)) {
      errEl.textContent = "Please enter a valid http:// or https:// URL.";
      errEl.classList.remove("hidden");
      return;
    }
    const chosenTopic = topicEl.value;
    const saved = await saveSource({
      url: rawUrl,
      title: document.getElementById("save-title").value.trim(),
      accessStatus: document.getElementById("save-access").value,
      topicIds: chosenTopic ? [chosenTopic] : []
    });
    const noteText = document.getElementById("save-note").value.trim();
    if (noteText) {
      await saveNote({
        sourceId: saved.id,
        topicId: chosenTopic || null,
        kind: "note",
        text: noteText
      });
    }
    closeModal();
    showToast(chosenTopic ? "Saved and filed." : "Saved to Inbox.");
    await refreshData();
  });
}

function openEditSourceModal(source) {
  openModal(`
    <div class="modal-header">
      <h2 id="modal-title">Edit source details</h2>
      <button type="button" class="btn btn-sm" id="modal-close-btn">Close</button>
    </div>
    <form id="edit-source-form">
      <div class="field">
        <label for="es-title">Title</label>
        <input id="es-title" type="text" class="input" value="${escapeHtml(source.title)}" required>
      </div>
      <div class="field">
        <label for="es-url">URL</label>
        <input id="es-url" type="url" class="input" value="${escapeHtml(source.url)}" required>
      </div>
      <div class="field">
        <label for="es-publisher">Publisher</label>
        <input id="es-publisher" type="text" class="input" value="${escapeHtml(source.publisher || "")}">
      </div>
      <div class="field">
        <label for="es-access">Access status</label>
        <select id="es-access" class="select">
          <option value="public" ${source.accessStatus === "public" ? "selected" : ""}>Public webpage</option>
          <option value="login_required" ${source.accessStatus === "login_required" ? "selected" : ""}>Login required</option>
          <option value="subscription" ${source.accessStatus === "subscription" ? "selected" : ""}>Subscription</option>
        </select>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" id="es-cancel-btn">Cancel</button>
        <button type="submit" class="btn btn-primary">Save changes</button>
      </div>
    </form>
  `);

  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("es-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("edit-source-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nextUrl = document.getElementById("es-url").value.trim();
    if (!isValidHttpUrl(nextUrl)) {
      showToast("Invalid URL.");
      return;
    }
    await saveSource({
      ...source,
      title: document.getElementById("es-title").value.trim(),
      url: nextUrl,
      publisher: document.getElementById("es-publisher").value.trim(),
      accessStatus: document.getElementById("es-access").value
    });
    closeModal();
    showToast("Source updated.");
    await refreshData();
  });
}

function openTopicModal({ topic = null, parentId = null } = {}) {
  const isEdit = Boolean(topic);
  const topLevel = getSortedTopics().filter((t) => !t.parentId && (!topic || t.id !== topic.id));
  const selectedParent = isEdit ? (topic.parentId || "") : (parentId || "");

  openModal(`
    <div class="modal-header">
      <h2 id="modal-title">${isEdit ? "Rename / edit topic" : "Add topic"}</h2>
      <button type="button" class="btn btn-sm" id="modal-close-btn">Close</button>
    </div>
    <form id="topic-form">
      <div class="field">
        <label for="topic-name">Topic name</label>
        <input id="topic-name" type="text" class="input" value="${escapeHtml(topic ? topic.name : "")}" placeholder="e.g. Cardiology" required>
      </div>
      <div class="field">
        <label for="topic-parent">Parent chapter (optional)</label>
        <select id="topic-parent" class="select">
          <option value="">None (top-level chapter)</option>
          ${topLevel.map((p) => `<option value="${escapeHtml(p.id)}" ${selectedParent === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label for="topic-desc">Short description (optional)</label>
        <input id="topic-desc" type="text" class="input" value="${escapeHtml(topic ? topic.description : "")}" placeholder="What belongs here?">
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" id="topic-cancel-btn">Cancel</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Save changes" : "Create topic"}</button>
      </div>
    </form>
  `);

  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("topic-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("topic-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("topic-name").value.trim();
    if (!name) return;
    await saveTopic({
      ...(topic || {}),
      name,
      parentId: document.getElementById("topic-parent").value || null,
      description: document.getElementById("topic-desc").value.trim()
    });
    closeModal();
    showToast(isEdit ? "Topic updated." : "Topic created.");
    await refreshData();
  });
}

function openEditNoteModal(note) {
  openModal(`
    <div class="modal-header">
      <h2 id="modal-title">Edit your note</h2>
      <button type="button" class="btn btn-sm" id="modal-close-btn">Close</button>
    </div>
    <div class="privacy-banner">
      Privacy reminder: Do not enter any patient data.
    </div>
    <form id="edit-note-form">
      <div class="field">
        <label for="en-kind">Type</label>
        <select id="en-kind" class="select">
          <option value="note" ${note.kind === "note" ? "selected" : ""}>Your note</option>
          <option value="pearl" ${note.kind === "pearl" ? "selected" : ""}>Clinical pearl</option>
        </select>
      </div>
      <div class="field">
        <label for="en-text">Note text</label>
        <textarea id="en-text" class="textarea" required>${escapeHtml(note.text)}</textarea>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" id="en-cancel-btn">Cancel</button>
        <button type="submit" class="btn btn-primary">Save note</button>
      </div>
    </form>
  `);

  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("en-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("edit-note-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = document.getElementById("en-text").value.trim();
    if (!text) return;
    await saveNote({
      ...note,
      kind: document.getElementById("en-kind").value,
      text
    });
    closeModal();
    showToast("Note updated.");
    await refreshData();
  });
}

function openRestoreConfirmModal(validatedData, fileName) {
  openModal(`
    <div class="modal-header">
      <h2 id="modal-title">Confirm backup restore</h2>
      <button type="button" class="btn btn-sm" id="modal-close-btn">Close</button>
    </div>
    <p>File: <strong>${escapeHtml(fileName)}</strong></p>
    <p>Backup contains <strong>${validatedData.topics.length}</strong> topics, <strong>${validatedData.sources.length}</strong> sources, and <strong>${validatedData.notes.length}</strong> notes${validatedData.exportedAt ? " (exported " + escapeHtml(formatDate(validatedData.exportedAt)) + ")" : ""}.</p>
    <p class="muted">Choose whether to replace everything currently on this device or merge the backup with your existing items.</p>
    <div class="modal-footer">
      <button type="button" class="btn" id="restore-cancel-btn">Cancel</button>
      <button type="button" class="btn" id="restore-merge-btn">Merge with existing</button>
      <button type="button" class="btn btn-primary" id="restore-replace-btn">Replace all data</button>
    </div>
  `);

  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("restore-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("restore-merge-btn")?.addEventListener("click", async () => {
    await restoreBackup(validatedData, "merge");
    closeModal();
    showToast("Backup merged.");
    await refreshData();
  });
  document.getElementById("restore-replace-btn")?.addEventListener("click", async () => {
    await restoreBackup(validatedData, "replace");
    closeModal();
    showToast("Backup restored (replaced device data).");
    await refreshData();
  });
}

function openConfirmModal({ title, message, confirmLabel, danger = false, onConfirm }) {
  openModal(`
    <div class="modal-header">
      <h2 id="modal-title">${escapeHtml(title)}</h2>
      <button type="button" class="btn btn-sm" id="modal-close-btn">Close</button>
    </div>
    <p>${escapeHtml(message)}</p>
    <div class="modal-footer">
      <button type="button" class="btn" id="confirm-cancel-btn">Cancel</button>
      <button type="button" class="btn ${danger ? "btn-danger" : "btn-primary"}" id="confirm-ok-btn">${escapeHtml(confirmLabel)}</button>
    </div>
  `);
  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("confirm-cancel-btn")?.addEventListener("click", closeModal);
  document.getElementById("confirm-ok-btn")?.addEventListener("click", async () => {
    closeModal();
    await onConfirm();
  });
}

/* ---------------- Global event delegation ---------------- */

document.addEventListener("click", async (e) => {
  const navBtn = e.target.closest("[data-nav]");
  if (navBtn) {
    navigate(navBtn.getAttribute("data-nav"));
    return;
  }

  const topicBtn = e.target.closest("[data-open-topic]");
  if (topicBtn) {
    navigate("topic", { topicId: topicBtn.getAttribute("data-open-topic") });
    return;
  }

  const sourceBtn = e.target.closest("[data-open-source]");
  if (sourceBtn) {
    navigate("source", { sourceId: sourceBtn.getAttribute("data-open-source") });
    return;
  }

  const quickFileBtn = e.target.closest("[data-quick-file]");
  if (quickFileBtn) {
    const sid = quickFileBtn.getAttribute("data-quick-file");
    const select = document.getElementById("file-select-" + sid);
    const chosenTopic = select?.value;
    if (!chosenTopic) {
      showToast("Choose a topic first.");
      return;
    }
    const src = getSourceById(sid);
    if (src) {
      await saveSource({ ...src, topicIds: [chosenTopic] });
      showToast("Filed under " + (getTopicById(chosenTopic)?.name || "topic") + ".");
      await refreshData();
    }
    return;
  }

  const toggleReadBtn = e.target.closest("[data-toggle-read]");
  if (toggleReadBtn) {
    const sid = toggleReadBtn.getAttribute("data-toggle-read");
    const src = getSourceById(sid);
    if (src) {
      const next = src.readingState === "reviewed" ? "unread" : "reviewed";
      await saveSource({ ...src, readingState: next });
      showToast(next === "reviewed" ? "Marked reviewed." : "Marked unread.");
      await refreshData();
    }
    return;
  }

  const openOrig = e.target.closest("[data-mark-opened]");
  if (openOrig) {
    const sid = openOrig.getAttribute("data-mark-opened");
    const src = getSourceById(sid);
    if (src) {
      saveSource({ ...src, lastOpenedAt: new Date().toISOString() }).catch(() => {});
    }
    return;
  }

  const addSubBtn = e.target.closest("[data-add-subtopic]");
  if (addSubBtn) {
    openTopicModal({ parentId: addSubBtn.getAttribute("data-add-subtopic") });
    return;
  }

  const renameBtn = e.target.closest("[data-rename-topic]");
  if (renameBtn) {
    const t = getTopicById(renameBtn.getAttribute("data-rename-topic"));
    if (t) openTopicModal({ topic: t });
    return;
  }

  const deleteTopicBtn = e.target.closest("[data-delete-topic]");
  if (deleteTopicBtn) {
    const t = getTopicById(deleteTopicBtn.getAttribute("data-delete-topic"));
    if (t) {
      openConfirmModal({
        title: "Delete topic?",
        message: `Delete "${t.name}"? Sources only in this topic will move back to your Inbox.`,
        confirmLabel: "Delete topic",
        danger: true,
        onConfirm: async () => {
          await deleteTopic(t.id);
          showToast("Topic deleted.");
          navigate("library");
          await refreshData();
        }
      });
    }
    return;
  }

  const editNoteBtn = e.target.closest("[data-edit-note]");
  if (editNoteBtn) {
    const n = state.notes.find((x) => x.id === editNoteBtn.getAttribute("data-edit-note"));
    if (n) openEditNoteModal(n);
    return;
  }

  const deleteNoteBtn = e.target.closest("[data-delete-note]");
  if (deleteNoteBtn) {
    const nid = deleteNoteBtn.getAttribute("data-delete-note");
    await deleteNote(nid);
    showToast("Note deleted.");
    await refreshData();
    return;
  }
});

document.getElementById("open-save-btn")?.addEventListener("click", () => openSaveModal());
document.getElementById("sidebar-add-topic-btn")?.addEventListener("click", () => openTopicModal());

$modalBackdrop.addEventListener("click", (e) => {
  if (e.target === $modalBackdrop) closeModal();
});

// Live search & keyboard shortcuts
document.getElementById("search-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $searchInput.value.trim();
  if (q) {
    state.searchQuery = q;
    navigate("search", { keepSearch: true });
  }
});

$searchInput.addEventListener("input", () => {
  const q = $searchInput.value.trim();
  $searchClear.classList.toggle("hidden", !q);
  if (q) {
    state.searchQuery = q;
    if (state.view !== "search") {
      state.previousView = state.view;
      state.view = "search";
      renderChrome();
    }
    renderSearchResults();
  } else if (state.view === "search") {
    navigate(state.previousView === "search" ? "home" : state.previousView);
  }
});

$searchClear.addEventListener("click", () => {
  $searchInput.value = "";
  $searchClear.classList.add("hidden");
  if (state.view === "search") {
    navigate(state.previousView === "search" ? "home" : state.previousView);
  }
  $searchInput.focus();
});

document.addEventListener("keydown", (e) => {
  const tag = (e.target && e.target.tagName) || "";
  const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable;

  if (e.key === "Escape" && !$modalBackdrop.classList.contains("hidden")) {
    closeModal();
    return;
  }

  if (typing) return;

  if (e.key === "/") {
    e.preventDefault();
    $searchInput.focus();
    $searchInput.select();
  } else if (e.key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    openSaveModal();
  }
});

/* ---------------- Boot & PWA ---------------- */

async function init() {
  const data = await ensureInitialized();
  state.topics = data.topics;
  state.sources = data.sources;
  state.notes = data.notes;
  state.meta = data.meta;
  renderChrome();
  renderMain();

  // Handle Android share_target GET params (?title=...&text=...&url=...)
  const shared = parseShareTargetParams(window.location.search);
  if (shared) {
    const dup = shared.url
      ? state.sources.find((s) => s.normalizedUrl === normalizeUrl(shared.url)) || null
      : null;
    openSaveModal({
      url: shared.url,
      title: shared.title,
      note: shared.note,
      fromShare: true,
      duplicateSource: dup
    });
    // Clean URL params so reload doesn't re-trigger the modal
    if (window.history && window.history.replaceState) {
      const cleanUrl = window.location.pathname + window.location.hash;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  }

  // Register Service Worker for offline + Android installability
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
  }
}

init();
