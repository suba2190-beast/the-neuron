// The Neuron v2 — Main application shell (P2a + P2b complete; P2c/P3a/P3b scaffolded cleanly).
// Direction A (Calm clinical), zero external network calls, local-only, no personal names.

import {
  ensureReady, getAllData, setMeta, saveTopic, deleteTopic, saveSource, saveNote,
  saveGlossaryTerm, saveReviewItem, appendReviewLog, moveToTrash, restoreFromTrash,
  purgeFromTrash, getAttachmentBlob, getStorageStatus, loadSampleLibrary, clearAllData,
  buildFullBackupPayload, buildLibraryBackupPayload, validateBackupPayload,
  previewBackupImport, restoreBackup, onDatabaseVersionChange, onDatabaseBlocked,
  resetDbConnection,
  isDemoMode, setDemoMode, shouldStartInDemoMode, resetDemoDatabase, removeLegacySampleItems,
} from "./db.js?v=2";
import { icon } from "./icons.js?v=2";
import { buildVideoTimestampUrl, buildBookmarkletHref, detectPatientDataWarning } from "./restricted.js";
import { runSearch, escapeHtml, highlightMatches } from "./search.js?v=2";
import { parseShareTargetParams, renderCaptureView } from "./capture.js";
import { renderLibraryView, renderSourceDetailView, renderGlossaryView, renderRelationshipsView, buildLibraryMarkdown } from "./p2c.js";
import { renderStudyView, renderProgressView, DEFAULT_LEITNER_INTERVALS } from "./study.js";
import { renderReviewView, renderAskView } from "./review.js";

let state = {
  topics: [], sources: [], notes: [], attachments: [], glossary: [],
  relations: [], reviewItems: [], reviewLog: [], questions: [], flashcards: [],
  attempts: [], sessions: [], sourceInventory: [], meta: {}
};

let searchQuery = "";
let searchFilters = { status: "approved", topicId: "", type: "", date: "", readingState: "" };
let reviewTab = "saved"; // saved | conflicts | trash
let toastTimer = null;

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

function getGreeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

function formatBytes(b) {
  if (!b || b <= 0) return "0 B";
  if (b < 1024) return b + " B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
  if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + " MB";
  return (b / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

function formatDateShort(iso) {
  if (!iso || iso === "unknown") return "unknown";
  try { return new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }); }
  catch { return String(iso); }
}

function isMobileViewport() {
  return window.innerWidth < 1024;
}

async function refreshState() {
  const fresh = await getAllData({ includeAttachmentBlobs: false });
  if (!state) state = fresh;
  else Object.assign(state, fresh);
  updateShellIndicators();
}

function updateShellIndicators() {
  const activeSources = state.sources.filter((s) => !s.deletedAt);
  const unreadInbox = activeSources.filter((s) => s.status === "inbox" && s.readingState !== "reviewed").length;
  const pendingReview = state.reviewItems.filter((r) => r.status === "pending").length;
  const reviewTotal = unreadInbox + pendingReview;

  for (const id of ["nav-review-count", "mnav-review-count"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.textContent = String(reviewTotal);
    el.hidden = reviewTotal === 0;
  }

  const demoOn = isDemoMode();
  const demoBanner = document.getElementById("demo-banner");
  if (demoBanner) demoBanner.hidden = !demoOn;
  const headerDemoBtn = document.getElementById("header-demo-btn");
  if (headerDemoBtn) {
    headerDemoBtn.setAttribute("aria-pressed", String(demoOn));
    headerDemoBtn.textContent = demoOn ? "Demo: On" : "Demo mode";
  }

  const footerBackup = document.getElementById("footer-backup-status");
  if (footerBackup) {
    const last = state.meta.lastFullBackupAt || state.meta.lastBackupAt;
    footerBackup.textContent = "Last backup: " + (last ? formatDateShort(last) : "not yet");
  }

  const textSize = state.meta.settings?.textSize || "default";
  document.documentElement.setAttribute("data-text-size", textSize);
  const focus = Boolean(state.meta.settings?.focusMode);
  document.body.classList.toggle("focus-mode", focus);
  const focusBtn = document.getElementById("focus-mode-btn");
  if (focusBtn) focusBtn.setAttribute("aria-pressed", String(focus));
}

function setActiveNav(routeKey) {
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("active", a.getAttribute("data-nav") === routeKey);
  });
  document.querySelectorAll("[data-mnav]").forEach((a) => {
    a.classList.toggle("active", a.getAttribute("data-mnav") === routeKey);
  });
}

function openCaptureSheet(prefill = {}) {
  const scrim = document.getElementById("sheet-scrim");
  const root = document.getElementById("sheet-root");
  scrim.hidden = false;
  root.hidden = false;

  function forceClose() {
    scrim.hidden = true;
    root.hidden = true;
    root.innerHTML = "";
  }

  function hasUnsavedInput() {
    const inputs = root.querySelectorAll("input[type='text'], input[type='url'], textarea");
    for (const el of inputs) {
      if (el.id === "cap-book-title" && el.value.trim() === (state.meta.lastBookTitle || "").trim()) continue;
      if (el.value && el.value.trim().length > 0 && el.value.trim() !== (prefill.url || "").trim() && el.value.trim() !== (prefill.title || "").trim() && el.value.trim() !== (prefill.text || "").trim()) {
        return true;
      }
    }
    const fileEl = root.querySelector("#cap-pdf-file");
    if (fileEl && fileEl.files && fileEl.files.length > 0) return true;
    return false;
  }

  function requestClose() {
    if (!hasUnsavedInput()) { forceClose(); return; }
    let bar = root.querySelector("#sheet-discard-confirm");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "sheet-discard-confirm";
      bar.className = "card card-warn";
      bar.setAttribute("role", "alertdialog");
      bar.innerHTML = '<p style="margin:0 0 8px;"><strong>Discard unsaved entry?</strong> Your entered text will be lost.</p><div class="row-actions"><button type="button" class="btn btn-primary" id="sheet-keep-btn">Keep editing</button><button type="button" class="btn btn-danger" id="sheet-discard-btn">Discard</button></div>';
      root.prepend(bar);
      bar.querySelector("#sheet-keep-btn")?.addEventListener("click", () => bar.remove());
      bar.querySelector("#sheet-discard-btn")?.addEventListener("click", forceClose);
    }
  }

  scrim.onclick = requestClose;
  renderCaptureView(root, state, {
    isSheet: true,
    prefill,
    onClose: requestClose,
    onSaved: async (_saved, msg) => {
      forceClose();
      await refreshState();
      showToast(msg || "Saved");
      renderRoute();
    }
  });
}

function renderSourceRow(s, query = "") {
  const titleHtml = query ? highlightMatches(s.title, query) : escapeHtml(s.title);
  const locText = (s.locators || []).map((l) => l.value).filter(Boolean).join(" · ");
  const isRestricted = s.accessStatus === "login_required" || s.accessStatus === "subscription";
  const isIntl = s.jurisdiction && s.jurisdiction !== "AU" && s.jurisdiction !== "unknown";

  let openAction = "";
  if (s.type === "video" && s.url) {
    const startSec = s.video?.startSec ?? s.locators?.find((l) => typeof l.startSec === "number")?.startSec ?? null;
    const deep = startSec !== null ? buildVideoTimestampUrl(s.url, startSec) : null;
    openAction = `<a href="${escapeHtml(deep || s.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">${deep ? "Open at timestamp" : "Open video"} ${icon("external-link", { size: 15 })}</a>`;
  } else if (s.type === "pdf" && s.attachmentId) {
    const attMeta = state.attachments.find((a) => a.id === s.attachmentId);
    if (attMeta && attMeta.demoPlaceholder) {
      openAction = `<span class="badge badge-info">Demo — file not included</span>`;
    } else if (attMeta && !attMeta.missingOnDevice) {
      openAction = `<button type="button" class="btn btn-sm btn-primary" data-open-pdf="${escapeHtml(s.attachmentId)}">Open PDF</button>`;
    } else {
      openAction = `<span class="badge badge-warn">File not on this device</span>`;
    }
  } else if (s.url) {
    const anchor = s.locators?.find((l) => l.kind === "anchor" && l.value.startsWith("#"))?.value || "";
    const href = anchor && !s.url.includes("#") ? s.url + anchor : s.url;
    openAction = `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">Open original ${icon("external-link", { size: 15 })}</a>`;
  }

  return `
    <article class="source-row">
      <div class="source-meta">
        <span class="badge badge-approved">${escapeHtml(s.type.toUpperCase())}</span>
        ${s.origin === "sample" ? '<span class="badge badge-info">Sample</span>' : ""}
        ${s.publisher ? `<span>${escapeHtml(s.publisher)}</span>` : ""}
        ${s.jurisdiction && s.jurisdiction !== "unknown" ? `<span class="badge ${isIntl ? "badge-warn" : "badge-info"}">${escapeHtml(s.jurisdiction)}</span>` : '<span class="muted">Jurisdiction: unknown</span>'}
        <span>Date: ${escapeHtml(s.publicationDate || "unknown")}</span>
        ${isRestricted ? '<span class="badge badge-warn">Login required — locator only</span>' : ""}
        ${s.staleState && s.staleState !== "none" ? `<span class="badge badge-warn">${escapeHtml(s.staleState.replace("_", " "))}</span>` : ""}
      </div>
      <h3 class="source-title"><a href="#/source/${encodeURIComponent(s.id)}">${titleHtml}</a></h3>
      ${locText ? `<div><span class="locator-pill">${escapeHtml(locText)}</span></div>` : ""}
      ${s.type === "image" ? `<div class="image-placeholder">${icon("image", { size: 18 })}<span>${escapeHtml(s.image?.description || "External link only — remote images are not loaded.")}</span></div>` : ""}
      ${isRestricted ? '<p class="field-hint" style="margin:0;">Text not stored; opens in your browser after login.</p>' : ""}
      <div class="source-actions">
        ${openAction}
        <a href="#/source/${encodeURIComponent(s.id)}" class="btn btn-sm">Details</a>
      </div>
    </article>
  `;
}

function renderNoteCard(n, query = "") {
  const label = n.kind === "pearl" ? "Personal pearl" : "Personal note";
  const body = query ? highlightMatches(n.text, query) : escapeHtml(n.text);
  return `
    <article class="card card-note">
      <div class="source-meta" style="margin-bottom:6px;">
        <span class="badge badge-note">${label}</span>
        <span>Not published guidance</span>
      </div>
      <p style="margin:0;">${body}</p>
    </article>
  `;
}

function renderHome(root) {
  setActiveNav("home");
  const activeSources = state.sources.filter((s) => !s.deletedAt);
  const activeNotes = state.notes.filter((n) => !n.deletedAt);

  if (activeSources.length === 0) {
    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow">First run</p>
          <h1 class="page-title">Welcome</h1>
          <p class="page-lead">Your library is empty. Start with one thing you want to find again.</p>
        </div>
      </div>
      <div class="card">
        <div class="row-actions" style="margin-bottom:var(--space-4);">
          <a href="#/capture" class="btn btn-primary">Save your first link</a>
            <a href="#/capture?mode=reference&type=pdf" class="btn">Save a PDF</a>
          <a href="#/library" class="btn">Set up chapters</a>
          <a href="#/settings" class="btn">Import a backup file</a>
          <button type="button" class="btn btn-ghost" id="home-load-sample">Load sample library</button>
        </div>
        <ol style="margin:0;padding-left:20px;">
          <li><strong>Save:</strong> Paste a link and choose Save for later, or store a PDF, book page, video timestamp, or image link.</li>
          <li><strong>Find:</strong> Search a word like "thyroid" to jump back to the exact locator and open the original.</li>
          <li><strong>Protect:</strong> Everything stays on this device with no cloud sync. Export a backup file in Settings to move between phone and PC.</li>
        </ol>
      </div>
    `;
    root.querySelector("#home-load-sample")?.addEventListener("click", async () => {
      await loadSampleLibrary();
      await refreshState();
      showToast("Sample library loaded.");
      renderRoute();
    });
    return;
  }

  const recent = [...activeSources].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || "")).slice(0, 5);
  const latestNote = [...activeNotes].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))[0] || null;
  const unreadCount = activeSources.filter((s) => s.status === "inbox" && s.readingState !== "reviewed").length;
  const conflictCount = state.reviewItems.filter((r) => r.kind === "import_conflict" && r.status === "pending").length;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Today</p>
        <h1 class="page-title">${getGreeting()}</h1>
        <p class="page-lead">A quiet place to find what you saved.</p>
      </div>
      <div class="row-actions">
        <a href="#/capture" class="btn btn-primary">Save for later</a>
        <a href="#/capture?mode=reference" class="btn">Save a passage / reference</a>
        <a href="#/capture?mode=reference&type=pdf" class="btn">Save a PDF</a>
      </div>
    </div>

    <form id="home-search-form" class="search-bar" role="search">
      <label class="skip-link" for="home-search-input">Search your library</label>
      <input id="home-search-input" class="input" type="search" placeholder="Search your library, notes, glossary and locators…">
      <button type="submit" class="btn btn-primary">Search</button>
    </form>

    <div class="grid-2">
      <section class="card">
        <h2 style="margin-top:0;">Waiting for review</h2>
        <p class="muted">${unreadCount} saved for later · ${conflictCount} import conflict${conflictCount === 1 ? "" : "s"}</p>
        <a href="#/review" class="btn btn-sm">Open review</a>
      </section>
      <section class="card">
        <h2 style="margin-top:0;">Backup status</h2>
        <p class="muted">All data stays on this device only. Last backup: ${state.meta.lastFullBackupAt ? formatDateShort(state.meta.lastFullBackupAt) : "not yet"}.</p>
        <a href="#/settings" class="btn btn-sm">Settings &amp; backup</a>
      </section>
    </div>

    ${latestNote ? '<section><h2>Latest personal note</h2>' + renderNoteCard(latestNote) + '</section>' : ""}

    <section>
      <div class="row-actions" style="justify-content:space-between;margin-bottom:var(--space-3);">
        <h2 style="margin:0;">Recently saved</h2>
        <a href="#/library" class="footer-link">Open library ${icon("arrow-right", { size: 15 })}</a>
      </div>
      <div class="item-list">${recent.map((s) => renderSourceRow(s)).join("")}</div>
    </section>
  `;

  root.querySelector("#home-search-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    searchQuery = (root.querySelector("#home-search-input")?.value || "").trim();
    location.hash = "#/search";
  });
}

function renderLibrary(root) {
  setActiveNav("library");
  const activeTopics = state.topics.filter((t) => !t.deletedAt).sort((a, b) => (a.order || 99) - (b.order || 99));
  const activeSources = state.sources.filter((s) => !s.deletedAt);
  const topLevel = activeTopics.filter((t) => !t.parentId);

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Library</p>
        <h1 class="page-title">Chapters</h1>
        <p class="page-lead">One canonical source can sit in several topics.</p>
      </div>
      <div class="row-actions">
        <a href="#/glossary" class="btn btn-sm">Glossary &amp; synonyms</a>
        <a href="#/relationships" class="btn btn-sm">Relationship list</a>
      </div>
    </div>

    <div class="item-list">
      ${topLevel.map((ch, idx) => {
        const children = activeTopics.filter((t) => t.parentId === ch.id);
        const chCount = activeSources.filter((s) => (s.topicIds || []).includes(ch.id) || children.some((c) => (s.topicIds || []).includes(c.id))).length;
        return `
          <section class="card">
            <div class="row-actions" style="justify-content:space-between;">
              <h2 style="margin:0;"><a href="#/topic/${encodeURIComponent(ch.id)}" class="footer-link">${String(idx + 1).padStart(2, "0")} · ${escapeHtml(ch.name)}</a></h2>
              <span class="badge badge-info">${chCount} source${chCount === 1 ? "" : "s"}</span>
            </div>
            ${ch.description ? `<p class="muted" style="margin:6px 0 12px;">${escapeHtml(ch.description)}</p>` : ""}
            ${children.length > 0 ? `
              <div class="row-actions">
                ${children.map((c) => `<a href="#/topic/${encodeURIComponent(c.id)}" class="btn btn-sm">${escapeHtml(c.name)}</a>`).join("")}
              </div>` : ""}
          </section>
        `;
      }).join("")}
    </div>
  `;
}

function renderTopicDetail(root, topicId) {
  setActiveNav("library");
  const topic = state.topics.find((t) => t.id === topicId && !t.deletedAt);
  if (!topic) {
    root.innerHTML = '<div class="card"><h1>Topic not found</h1><a href="#/library" class="btn">Back to Library</a></div>';
    return;
  }
  const sources = state.sources.filter((s) => !s.deletedAt && (s.topicIds || []).includes(topicId));
  const notes = state.notes.filter((n) => !n.deletedAt && (n.topicId === topicId || sources.some((s) => s.id === n.sourceId)));

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow"><a href="#/library" class="footer-link">Library</a> ${icon("chevron-right", { size: 14 })} Topic detail</p>
        <h1 class="page-title">${escapeHtml(topic.name)}</h1>
        ${topic.description ? `<p class="page-lead">${escapeHtml(topic.description)}</p>` : ""}
      </div>
      <div class="row-actions">
        <a href="#/capture?topic=${encodeURIComponent(topic.id)}" class="btn btn-primary">Add source here</a>
        <a href="#/study?topic=${encodeURIComponent(topic.id)}" class="btn">Study this topic</a>
        <button type="button" class="btn btn-sm" id="topic-export-md">Export Markdown</button>
      </div>
    </div>

    <div class="grid-topic">
      <section>
        <h2 style="margin-top:0;">Published guidance (${sources.length})</h2>
        <p class="field-hint" style="margin-bottom:var(--space-3);">Read the guidance in the original; this page points you to the exact locator.</p>
        ${sources.length > 0 ? '<div class="item-list">' + sources.map((s) => renderSourceRow(s)).join("") + '</div>' : '<div class="card"><p class="muted">No sources filed under this topic yet.</p></div>'}
      </section>
      <aside aria-label="Personal margin notes">
        <h2 style="margin-top:0;">Personal notes</h2>
        ${notes.length > 0 ? notes.map((n) => renderNoteCard(n)).join("") : '<div class="card card-note"><p style="margin:0;">No personal notes on this topic yet.</p></div>'}
        <form id="topic-note-form" class="card card-note">
          <div class="field">
            <label for="topic-note-text">Add personal note (never enter patient details)</label>
            <textarea id="topic-note-text" class="textarea" placeholder="Your own reminder or clinical pearl…"></textarea>
          </div>
          <div class="field">
            <label for="topic-note-kind">Label</label>
            <select id="topic-note-kind" class="select">
              <option value="note">Personal note</option>
              <option value="pearl">Personal pearl</option>
            </select>
          </div>
          <div id="topic-note-warn" class="card card-warn" role="alert" hidden></div>
          <button type="submit" class="btn btn-primary btn-sm">Save personal note</button>
        </form>
      </aside>
    </div>
  `;

  const ta = root.querySelector("#topic-note-text");
  const warn = root.querySelector("#topic-note-warn");
  ta?.addEventListener("input", () => {
    const msg = detectPatientDataWarning(ta.value);
    if (msg) { warn.textContent = msg; warn.hidden = false; } else { warn.hidden = true; }
  });

  root.querySelector("#topic-export-md")?.addEventListener("click", () => {
    const md = buildLibraryMarkdown(state, topic.id);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "the-neuron-" + topic.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    showToast("Topic exported as Markdown.");
  });

  root.querySelector("#topic-note-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = (ta?.value || "").trim();
    if (!text) return;
    const kind = root.querySelector("#topic-note-kind")?.value || "note";
    await saveNote({ topicId: topic.id, kind, text });
    await refreshState();
    showToast("Personal note saved.");
    renderRoute();
  });
}

function renderSourceDetail(root, sourceId) {
  setActiveNav("library");
  const s = state.sources.find((x) => x.id === sourceId);
  if (!s) {
    root.innerHTML = '<div class="card"><h1>Source not found</h1><a href="#/library" class="btn">Back to Library</a></div>';
    return;
  }
  const linkedTopics = state.topics.filter((t) => !t.deletedAt && (s.topicIds || []).includes(t.id));
  const notes = state.notes.filter((n) => !n.deletedAt && n.sourceId === s.id);
  const att = s.attachmentId ? state.attachments.find((a) => a.id === s.attachmentId) : null;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Source detail · ${escapeHtml(s.type.toUpperCase())}</p>
        <h1 class="page-title">${escapeHtml(s.title)}</h1>
      </div>
      <div class="row-actions">
        ${s.type === "pdf" && s.attachmentId ? `<button type="button" class="btn btn-primary" data-open-pdf="${escapeHtml(s.attachmentId)}">Open PDF</button>` : ""}
        ${s.url ? `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">Open original ${icon("external-link", { size: 15 })}</a>` : ""}
        <button type="button" class="btn btn-danger" id="src-trash-btn">Move to Trash</button>
      </div>
    </div>

    <div class="grid-topic">
      <section class="card">
        <h2 style="margin-top:0;">Metadata &amp; locators</h2>
        <p><strong>Publisher:</strong> ${escapeHtml(s.publisher || "unknown")}</p>
        <p><strong>Jurisdiction:</strong> ${escapeHtml(s.jurisdiction || "unknown")}</p>
        <p><strong>Publication date:</strong> ${escapeHtml(s.publicationDate || "unknown")} · <strong>Updated:</strong> ${escapeHtml(s.updatedDate || "unknown")}</p>
        <p><strong>Access status:</strong> ${escapeHtml(s.accessStatus || "unknown")}</p>
        ${s.book ? `<p><strong>Book:</strong> ${escapeHtml([s.book.author, s.book.edition, s.book.chapter, s.book.page].filter(Boolean).join(" · "))}</p>` : ""}
        ${s.type === "pdf" ? `<p><strong>Local PDF:</strong> ${att ? escapeHtml(att.fileName + " (" + formatBytes(att.size) + ")") : "File not on this device — re-attach in Settings"}</p>` : ""}
        ${s.type === "image" ? `<div class="image-placeholder">${icon("image", { size: 18 })}<span>${escapeHtml(s.image?.description || "External link only — remote images are never loaded.")}</span></div>` : ""}
        ${s.excerpt?.text ? `<blockquote class="card card-alt" style="margin:12px 0;"><strong>Permitted excerpt:</strong> ${escapeHtml(s.excerpt.text)}</blockquote>` : ""}
        <p><strong>Locators:</strong> ${(s.locators || []).length > 0 ? s.locators.map((l) => '<span class="locator-pill">' + escapeHtml(l.value) + '</span>').join(" ") : "None recorded"}</p>
        <p><strong>Topics:</strong> ${linkedTopics.length > 0 ? linkedTopics.map((t) => '<a href="#/topic/' + encodeURIComponent(t.id) + '" class="btn btn-sm">' + escapeHtml(t.name) + '</a>').join(" ") : "Saved for later (no topic yet)"}</p>
        ${(s.tags || []).length > 0 ? '<p><strong>Tags:</strong> ' + s.tags.map((t) => '<span class="badge badge-info">' + escapeHtml(t) + '</span>').join(" ") + '</p>' : ""}
      </section>
      <aside>
        <h2 style="margin-top:0;">Personal notes</h2>
        ${notes.length > 0 ? notes.map((n) => renderNoteCard(n)).join("") : '<div class="card card-note"><p style="margin:0;">No personal notes on this source yet.</p></div>'}
      </aside>
    </div>
  `;

  root.querySelector("#src-trash-btn")?.addEventListener("click", async () => {
    await moveToTrash("sources", s.id);
    await refreshState();
    showToast("Moved to Trash.");
    location.hash = "#/review";
  });
}

function renderSearch(root) {
  setActiveNav("search");
  const activeTopics = state.topics.filter((t) => !t.deletedAt);
  const res = runSearch(searchQuery, state, searchFilters);

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Search</p>
        <h1 class="page-title">Search your library</h1>
      </div>
    </div>

    <form id="search-form" class="search-bar" role="search">
      <label class="skip-link" for="search-input">Search query</label>
      <input id="search-input" class="input" type="search" value="${escapeHtml(searchQuery)}" placeholder="Search titles, locators, glossary, notes…">
      <button type="submit" class="btn btn-primary">Search</button>
    </form>

    <div class="filter-bar" role="region" aria-label="Search filters">
      <select id="f-status" class="select" aria-label="Status filter">
        <option value="approved" ${searchFilters.status === "approved" ? "selected" : ""}>Approved only</option>
        <option value="saved_for_later" ${searchFilters.status === "saved_for_later" ? "selected" : ""}>Saved for later</option>
        <option value="out_of_date" ${searchFilters.status === "out_of_date" ? "selected" : ""}>Out of date</option>
        <option value="trashed" ${searchFilters.status === "trashed" ? "selected" : ""}>Trashed</option>
        <option value="all" ${searchFilters.status === "all" ? "selected" : ""}>All statuses</option>
      </select>
      <select id="f-topic" class="select" aria-label="Topic filter">
        <option value="">All topics</option>
        ${activeTopics.map((t) => `<option value="${escapeHtml(t.id)}" ${searchFilters.topicId === t.id ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("")}
      </select>
      <select id="f-type" class="select" aria-label="Source type filter">
        <option value="">All types</option>
        ${["link", "pdf", "book", "video", "image", "note"].map((k) => `<option value="${k}" ${searchFilters.type === k ? "selected" : ""}>${k.toUpperCase()}</option>`).join("")}
      </select>
      <select id="f-date" class="select" aria-label="Date filter">
        <option value="">Any date</option>
        <option value="unknown" ${searchFilters.date === "unknown" ? "selected" : ""}>Date unknown</option>
      </select>
      <select id="f-read" class="select" aria-label="Saved or read filter">
        <option value="">All read states</option>
        <option value="unread" ${searchFilters.readingState === "unread" ? "selected" : ""}>Unread</option>
        <option value="saved" ${searchFilters.readingState === "saved" ? "selected" : ""}>Saved</option>
        <option value="reviewed" ${searchFilters.readingState === "reviewed" ? "selected" : ""}>Reviewed</option>
      </select>
      <button type="button" class="btn btn-sm" id="f-reset">Reset</button>
    </div>

    <p class="muted">
      ${res.total} result${res.total === 1 ? "" : "s"}
      ${res.expandedTerms.length > 0 ? " · includes synonyms: " + escapeHtml(res.expandedTerms.slice(0, 5).join(", ")) : ""}
    </p>

    ${res.total === 0 ? '<div class="card"><p style="margin:0;">No matches for your current search and filters. Try clearing filters or searching another term.</p></div>' : ""}

    ${res.topics.length > 0 ? '<h2>Topics</h2><div class="row-actions" style="margin-bottom:var(--space-4);">' + res.topics.map((t) => '<a href="#/topic/' + encodeURIComponent(t.id) + '" class="btn btn-sm">' + highlightMatches(t.name, searchQuery) + '</a>').join("") + '</div>' : ""}
    ${res.sources.length > 0 ? '<h2>Sources</h2><div class="item-list" style="margin-bottom:var(--space-4);">' + res.sources.map((s) => renderSourceRow(s, searchQuery)).join("") + '</div>' : ""}
    ${res.notes.length > 0 ? '<h2>Personal notes</h2><div class="item-list" style="margin-bottom:var(--space-4);">' + res.notes.map((n) => renderNoteCard(n, searchQuery)).join("") + '</div>' : ""}
    ${res.glossary.length > 0 ? '<h2>Glossary</h2><div class="item-list">' + res.glossary.map((g) => '<div class="card"><strong>' + highlightMatches(g.term, searchQuery) + (g.abbreviation ? ' (' + escapeHtml(g.abbreviation) + ')' : '') + '</strong><p class="muted" style="margin:4px 0 0;">' + escapeHtml(g.definition) + '</p></div>').join("") + '</div>' : ""}
  `;

  root.querySelector("#search-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    searchQuery = (root.querySelector("#search-input")?.value || "").trim();
    renderSearch(root);
  });
  for (const [id, key] of [["f-status", "status"], ["f-topic", "topicId"], ["f-type", "type"], ["f-date", "date"], ["f-read", "readingState"]]) {
    root.querySelector("#" + id)?.addEventListener("change", (e) => {
      searchQuery = (root.querySelector("#search-input")?.value || "").trim();
      searchFilters[key] = e.target.value;
      renderSearch(root);
    });
  }
  // Reset clears filters while keeping search text (A behaviour)
  root.querySelector("#f-reset")?.addEventListener("click", () => {
    searchQuery = (root.querySelector("#search-input")?.value || "").trim();
    searchFilters = { status: "approved", topicId: "", type: "", date: "", readingState: "" };
    renderSearch(root);
  });
}

function renderAsk(root) {
  setActiveNav("ask");
  const res = searchQuery ? runSearch(searchQuery, state, { status: "approved" }) : null;

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Ask</p>
        <h1 class="page-title">Ask your library</h1>
        <p class="page-lead">Lists matching approved sources and personal notes from this device. No answers are generated; open the original source to check guidance.</p>
      </div>
    </div>

    <form id="ask-form" class="search-bar">
      <label class="skip-link" for="ask-input">Ask a question</label>
      <input id="ask-input" class="input" type="search" value="${escapeHtml(searchQuery)}" placeholder="e.g. What did I save about thyroid investigation?">
      <button type="submit" class="btn btn-primary">Find sources</button>
    </form>

    <div class="grid-topic">
      <section>
        ${!res ? '<div class="card"><p class="muted" style="margin:0;">Enter a question or topic to list matching approved sources and notes from your library.</p></div>' :
          res.sources.length === 0 && res.notes.length === 0
            ? '<div class="card"><p style="margin:0;">Nothing in your library matches. This does not mean no guidance exists — try other words or browse the library.</p></div>'
            : '<div class="item-list">' + res.sources.map((s) => renderSourceRow(s, searchQuery)).join("") + res.notes.map((n) => renderNoteCard(n, searchQuery)).join("") + '</div>'
        }
      </section>
      <aside class="card card-alt" aria-label="Supporting sources panel">
        <h2 style="margin-top:0;">Matching sources</h2>
        ${res && res.sources.length > 0
          ? '<ul style="padding-left:18px;margin:0;">' + res.sources.map((s) => '<li style="margin-bottom:8px;"><a href="#/source/' + encodeURIComponent(s.id) + '" class="footer-link">' + escapeHtml(s.title) + '</a></li>').join("") + '</ul>'
          : '<p class="muted" style="margin:0;">Matching approved sources will appear here with direct links.</p>'}
      </aside>
    </div>
  `;

  root.querySelector("#ask-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    searchQuery = (root.querySelector("#ask-input")?.value || "").trim();
    renderAsk(root);
  });
}

function renderReview(root) {
  setActiveNav("review");
  const savedForLater = state.sources.filter((s) => !s.deletedAt && s.status === "inbox");
  const conflicts = state.reviewItems.filter((r) => r.kind === "import_conflict" && r.status === "pending");
  const trashedSources = state.sources.filter((s) => Boolean(s.deletedAt));
  const trashedNotes = state.notes.filter((n) => Boolean(n.deletedAt));

  let bodyHtml = "";
  if (reviewTab === "saved") {
    bodyHtml = savedForLater.length === 0
      ? '<div class="card"><p class="muted" style="margin:0;">Nothing in Saved for later.</p></div>'
      : '<div class="item-list">' + savedForLater.map((s) => renderSourceRow(s)).join("") + '</div>';
  } else if (reviewTab === "conflicts") {
    bodyHtml = conflicts.length === 0
      ? '<div class="card"><p class="muted" style="margin:0;">No import conflicts to resolve.</p></div>'
      : conflicts.map((c) => `
          <div class="card">
            <p class="page-eyebrow">Import conflict · ${escapeHtml(c.targetType)}</p>
            <p class="muted">${escapeHtml(c.provenance || "")}</p>
            <div class="grid-2">
              <div class="card card-alt"><strong>This device</strong><pre style="white-space:pre-wrap;font-size:13px;">${escapeHtml(JSON.stringify(c.proposal?.local?.title || c.proposal?.local?.text || c.proposal?.local?.name || c.targetId, null, 2))}</pre></div>
              <div class="card card-alt"><strong>Backup version</strong><pre style="white-space:pre-wrap;font-size:13px;">${escapeHtml(JSON.stringify(c.proposal?.incoming?.title || c.proposal?.incoming?.text || c.proposal?.incoming?.name || c.targetId, null, 2))}</pre></div>
            </div>
            <div class="row-actions">
              <button type="button" class="btn btn-sm btn-primary" data-resolve-conflict="${escapeHtml(c.id)}" data-choice="local">Keep this device</button>
              <button type="button" class="btn btn-sm" data-resolve-conflict="${escapeHtml(c.id)}" data-choice="incoming">Use backup version</button>
            </div>
          </div>`).join("");
  } else if (reviewTab === "trash") {
    const allTrash = [
      ...trashedSources.map((s) => ({ store: "sources", id: s.id, label: "Source: " + s.title })),
      ...trashedNotes.map((n) => ({ store: "notes", id: n.id, label: "Personal note: " + n.text.slice(0, 80) }))
    ];
    bodyHtml = allTrash.length === 0
      ? '<div class="card"><p class="muted" style="margin:0;">Trash is empty.</p></div>'
      : '<div class="card card-warn"><p style="margin:0;">Permanent delete cannot be undone. Deleted IDs are recorded so older backups do not restore them.</p></div>' +
        allTrash.map((item) => `
          <div class="card row-actions" style="justify-content:space-between;">
            <span>${escapeHtml(item.label)}</span>
            <span class="row-actions">
              <button type="button" class="btn btn-sm" data-trash-restore="${escapeHtml(item.store)}::${escapeHtml(item.id)}">Restore</button>
              <button type="button" class="btn btn-sm btn-danger" data-trash-purge="${escapeHtml(item.store)}::${escapeHtml(item.id)}">Delete permanently</button>
            </span>
          </div>`).join("");
  }

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Review</p>
        <h1 class="page-title">Waiting for you</h1>
        <p class="page-lead">Nothing changes in your library until you approve it.</p>
      </div>
    </div>
    <div class="tabs">
      <button type="button" class="tab-btn ${reviewTab === "saved" ? "active" : ""}" data-rtab="saved">Saved for later (${savedForLater.length})</button>
      <button type="button" class="tab-btn ${reviewTab === "conflicts" ? "active" : ""}" data-rtab="conflicts">Import conflicts (${conflicts.length})</button>
      <button type="button" class="tab-btn ${reviewTab === "trash" ? "active" : ""}" data-rtab="trash">Trash (${trashedSources.length + trashedNotes.length})</button>
    </div>
    ${bodyHtml}
  `;

  root.querySelectorAll("[data-rtab]").forEach((b) => b.addEventListener("click", () => {
    reviewTab = b.getAttribute("data-rtab");
    renderReview(root);
  }));
  root.querySelectorAll("[data-resolve-conflict]").forEach((b) => b.addEventListener("click", async () => {
    const cid = b.getAttribute("data-resolve-conflict");
    const choice = b.getAttribute("data-choice");
    const item = state.reviewItems.find((r) => r.id === cid);
    if (!item) return;
    if (choice === "incoming" && item.targetType === "sources" && item.proposal?.incoming) {
      await saveSource(item.proposal.incoming);
    } else if (choice === "incoming" && item.targetType === "notes" && item.proposal?.incoming) {
      await saveNote(item.proposal.incoming);
    }
    await saveReviewItem({ ...item, status: "resolved", decisionNote: choice, decidedAt: new Date().toISOString() });
    await appendReviewLog({ reviewItemId: cid, action: "resolve_conflict_" + choice });
    await refreshState();
    showToast("Conflict resolved.");
    renderReview(root);
  }));
  root.querySelectorAll("[data-trash-restore]").forEach((b) => b.addEventListener("click", async () => {
    const [store, id] = b.getAttribute("data-trash-restore").split("::");
    await restoreFromTrash(store, id);
    await refreshState();
    showToast("Restored from Trash.");
    renderReview(root);
  }));
  root.querySelectorAll("[data-trash-purge]").forEach((b) => b.addEventListener("click", async () => {
    const [store, id] = b.getAttribute("data-trash-purge").split("::");
    await purgeFromTrash(store, id);
    await refreshState();
    showToast("Deleted permanently.");
    renderReview(root);
  }));
}

async function renderSettings(root) {
  setActiveNav("settings");
  const storage = await getStorageStatus();
  const bookmarkletHref = buildBookmarkletHref(window.location.origin + window.location.pathname);
  const textSize = state.meta.settings?.textSize || "default";

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Settings</p>
        <h1 class="page-title">Settings &amp; backup</h1>
        <p class="page-lead">Your library lives on this device only. Keep a backup file to protect it or move it between phone and PC.</p>
      </div>
    </div>

    <div class="card">
      <h2 style="margin-top:0;">Demo mode</h2>
      <p>Demo mode uses a completely separate local database so you can explore realistic GP guidelines, notes, flashcards and review items without touching your real library.</p>
      <div class="row-actions">
        <button type="button" class="btn ${isDemoMode() ? "btn-primary" : ""}" id="settings-demo-toggle">${isDemoMode() ? "Switch off Demo mode" : "Turn Demo mode on"}</button>
        <button type="button" class="btn" id="settings-demo-reset">Reset demo library</button>
      </div>
    </div>

    <div class="card">
      <h2 style="margin-top:0;">Storage &amp; PDF limits</h2>
      <p><strong>Location:</strong> This device only (IndexedDB). No cloud sync.</p>
      <p><strong>PDFs stored:</strong> ${storage.pdfCount} file${storage.pdfCount === 1 ? "" : "s"} (${formatBytes(storage.totalPdfBytes)}) · Per-file limit: 100 MB · Total warning: 1 GB.</p>
      ${storage.estimateAvailable ? `<p><strong>Browser storage estimate:</strong> ${formatBytes(storage.usage)} used of ${formatBytes(storage.quota)} (${formatBytes(storage.remaining)} remaining)</p>` : ""}
      ${storage.overTotalWarn ? '<div class="card card-warn">Total stored PDFs exceed 1 GB. Consider using Library-only backups and copying PDFs separately.</div>' : ""}
      <p class="field-hint">Never enter patient details. The Neuron is for reference and study only.</p>
    </div>

    <div class="card">
      <h2 style="margin-top:0;">Export backup (plain JSON, not encrypted)</h2>
      ${isDemoMode() ? '<div class="card card-warn" id="demo-export-notice" role="status"><strong>Backup export is disabled in Demo mode</strong> so demo items never mix into your real backup. Switch off Demo mode to export your real library.</div>' : '<p class="field-hint" style="margin-bottom:var(--space-3);">Both files are plain JSON and are not encrypted. Keep them in a private folder you control.</p>'}
      <div class="grid-2">
        <div class="card card-alt">
          <h3 style="margin-top:0;">Full backup (includes PDFs)</h3>
          <p class="muted">Complete library, notes, locators, study history and local PDF files.</p>
          <button type="button" class="btn btn-primary" id="export-full-btn" ${isDemoMode() ? "disabled" : ""}>Export full backup</button>
        </div>
        <div class="card card-alt">
          <h3 style="margin-top:0;">Library-only backup (no PDFs)</h3>
          <p class="muted">Small file without PDF bytes (incomplete for PDFs — lists file hashes to re-attach).</p>
          <button type="button" class="btn" id="export-lib-btn" ${isDemoMode() ? "disabled" : ""}>Export library-only backup</button>
        </div>
      </div>
    </div>

    <div class="card">
      <h2 style="margin-top:0;">Import backup</h2>
      <div class="field">
        <label for="import-file-input">Choose a v1 or v2 JSON backup file</label>
        <input id="import-file-input" class="input" type="file" accept="application/json,.json">
      </div>
      <div id="import-preview-box" hidden></div>
      <div id="import-error-box" class="card card-warn" role="alert" hidden></div>
    </div>

    <div class="card">
      <h2 style="margin-top:0;">Quick save bookmarklet (desktop)</h2>
      <p class="muted">Drag to your bookmarks bar to save any webpage. On login-only sites (eTG, AMH, RACGP GP Learning), selected text is never copied — only the link and title.</p>
      <a href="${escapeHtml(bookmarkletHref)}" class="btn btn-sm" id="bookmarklet-link">Save to The Neuron</a>
    </div>

    <div class="card">
      <h2 style="margin-top:0;">Markdown export &amp; Study intervals</h2>
      <div class="row-actions" style="margin-bottom:var(--space-4);">
        <button type="button" class="btn" id="export-md-btn">Export whole library as Markdown (.md)</button>
      </div>
      <form id="leitner-form" class="row-actions" style="margin-bottom:var(--space-4);">
        <label for="leitner-input">Leitner box intervals (5 numbers, days):</label>
        <input id="leitner-input" class="input" style="max-width:220px;" value="${escapeHtml((state.meta.settings?.leitnerIntervals || DEFAULT_LEITNER_INTERVALS).join(", "))}">
        <button type="submit" class="btn btn-sm">Save intervals</button>
      </form>
      <h2 style="margin-top:0;">Display</h2>
      <div class="row-actions">
        <span>Text size:</span>
        ${["default", "large", "larger"].map((sz) => `<button type="button" class="tab-btn ${textSize === sz ? "active" : ""}" data-text-size="${sz}">${sz.charAt(0).toUpperCase() + sz.slice(1)}</button>`).join("")}
      </div>
    </div>

    ${!isDemoMode() && state.sources.some((s) => s.origin === "sample") ? `
      <div class="card card-alt" id="legacy-sample-card">
        <h2 style="margin-top:0;">Old sample items found</h2>
        <p>Your real library still contains ${state.sources.filter((s) => s.origin === "sample").length} sample item(s) from an earlier version. Demo mode now lives in its own separate database. You can remove those old sample items without touching your own saved items.</p>
        <button type="button" class="btn" id="settings-remove-legacy-sample">Remove old sample items</button>
      </div>
    ` : ""}

    <div class="card">
      <h2 style="margin-top:0;">Reset local data</h2>
      <div class="row-actions">
        <button type="button" class="btn btn-danger" id="settings-clear-all">${isDemoMode() ? "Reset demo library" : "Clear all local data"}</button>
      </div>
    </div>
  `;

  function triggerDownload(payload, prefix) {
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = prefix + "-" + new Date().toISOString().slice(0, 10) + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  root.querySelector("#export-full-btn")?.addEventListener("click", async () => {
    const payload = await buildFullBackupPayload();
    triggerDownload(payload, "the-neuron-backup");
    await refreshState();
    showToast(payload.overSizeWarn ? "Full backup exported (over 100 MB — consider Library-only for frequent copies)." : "Full backup exported.");
  });

  root.querySelector("#export-lib-btn")?.addEventListener("click", async () => {
    const payload = await buildLibraryBackupPayload();
    triggerDownload(payload, "the-neuron-library");
    await refreshState();
    showToast(payload.incompleteForPdfs ? "Library-only backup exported (excludes PDF files)." : "Backup exported.");
  });

  root.querySelector("#import-file-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    const prevBox = root.querySelector("#import-preview-box");
    const errBox = root.querySelector("#import-error-box");
    prevBox.hidden = true;
    errBox.hidden = true;
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const v = validateBackupPayload(raw);
      if (!v.ok) {
        errBox.textContent = v.error;
        errBox.hidden = false;
        return;
      }
      const prev = await previewBackupImport(v.data);
      prevBox.hidden = false;
      prevBox.innerHTML = `
        <div class="card card-alt">
          <p><strong>Backup v${prev.sourceVersion} (${prev.backupKind})</strong> · Exported: ${formatDateShort(prev.exportedAt)}</p>
          <p>Topics: ${prev.counts.topics} · Sources: ${prev.counts.sources} · Notes: ${prev.counts.notes} · PDFs included: ${prev.counts.includedPdfs} · Missing PDFs: ${prev.counts.missingPdfs}</p>
          <p class="field-hint">Merge (default) keeps both sides if both changed the same item. Replace overwrites this device's library.</p>
          <div class="row-actions">
            <button type="button" class="btn btn-primary" id="imp-merge-btn">Merge (recommended)</button>
            <button type="button" class="btn btn-danger" id="imp-replace-btn">Replace library</button>
          </div>
        </div>`;
      prevBox.querySelector("#imp-merge-btn")?.addEventListener("click", async () => {
        errBox.hidden = true;
        try {
          const r = await restoreBackup(v.data, "merge");
          await refreshState();
          showToast("Merged: " + r.added + " added, " + r.updated + " updated, " + r.conflicts + " conflicts.");
          renderSettings(root);
        } catch (err) {
          errBox.textContent = "Merge failed (existing library unchanged): " + (err?.message || String(err));
          errBox.hidden = false;
        }
      });
      prevBox.querySelector("#imp-replace-btn")?.addEventListener("click", () => {
        errBox.hidden = true;
        const curSourcesCount = state.sources.filter((s) => !s.deletedAt).length;
        const curNotesCount = state.notes.filter((n) => !n.deletedAt).length;
        let confirmBox = prevBox.querySelector("#imp-replace-confirm");
        if (!confirmBox) {
          confirmBox = document.createElement("div");
          confirmBox.id = "imp-replace-confirm";
          confirmBox.className = "card card-warn";
          confirmBox.setAttribute("role", "alertdialog");
          confirmBox.style.marginTop = "12px";
          confirmBox.innerHTML = `
            <p style="margin:0 0 8px;"><strong>Replace this device's library?</strong> This will overwrite ${curSourcesCount} sources and ${curNotesCount} notes on this device.</p>
            <div class="row-actions">
              <button type="button" class="btn" id="imp-download-first-btn">Download current library first</button>
              <button type="button" class="btn btn-danger" id="imp-confirm-replace-btn">Confirm replace library</button>
              <button type="button" class="btn" id="imp-cancel-replace-btn">Cancel</button>
            </div>`;
          prevBox.appendChild(confirmBox);
          confirmBox.querySelector("#imp-download-first-btn")?.addEventListener("click", async () => {
            const payload = await buildLibraryBackupPayload();
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "the-neuron-before-replace-" + new Date().toISOString().slice(0, 10) + ".json";
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 2000);
            showToast("Current library downloaded.");
          });
          confirmBox.querySelector("#imp-cancel-replace-btn")?.addEventListener("click", () => confirmBox.remove());
          confirmBox.querySelector("#imp-confirm-replace-btn")?.addEventListener("click", async () => {
            errBox.hidden = true;
            try {
              await restoreBackup(v.data, "replace");
              await refreshState();
              showToast("Library replaced from backup.");
              renderSettings(root);
            } catch (err) {
              errBox.textContent = "Replace failed (existing library unchanged): " + (err?.message || String(err));
              errBox.hidden = false;
            }
          });
        }
      });
    } catch (err) {
      errBox.textContent = "Could not read backup file: " + (err?.message || String(err));
      errBox.hidden = false;
    }
  });

  root.querySelector("#export-md-btn")?.addEventListener("click", () => {
    const md = buildLibraryMarkdown(state, null);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "the-neuron-library-" + new Date().toISOString().slice(0, 10) + ".md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    showToast("Library exported as Markdown.");
  });
  root.querySelector("#leitner-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nums = (root.querySelector("#leitner-input").value || "").split(",").map((x) => Number(x.trim())).filter((n) => Number.isFinite(n) && n >= 1);
    if (nums.length !== 5) { showToast("Enter 5 positive numbers (e.g. 1, 3, 7, 16, 35)."); return; }
    const next = { ...(state.meta.settings || {}), leitnerIntervals: nums };
    await setMeta("settings", next);
    await refreshState();
    showToast("Study intervals saved.");
  });
  root.querySelectorAll("[data-text-size]").forEach((b) => b.addEventListener("click", async () => {
    const next = { ...(state.meta.settings || {}), textSize: b.getAttribute("data-text-size") };
    await setMeta("settings", next);
    await refreshState();
    renderSettings(root);
  }));

  root.querySelector("#settings-demo-toggle")?.addEventListener("click", async () => {
    const next = !isDemoMode();
    setDemoMode(next);
    await refreshState();
    showToast(next ? "Demo mode switched on." : "Demo mode switched off — showing your real library.");
    renderSettings(root);
  });

  root.querySelector("#settings-demo-reset")?.addEventListener("click", async () => {
    await resetDemoDatabase();
    await refreshState();
    showToast("Demo library reset.");
    renderSettings(root);
  });

  root.querySelector("#settings-remove-legacy-sample")?.addEventListener("click", async () => {
    const res = await removeLegacySampleItems();
    await refreshState();
    showToast("Removed " + res.removedSources + " old sample item(s). Your real items are untouched.");
    renderSettings(root);
  });

  root.querySelector("#settings-clear-all")?.addEventListener("click", async () => {
    if (isDemoMode()) {
      await resetDemoDatabase();
      await refreshState();
      showToast("Demo library reset.");
    } else {
      await clearAllData({ keepStarterTopics: true });
      await refreshState();
      showToast("Local library cleared.");
    }
    renderSettings(root);
  });
}

function renderGlossary(root) {
  setActiveNav("library");
  root.innerHTML = `
    <div class="page-header">
      <div><p class="page-eyebrow">Library ${icon("chevron-right", { size: 14 })} Glossary</p><h1 class="page-title">Glossary &amp; synonyms</h1></div>
    </div>
    <div class="item-list">
      ${state.glossary.length === 0 ? '<div class="card"><p class="muted">No glossary entries yet.</p></div>' : state.glossary.map((g) => `
        <div class="card">
          <strong>${escapeHtml(g.term)}</strong> ${g.abbreviation ? '<span class="badge badge-info">' + escapeHtml(g.abbreviation) + '</span>' : ""}
          <p class="muted" style="margin:6px 0 0;">${escapeHtml(g.definition || "")}</p>
        </div>`).join("")}
    </div>
  `;
}

function renderMore(root) {
  setActiveNav("more");
  root.innerHTML = `
    <div class="page-header"><div><p class="page-eyebrow">More</p><h1 class="page-title">All sections</h1></div></div>
    <div class="card card-alt">
      <div class="row-actions" style="justify-content:space-between;">
        <span><strong>Demo mode:</strong> ${isDemoMode() ? "On (separate demo database)" : "Off (your real library)"}</span>
        <button type="button" class="btn btn-sm ${isDemoMode() ? "btn-primary" : ""}" id="more-demo-toggle">${isDemoMode() ? "Switch off demo" : "Turn on demo"}</button>
      </div>
    </div>
    <div class="item-list">
      <a href="#/search" class="btn">Search library</a>
      <a href="#/ask" class="btn">Ask your library</a>
      <a href="#/progress" class="btn">Progress</a>
      <a href="#/glossary" class="btn">Glossary &amp; synonyms</a>
      <a href="#/relationships" class="btn">Relationship list</a>
      <a href="#/settings" class="btn">Settings &amp; backup</a>
      <a href="#/help" class="btn">Help &amp; setup</a>
    </div>
  `;
  root.querySelector("#more-demo-toggle")?.addEventListener("click", async () => {
    const next = !isDemoMode();
    setDemoMode(next);
    await refreshState();
    showToast(next ? "Demo mode switched on." : "Demo mode switched off — showing your real library.");
    renderMore(root);
  });
}

function renderHelp(root) {
  setActiveNav("settings");
  root.innerHTML = `
    <div class="page-header"><div><p class="page-eyebrow">Help</p><h1 class="page-title">Using The Neuron</h1></div></div>
    <div class="card">
      <h2 style="margin-top:0;">Saving from Android</h2>
      <p>Install The Neuron from Chrome (Menu ${icon("arrow-right", { size: 14 })} Install app). Then tap Share on any webpage and pick The Neuron to save in 1 tap.</p>
      <h2>Moving data between phone and PC</h2>
      <p>All data stays on this device only. Export a JSON backup in Settings &amp; backup and import it on your other device using Merge.</p>
      <h2>Upgrading from the earlier version</h2>
      <p>On current browsers, opening this version copies the earlier library on this device automatically. Older browsers that cannot list stored databases will not copy it automatically: export a backup file from the earlier version, then import that backup here in Settings &amp; backup.</p>
      <h2>Privacy boundary</h2>
      <p>Never enter patient names, dates of birth, Medicare numbers, or identifiable details.</p>
    </div>
  `;
}

let routeCleanup = null;

function makeViewCtx() {
  return {
    refresh: refreshState,
    toast: showToast,
    renderSourceRow,
    renderNoteCard,
    reviewTab,
    setReviewTab: (t) => { reviewTab = t; },
    getSearchQuery: () => searchQuery,
    setSearchQuery: (q) => { searchQuery = q; }
  };
}

function renderRoute() {
  if (typeof routeCleanup === "function") { try { routeCleanup(); } catch {} routeCleanup = null; }
  document.body.classList.remove("study-session-active");
  const root = document.getElementById("view-root");
  const hash = (location.hash || "#/home").replace(/^#/, "");
  const [pathPart, queryPart] = hash.split("?");
  document.body.classList.toggle("page-no-fab", pathPart === "/capture" || pathPart === "/settings");
  const params = new URLSearchParams(queryPart || "");
  const ctx = makeViewCtx();

  if (pathPart === "/home" || pathPart === "/" || pathPart === "") renderHome(root);
  else if (pathPart === "/library") { setActiveNav("library"); renderLibraryView(root, state, ctx); }
  else if (pathPart.startsWith("/topic/")) renderTopicDetail(root, decodeURIComponent(pathPart.slice(7)));
  else if (pathPart.startsWith("/source/")) { setActiveNav("library"); renderSourceDetailView(root, decodeURIComponent(pathPart.slice(8)), state, ctx); }
  else if (pathPart === "/capture") {
    setActiveNav("capture");
    renderCaptureView(root, state, {
      isSheet: false,
      prefill: { mode: params.get("mode") || "later", type: params.get("type") || undefined, topicIds: params.get("topic") ? [params.get("topic")] : [] },
      onSaved: async (_saved, msg) => { await refreshState(); showToast(msg || "Saved"); location.hash = "#/home"; }
    });
  }
  else if (pathPart === "/search") renderSearch(root);
  else if (pathPart === "/ask") { setActiveNav("ask"); renderAskView(root, state, ctx); }
  else if (pathPart === "/review" || pathPart === "/inbox") { setActiveNav("review"); renderReviewView(root, state, ctx); }
  else if (pathPart === "/settings") renderSettings(root);
  else if (pathPart === "/glossary") { setActiveNav("library"); renderGlossaryView(root, state, ctx); }
  else if (pathPart === "/relationships") { setActiveNav("library"); renderRelationshipsView(root, state, ctx); }
  else if (pathPart === "/study") { setActiveNav("study"); routeCleanup = renderStudyView(root, state, ctx, params.get("topic") || null); }
  else if (pathPart === "/progress") { setActiveNav("progress"); renderProgressView(root, state, ctx); }
  else if (pathPart === "/more") renderMore(root);
  else if (pathPart === "/help") renderHelp(root);
  else renderHome(root);
}

// Global click handler for opening stored PDFs via local blob URL (zero external calls)
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-open-pdf]");
  if (!btn) return;
  const attId = btn.getAttribute("data-open-pdf");
  const att = await getAttachmentBlob(attId);
  if (!att || !att.blob) {
    showToast("PDF file is not on this device.");
    return;
  }
  const url = URL.createObjectURL(att.blob);
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});

// Single-key "/" search shortcut disabled while typing (WCAG 2.1.4)
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (document.activeElement?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select" || document.activeElement?.isContentEditable) return;
  e.preventDefault();
  location.hash = "#/search";
  setTimeout(() => document.getElementById("search-input")?.focus(), 40);
});

async function boot() {
  onDatabaseVersionChange(() => {
    const b = document.getElementById("update-banner");
    if (b) b.hidden = false;
  });
  onDatabaseBlocked(() => {
    const b = document.getElementById("update-banner");
    if (b) b.hidden = false;
  });
  document.getElementById("reload-app-btn")?.addEventListener("click", () => window.location.reload());

  function updateOnline() {
    const b = document.getElementById("offline-banner");
    if (b) b.hidden = navigator.onLine !== false;
  }
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
  updateOnline();

  document.getElementById("mobile-fab")?.addEventListener("click", () => openCaptureSheet({}));
  document.getElementById("focus-mode-btn")?.addEventListener("click", async () => {
    const next = { ...(state.meta.settings || {}), focusMode: !state.meta.settings?.focusMode };
    await setMeta("settings", next);
    await refreshState();
  });
  document.getElementById("header-demo-btn")?.addEventListener("click", async () => {
    const next = !isDemoMode();
    setDemoMode(next);
    await refreshState();
    showToast(next ? "Demo mode switched on." : "Demo mode switched off — showing your real library.");
    renderRoute();
  });
  document.getElementById("demo-off-btn")?.addEventListener("click", async () => {
    setDemoMode(false);
    await refreshState();
    showToast("Demo mode switched off — showing your real library.");
    renderRoute();
  });
  document.getElementById("demo-reset-btn")?.addEventListener("click", async () => {
    await resetDemoDatabase();
    await refreshState();
    showToast("Demo library reset.");
    renderRoute();
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  try {
    const startDemo = await shouldStartInDemoMode();
    setDemoMode(startDemo, { persist: startDemo });
    await ensureReady();
    await refreshState();
  } catch (err) {
    const b = document.getElementById("migration-error-banner");
    const t = document.getElementById("migration-error-text");
    if (b && t) {
      t.textContent = "Could not initialise local library: " + (err?.message || String(err));
      b.hidden = false;
    }
    document.getElementById("retry-migration-btn")?.addEventListener("click", () => {
      resetDbConnection();
      window.location.reload();
    });
    return;
  }

  window.addEventListener("hashchange", renderRoute);
  renderRoute();

  // Handle Android share_target GET params (?title=...&text=...&url=...&source_app=...&shared_file=1)
  const shared = parseShareTargetParams(window.location.search);
  if (shared) {
    try { history.replaceState(null, "", window.location.pathname + window.location.hash); } catch {}
    openCaptureSheet({
      shareKind: shared.kind,
      url: shared.url,
      title: shared.title,
      text: shared.text,
      sourceApp: shared.sourceApp,
      mode: "later"
    });
  }
}

boot();
