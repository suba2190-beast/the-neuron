// P2c module: Library chapter/topic editor & reorder, full Source detail editing/locators/history,
// Glossary editor, Relationship list editor, and Markdown export.
// Zero external calls. No personal names.

import {
  saveTopic, deleteTopic, reorderTopics, saveSource, saveNote,
  saveGlossaryTerm, deleteGlossaryTerm, saveRelation, deleteRelation,
  moveToTrash, flagSourceStale, proposeSourceRemoval, savePdfAttachment, generateId
} from "./db.js?v=2";
import { isRestrictedSource, detectPatientDataWarning, buildVideoTimestampUrl } from "./restricted.js";
import { escapeHtml } from "./search.js?v=2";
import { icon } from "./icons.js?v=2";

function formatBytes(b) {
  if (!b || b <= 0) return "0 B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
  return (b / (1024 * 1024)).toFixed(1) + " MB";
}

// ---------- Markdown Export (FR-29) ----------
export function buildLibraryMarkdown(state, topicId = null) {
  const activeTopics = state.topics.filter((t) => !t.deletedAt);
  const activeSources = state.sources.filter((s) => !s.deletedAt && s.approvalState === "approved");
  const activeNotes = state.notes.filter((n) => !n.deletedAt);

  const targetTopics = topicId
    ? activeTopics.filter((t) => t.id === topicId)
    : activeTopics.sort((a, b) => (a.order || 99) - (b.order || 99));

  const lines = [
    "# The Neuron — Exported Library",
    "",
    "Exported on " + new Date().toISOString().slice(0, 10) + ". Reference locators and personal notes only — check original guidelines.",
    ""
  ];

  for (const t of targetTopics) {
    lines.push("## " + t.name);
    if (t.description) lines.push(t.description, "");
    const tSources = activeSources.filter((s) => (s.topicIds || []).includes(t.id));
    if (tSources.length === 0) {
      lines.push("_No approved sources in this topic._", "");
    } else {
      for (const s of tSources) {
        const locs = (s.locators || []).map((l) => l.value).filter(Boolean).join("; ");
        lines.push("- **" + s.title + "** (" + s.type.toUpperCase() + ", " + (s.publisher || "unknown") + ", Jurisdiction: " + (s.jurisdiction || "unknown") + ", Date: " + (s.publicationDate || "unknown") + ")");
        if (s.url) lines.push("  - Link: " + s.url);
        if (locs) lines.push("  - Locator: " + locs);
        if (s.excerpt?.text && !isRestrictedSource(s)) lines.push("  - Permitted excerpt: " + s.excerpt.text);
      }
      lines.push("");
    }
    const tNotes = activeNotes.filter((n) => n.topicId === t.id || tSources.some((s) => s.id === n.sourceId));
    if (tNotes.length > 0) {
      lines.push("### Personal notes (not published guidance)");
      for (const n of tNotes) {
        lines.push("- [" + (n.kind === "pearl" ? "Personal pearl" : "Personal note") + "] " + n.text);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

// ---------- Library with Chapter/Topic Editing & Reordering ----------
export function renderLibraryView(root, state, ctx) {
  let editMode = false;
  let editingTopicId = null;

  function render() {
    const activeTopics = state.topics.filter((t) => !t.deletedAt).sort((a, b) => (a.order || 99) - (b.order || 99));
    const activeSources = state.sources.filter((s) => !s.deletedAt);
    const topLevel = activeTopics.filter((t) => !t.parentId);

    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow">Library</p>
          <h1 class="page-title">Chapters</h1>
          <p class="page-lead">Book-style chapters and subtopics. One canonical source can sit in several topics.</p>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-sm ${editMode ? "btn-primary" : ""}" id="lib-toggle-edit">${editMode ? "Done editing" : "Edit & reorder"}</button>
          <a href="#/glossary" class="btn btn-sm">Glossary &amp; synonyms</a>
          <a href="#/relationships" class="btn btn-sm">Relationship list</a>
        </div>
      </div>

      ${editMode ? `
        <form id="lib-add-topic-form" class="card card-alt">
          <h2 style="margin-top:0;">Add chapter or subtopic</h2>
          <div class="grid-2">
            <div class="field">
              <label for="new-topic-name">Name</label>
              <input id="new-topic-name" class="input" type="text" placeholder="e.g. Respiratory or Asthma" required>
            </div>
            <div class="field">
              <label for="new-topic-parent">Parent chapter (optional)</label>
              <select id="new-topic-parent" class="select">
                <option value="">Top-level chapter</option>
                ${topLevel.map((ch) => `<option value="${escapeHtml(ch.id)}">${escapeHtml(ch.name)}</option>`).join("")}
              </select>
            </div>
          </div>
          <div class="field">
            <label for="new-topic-desc">Description (optional)</label>
            <input id="new-topic-desc" class="input" type="text" placeholder="Short overview">
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Add topic</button>
        </form>
      ` : ""}

      <div class="item-list">
        ${topLevel.length === 0 ? '<div class="card"><p class="muted">No chapters yet. Click Edit & reorder to add one.</p></div>' : topLevel.map((ch, idx) => {
          const children = activeTopics.filter((t) => t.parentId === ch.id);
          const chCount = activeSources.filter((s) => (s.topicIds || []).includes(ch.id) || children.some((c) => (s.topicIds || []).includes(c.id))).length;
          const isEditingThis = editingTopicId === ch.id;
          return `
            <section class="card">
              ${isEditingThis ? `
                <form class="lib-edit-form" data-edit-id="${escapeHtml(ch.id)}">
                  <div class="field"><label>Chapter name</label><input class="input" name="name" value="${escapeHtml(ch.name)}" required></div>
                  <div class="field"><label>Description</label><input class="input" name="description" value="${escapeHtml(ch.description || "")}"></div>
                  <div class="row-actions">
                    <button type="submit" class="btn btn-primary btn-sm">Save</button>
                    <button type="button" class="btn btn-sm" data-cancel-edit>Cancel</button>
                  </div>
                </form>
              ` : `
                <div class="row-actions" style="justify-content:space-between;">
                  <h2 style="margin:0;"><a href="#/topic/${encodeURIComponent(ch.id)}" class="footer-link">${String(idx + 1).padStart(2, "0")} · ${escapeHtml(ch.name)}</a></h2>
                  <span class="row-actions">
                    <span class="badge badge-info">${chCount} source${chCount === 1 ? "" : "s"}</span>
                    ${editMode ? `
                      <button type="button" class="btn btn-sm" data-move-up="${escapeHtml(ch.id)}" ${idx === 0 ? "disabled" : ""} aria-label="Move chapter up">${icon("arrow-up", { size: 15 })}</button>
                      <button type="button" class="btn btn-sm" data-move-down="${escapeHtml(ch.id)}" ${idx === topLevel.length - 1 ? "disabled" : ""} aria-label="Move chapter down">${icon("arrow-down", { size: 15 })}</button>
                      <button type="button" class="btn btn-sm" data-start-edit="${escapeHtml(ch.id)}">Edit</button>
                      <button type="button" class="btn btn-sm btn-danger" data-del-topic="${escapeHtml(ch.id)}">Delete</button>
                    ` : ""}
                  </span>
                </div>
                ${ch.description ? `<p class="muted" style="margin:6px 0 12px;">${escapeHtml(ch.description)}</p>` : ""}
              `}
              ${children.length > 0 ? `
                <div class="row-actions" style="margin-top:8px;">
                  ${children.map((c, cidx) => `
                    <span class="row-actions">
                      <a href="#/topic/${encodeURIComponent(c.id)}" class="btn btn-sm">${escapeHtml(c.name)}</a>
                      ${editMode ? `
                        <button type="button" class="btn btn-sm" data-move-child-up="${escapeHtml(ch.id)}::${escapeHtml(c.id)}" ${cidx === 0 ? "disabled" : ""} aria-label="Move subtopic up">${icon("arrow-up", { size: 15 })}</button>
                        <button type="button" class="btn btn-sm btn-danger" data-del-topic="${escapeHtml(c.id)}" aria-label="Delete subtopic">${icon("x", { size: 15 })}</button>
                      ` : ""}
                    </span>
                  `).join("")}
                </div>` : ""}
            </section>
          `;
        }).join("")}
      </div>
    `;

    root.querySelector("#lib-toggle-edit")?.addEventListener("click", () => { editMode = !editMode; editingTopicId = null; render(); });
    root.querySelector("#lib-add-topic-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = root.querySelector("#new-topic-name").value.trim();
      const parentId = root.querySelector("#new-topic-parent").value || null;
      const description = root.querySelector("#new-topic-desc").value.trim();
      if (!name) return;
      await saveTopic({ name, parentId, description, order: topLevel.length + 1 });
      await ctx.refresh();
      ctx.toast("Topic added.");
      render();
    });
    root.querySelectorAll("[data-start-edit]").forEach((b) => b.addEventListener("click", () => {
      editingTopicId = b.getAttribute("data-start-edit");
      render();
    }));
    root.querySelectorAll("[data-cancel-edit]").forEach((b) => b.addEventListener("click", () => {
      editingTopicId = null;
      render();
    }));
    root.querySelectorAll(".lib-edit-form").forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const id = f.getAttribute("data-edit-id");
      const name = f.querySelector('[name="name"]').value.trim();
      const description = f.querySelector('[name="description"]').value.trim();
      await saveTopic({ id, name, description });
      editingTopicId = null;
      await ctx.refresh();
      ctx.toast("Chapter updated.");
      render();
    }));
    root.querySelectorAll("[data-move-up]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.getAttribute("data-move-up");
      const ids = topLevel.map((t) => t.id);
      const i = ids.indexOf(id);
      if (i > 0) { [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; await reorderTopics(ids); await ctx.refresh(); render(); }
    }));
    root.querySelectorAll("[data-move-down]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.getAttribute("data-move-down");
      const ids = topLevel.map((t) => t.id);
      const i = ids.indexOf(id);
      if (i >= 0 && i < ids.length - 1) { [ids[i], ids[i + 1]] = [ids[i + 1], ids[i]]; await reorderTopics(ids); await ctx.refresh(); render(); }
    }));
    root.querySelectorAll("[data-move-child-up]").forEach((b) => b.addEventListener("click", async () => {
      const [pid, cid] = b.getAttribute("data-move-child-up").split("::");
      const kids = activeTopics.filter((t) => t.parentId === pid).map((t) => t.id);
      const i = kids.indexOf(cid);
      if (i > 0) { [kids[i - 1], kids[i]] = [kids[i], kids[i - 1]]; await reorderTopics(kids); await ctx.refresh(); render(); }
    }));
    root.querySelectorAll("[data-del-topic]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.getAttribute("data-del-topic");
      await deleteTopic(id);
      await ctx.refresh();
      ctx.toast("Topic moved to Trash (sources kept).");
      render();
    }));
  }

  render();
}

// ---------- Full Source Detail (Screen 16) ----------
export function renderSourceDetailView(root, sourceId, state, ctx) {
  let editingMeta = false;
  let editingNoteId = null;
  let editingLocId = null;

  function render() {
    const s = state.sources.find((x) => x.id === sourceId);
    if (!s) {
      root.innerHTML = '<div class="card"><h1>Source not found</h1><a href="#/library" class="btn">Back to Library</a></div>';
      return;
    }
    const activeTopics = state.topics.filter((t) => !t.deletedAt);
    const linkedTopics = activeTopics.filter((t) => (s.topicIds || []).includes(t.id));
    const notes = state.notes.filter((n) => !n.deletedAt && n.sourceId === s.id);
    const att = s.attachmentId ? state.attachments.find((a) => a.id === s.attachmentId) : null;
    const hasLocalPdf = Boolean(att && !att.missingOnDevice && !att.demoPlaceholder);
    const isDemoPdf = Boolean(att && att.demoPlaceholder);
    const history = state.reviewLog.filter((l) => l.sourceId === s.id).sort((a, b) => (b.at || "").localeCompare(a.at || ""));
    const restricted = isRestrictedSource(s);
    let openUrl = s.url || "";
    if (openUrl) {
      const videoLoc = (s.locators || []).find((l) => l.kind === "video_time" && typeof l.startSec === "number");
      const startSec = typeof s.video?.startSec === "number" ? s.video.startSec : (videoLoc ? videoLoc.startSec : null);
      if (s.type === "video" && typeof startSec === "number") {
        openUrl = buildVideoTimestampUrl(openUrl, startSec) || openUrl;
      } else {
        const anchorLoc = (s.locators || []).find((l) => l.kind === "anchor" || (typeof l.value === "string" && l.value.trim().startsWith("#")));
        if (anchorLoc && typeof anchorLoc.value === "string" && anchorLoc.value.trim().startsWith("#") && !openUrl.includes("#")) {
          openUrl = openUrl + anchorLoc.value.trim();
        }
      }
    }

    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow">Source detail · ${escapeHtml(s.type.toUpperCase())}</p>
          <h1 class="page-title">${escapeHtml(s.title)}</h1>
        </div>
        <div class="row-actions">
          ${s.type === "pdf" && hasLocalPdf ? `<button type="button" class="btn btn-primary" data-open-pdf="${escapeHtml(s.attachmentId)}">Open PDF</button>` : ""}
          ${openUrl ? `<a href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">Open original ${icon("external-link", { size: 15 })}</a>` : ""}
          <button type="button" class="btn" id="src-edit-toggle">${editingMeta ? "Cancel edit" : "Edit metadata"}</button>
          <button type="button" class="btn btn-danger" id="src-trash-btn">Move to Trash</button>
        </div>
      </div>

      <div class="grid-topic">
        <section>
          ${editingMeta ? `
            <form id="src-meta-form" class="card">
              <h2 style="margin-top:0;">Edit source metadata</h2>
              <div class="field"><label for="ed-title">Title</label><input id="ed-title" class="input" value="${escapeHtml(s.title)}" required></div>
              <div class="grid-2">
                <div class="field"><label for="ed-pub">Publisher</label><input id="ed-pub" class="input" value="${escapeHtml(s.publisher || "")}"></div>
                <div class="field"><label for="ed-auth">Authors</label><input id="ed-auth" class="input" value="${escapeHtml(s.authors || "")}"></div>
              </div>
              <div class="grid-2">
                <div class="field">
                  <label for="ed-jur">Jurisdiction</label>
                  <select id="ed-jur" class="select">
                    <option value="AU" ${s.jurisdiction === "AU" ? "selected" : ""}>AU (Australia)</option>
                    <option value="international" ${s.jurisdiction === "international" ? "selected" : ""}>International</option>
                    <option value="unknown" ${!s.jurisdiction || s.jurisdiction === "unknown" ? "selected" : ""}>Unknown</option>
                  </select>
                </div>
                <div class="field">
                  <label for="ed-read">Reading state</label>
                  <select id="ed-read" class="select">
                    <option value="unread" ${s.readingState === "unread" ? "selected" : ""}>Unread</option>
                    <option value="saved" ${s.readingState === "saved" ? "selected" : ""}>Saved</option>
                    <option value="reviewed" ${s.readingState === "reviewed" ? "selected" : ""}>Reviewed</option>
                  </select>
                </div>
              </div>
              <div class="grid-2">
                <div class="field"><label for="ed-pdate">Publication date</label><input id="ed-pdate" class="input" value="${escapeHtml(s.publicationDate || "unknown")}"></div>
                <div class="field"><label for="ed-udate">Source update date</label><input id="ed-udate" class="input" value="${escapeHtml(s.updatedDate || "unknown")}"></div>
              </div>
              <div class="grid-2">
                <div class="field"><label for="ed-ver">Version label</label><input id="ed-ver" class="input" value="${escapeHtml(s.versionLabel || "")}" placeholder="e.g. 2026 revision"></div>
                <div class="field"><label for="ed-tags">Tags (comma-separated)</label><input id="ed-tags" class="input" value="${escapeHtml((s.tags || []).join(", "))}"></div>
              </div>
              <div class="field">
                <label>Linked topics</label>
                <div class="row-actions">
                  ${activeTopics.map((t) => `
                    <label class="checkbox-row" style="margin-right:12px;">
                      <input type="checkbox" name="ed-topics" value="${escapeHtml(t.id)}" ${(s.topicIds || []).includes(t.id) ? "checked" : ""}>
                      <span>${escapeHtml(t.name)}</span>
                    </label>
                  `).join("")}
                </div>
              </div>
              ${!restricted ? `
                <div class="field">
                  <label for="ed-excerpt">Permitted excerpt (optional)</label>
                  <textarea id="ed-excerpt" class="textarea">${escapeHtml(s.excerpt?.text || "")}</textarea>
                </div>
              ` : '<p class="field-hint">Restricted / login-only source: excerpts are disabled.</p>'}
              <div id="ed-err" class="card card-warn" role="alert" hidden></div>
              <button type="submit" class="btn btn-primary">Save metadata</button>
            </form>
          ` : `
            <div class="card">
              <h2 style="margin-top:0;">Metadata</h2>
              <p><strong>Publisher:</strong> ${escapeHtml(s.publisher || "unknown")} ${s.authors ? " · <strong>Authors:</strong> " + escapeHtml(s.authors) : ""}</p>
              <p><strong>Jurisdiction:</strong> ${escapeHtml(s.jurisdiction || "unknown")} · <strong>Access:</strong> ${escapeHtml(s.accessStatus || "unknown")} · <strong>Reading:</strong> ${escapeHtml(s.readingState || "unread")}</p>
              <p><strong>Published:</strong> ${escapeHtml(s.publicationDate || "unknown")} · <strong>Updated:</strong> ${escapeHtml(s.updatedDate || "unknown")} · <strong>Last checked:</strong> ${s.lastCheckedAt ? escapeHtml(s.lastCheckedAt.slice(0, 10)) : "unknown"}</p>
              ${s.versionLabel ? `<p><strong>Version:</strong> ${escapeHtml(s.versionLabel)}</p>` : ""}
              ${s.book ? `<p><strong>Book:</strong> ${escapeHtml([s.book.author, s.book.edition, s.book.chapter, s.book.page].filter(Boolean).join(" · "))}</p>` : ""}
              ${s.type === "pdf" ? `
                <div class="card card-alt">
                  <p style="margin:0 0 8px;"><strong>Local PDF:</strong> ${isDemoPdf ? "Demo — file not included (" + escapeHtml(att.fileName) + ")" : (hasLocalPdf ? escapeHtml(att.fileName + " (" + formatBytes(att.size) + ")") : ("File not on this device" + (att?.fileName ? " (" + escapeHtml(att.fileName) + ")" : "")))}</p>
                  ${!hasLocalPdf && !isDemoPdf && s.fileHash ? `
                    <label for="reattach-pdf">Re-attach PDF matching hash ${escapeHtml(s.fileHash.slice(0, 12))}…</label>
                    <input id="reattach-pdf" type="file" accept="application/pdf,.pdf" class="input" style="margin-top:6px;">
                  ` : ""}
                </div>` : ""}
              ${s.type === "image" ? `<div class="image-placeholder">${icon("image", { size: 18 })}<span>${escapeHtml(s.image?.description || "External link only — remote images are never loaded.")}</span></div>` : ""}
              ${s.excerpt?.text && !restricted ? `<blockquote class="card card-alt" style="margin:12px 0;"><strong>Permitted excerpt:</strong> ${escapeHtml(s.excerpt.text)}</blockquote>` : ""}
              <p><strong>Topics:</strong> ${linkedTopics.length > 0 ? linkedTopics.map((t) => '<a href="#/topic/' + encodeURIComponent(t.id) + '" class="btn btn-sm">' + escapeHtml(t.name) + '</a>').join(" ") : "Saved for later"}</p>
              ${(s.tags || []).length > 0 ? '<p><strong>Tags:</strong> ' + s.tags.map((t) => '<span class="badge badge-info">' + escapeHtml(t) + '</span>').join(" ") + '</p>' : ""}
            </div>
          `}

          <div class="card">
            <h2 style="margin-top:0;">Locators (${(s.locators || []).length})</h2>
            ${(s.locators || []).length === 0 ? '<p class="muted">No locators added yet.</p>' : (s.locators || []).map((l) => `
              ${editingLocId === l.id ? `
                <form class="row-actions edit-loc-form" data-edit-loc-id="${escapeHtml(l.id)}" style="margin-bottom:8px;">
                  <input name="value" class="input" style="flex:1;min-width:140px;" value="${escapeHtml(l.value || "")}" required>
                  <button type="submit" class="btn btn-primary btn-sm">Save</button>
                  <button type="button" class="btn btn-sm" data-cancel-loc>Cancel</button>
                </form>
              ` : `
                <div class="row-actions" style="justify-content:space-between;margin-bottom:8px;">
                  <span><span class="badge badge-info">${escapeHtml(l.label === "Demo timestamp" ? l.label : l.kind)}</span> <span class="locator-pill">${escapeHtml(l.value)}</span></span>
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm" data-edit-loc="${escapeHtml(l.id)}">Edit</button>
                    <button type="button" class="btn btn-sm btn-danger" data-del-loc="${escapeHtml(l.id)}">Remove</button>
                  </div>
                </div>
              `}
            `).join("")}
            <form id="add-loc-form" class="row-actions" style="margin-top:12px;">
              <select id="loc-kind" class="select" style="max-width:170px;" aria-label="Locator kind">
                <option value="web_section">Web section</option>
                <option value="anchor">Anchor (#id)</option>
                <option value="pdf_page">PDF page</option>
                <option value="book">Book page</option>
                <option value="video_time">Video timestamp</option>
              </select>
              <input id="loc-val" class="input" style="flex:1;" placeholder="e.g. Flowchart 2 or p. 44" required>
              <button type="submit" class="btn btn-sm btn-primary">Add locator</button>
            </form>
          </div>

          <div class="card">
            <h2 style="margin-top:0;">Currency &amp; review actions</h2>
            <p class="field-hint" style="margin-bottom:12px;">Nothing changes on this source until you approve it in Review.</p>
            <div class="row-actions">
              <button type="button" class="btn btn-sm" id="flag-stale-btn">Flag as possibly changed</button>
              <button type="button" class="btn btn-sm" id="propose-remove-btn">Propose removal</button>
            </div>
            ${history.length > 0 ? '<h3 style="margin-top:16px;">Decision history</h3><ul>' + history.map((h) => '<li>' + escapeHtml(h.at.slice(0, 10)) + ' — ' + escapeHtml(h.action) + (h.summary ? ': ' + escapeHtml(h.summary) : '') + '</li>').join("") + '</ul>' : ""}
          </div>
        </section>

        <aside aria-label="Personal notes on this source">
          <h2 style="margin-top:0;">Personal notes</h2>
          ${notes.length === 0 ? '<div class="card card-note"><p style="margin:0;">No personal notes yet.</p></div>' : notes.map((n) => `
            <div class="card card-note">
              <div class="source-meta" style="margin-bottom:6px;">
                <span class="badge badge-note">${n.kind === "pearl" ? "Personal pearl" : "Personal note"}</span>
                <span>Not published guidance</span>
              </div>
              ${editingNoteId === n.id ? `
                <form class="edit-note-form" data-note-id="${escapeHtml(n.id)}">
                  <textarea class="textarea" name="text">${escapeHtml(n.text)}</textarea>
                  <div class="row-actions" style="margin-top:8px;">
                    <button type="submit" class="btn btn-sm btn-primary">Save</button>
                    <button type="button" class="btn btn-sm" data-cancel-note>Cancel</button>
                  </div>
                </form>
              ` : `
                <p style="margin:0 0 8px;">${escapeHtml(n.text)}</p>
                <div class="row-actions">
                  <button type="button" class="btn btn-sm" data-edit-note="${escapeHtml(n.id)}">Edit</button>
                  <button type="button" class="btn btn-sm btn-danger" data-trash-note="${escapeHtml(n.id)}">Delete</button>
                </div>
              `}
            </div>
          `).join("")}
          <form id="src-add-note-form" class="card card-note">
            <div class="field">
              <label for="src-note-text">Add personal note (never enter patient details)</label>
              <textarea id="src-note-text" class="textarea" placeholder="Your own note or clinical pearl…"></textarea>
            </div>
            <div class="field">
              <label for="src-note-kind">Label</label>
              <select id="src-note-kind" class="select">
                <option value="note">Personal note</option>
                <option value="pearl">Personal pearl</option>
              </select>
            </div>
            <div id="src-note-warn" class="card card-warn" role="alert" hidden></div>
            <button type="submit" class="btn btn-sm btn-primary">Save personal note</button>
          </form>
        </aside>
      </div>
    `;

    root.querySelector("#src-edit-toggle")?.addEventListener("click", () => { editingMeta = !editingMeta; render(); });
    root.querySelector("#src-trash-btn")?.addEventListener("click", async () => {
      await moveToTrash("sources", s.id);
      await ctx.refresh();
      ctx.toast("Source moved to Trash.");
      location.hash = "#/review";
    });
    root.querySelector("#src-meta-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const topicIds = Array.from(root.querySelectorAll('input[name="ed-topics"]:checked')).map((el) => el.value);
        const tags = (root.querySelector("#ed-tags").value || "").split(",").map((x) => x.trim()).filter(Boolean);
        const excEl = root.querySelector("#ed-excerpt");
        const excerpt = excEl && excEl.value.trim() ? { text: excEl.value.trim(), permitted: true } : null;
        await saveSource({
          id: s.id,
          title: root.querySelector("#ed-title").value.trim(),
          publisher: root.querySelector("#ed-pub").value.trim(),
          authors: root.querySelector("#ed-auth").value.trim(),
          jurisdiction: root.querySelector("#ed-jur").value,
          readingState: root.querySelector("#ed-read").value,
          publicationDate: root.querySelector("#ed-pdate").value.trim() || "unknown",
          updatedDate: root.querySelector("#ed-udate").value.trim() || "unknown",
          versionLabel: root.querySelector("#ed-ver").value.trim(),
          topicIds,
          tags,
          excerpt
        });
        editingMeta = false;
        await ctx.refresh();
        ctx.toast("Source updated.");
        render();
      } catch (err) {
        const box = root.querySelector("#ed-err");
        box.textContent = err?.message || String(err);
        box.hidden = false;
      }
    });
    root.querySelector("#add-loc-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = root.querySelector("#loc-val").value.trim();
      const kind = root.querySelector("#loc-kind").value;
      if (!val) return;
      const nextLocs = [...(s.locators || []), { id: generateId("loc"), kind, value: val, label: kind, createdAt: new Date().toISOString() }];
      await saveSource({ id: s.id, locators: nextLocs });
      await ctx.refresh();
      ctx.toast("Locator added.");
      render();
    });
    root.querySelectorAll("[data-edit-loc]").forEach((btn) => {
      btn.addEventListener("click", () => { editingLocId = btn.getAttribute("data-edit-loc"); render(); });
    });
    root.querySelectorAll("[data-cancel-loc]").forEach((btn) => {
      btn.addEventListener("click", () => { editingLocId = null; render(); });
    });
    root.querySelectorAll(".edit-loc-form").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const lid = form.getAttribute("data-edit-loc-id");
        const val = (form.querySelector('input[name="value"]').value || "").trim();
        if (!val) return;
        const nextLocs = (s.locators || []).map((l) => l.id === lid ? { ...l, value: val } : l);
        await saveSource({ ...s, locators: nextLocs });
        editingLocId = null;
        await ctx.refresh();
        ctx.toast("Locator updated.");
        render();
      });
    });
    root.querySelectorAll("[data-del-loc]").forEach((b) => b.addEventListener("click", async () => {
      const lid = b.getAttribute("data-del-loc");
      await saveSource({ id: s.id, locators: (s.locators || []).filter((l) => l.id !== lid) });
      await ctx.refresh();
      ctx.toast("Locator removed.");
      render();
    }));
    root.querySelector("#reattach-pdf")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const res = await savePdfAttachment(file, { permissionConfirmed: true });
        await saveSource({ id: s.id, attachmentId: res.attachment.id, fileHash: res.attachment.sha256 });
        await ctx.refresh();
        ctx.toast("PDF re-attached.");
        render();
      } catch (err) {
        ctx.toast(err?.message || "Could not re-attach PDF.");
      }
    });
    root.querySelector("#flag-stale-btn")?.addEventListener("click", async () => {
      await flagSourceStale(s.id, "possibly_changed", "Flagged from source detail for guideline review");
      await ctx.refresh();
      ctx.toast("Flagged for review in Out of date.");
      render();
    });
    root.querySelector("#propose-remove-btn")?.addEventListener("click", async () => {
      await proposeSourceRemoval(s.id, "Proposed for removal from source detail");
      await ctx.refresh();
      ctx.toast("Removal proposal sent to Review.");
      render();
    });
    const noteTa = root.querySelector("#src-note-text");
    const noteWarn = root.querySelector("#src-note-warn");
    noteTa?.addEventListener("input", () => {
      const m = detectPatientDataWarning(noteTa.value);
      if (m) { noteWarn.textContent = m; noteWarn.hidden = false; } else { noteWarn.hidden = true; }
    });
    root.querySelector("#src-add-note-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = (noteTa?.value || "").trim();
      if (!text) return;
      await saveNote({ sourceId: s.id, topicId: s.topicIds?.[0] || null, kind: root.querySelector("#src-note-kind").value, text });
      await ctx.refresh();
      ctx.toast("Personal note saved.");
      render();
    });
    root.querySelectorAll("[data-edit-note]").forEach((b) => b.addEventListener("click", () => { editingNoteId = b.getAttribute("data-edit-note"); render(); }));
    root.querySelectorAll("[data-cancel-note]").forEach((b) => b.addEventListener("click", () => { editingNoteId = null; render(); }));
    root.querySelectorAll(".edit-note-form").forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveNote({ id: f.getAttribute("data-note-id"), text: f.querySelector('[name="text"]').value.trim() });
      editingNoteId = null;
      await ctx.refresh();
      ctx.toast("Personal note updated.");
      render();
    }));
    root.querySelectorAll("[data-trash-note]").forEach((b) => b.addEventListener("click", async () => {
      await moveToTrash("notes", b.getAttribute("data-trash-note"));
      await ctx.refresh();
      ctx.toast("Personal note moved to Trash.");
      render();
    }));
  }

  render();
}

// ---------- Glossary Editor (Screen 17) ----------
export function renderGlossaryView(root, state, ctx) {
  let filter = "all"; // all | abbr | syn
  let query = "";
  let editingId = null;

  function render() {
    const activeTopics = state.topics.filter((t) => !t.deletedAt);
    const topicMap = new Map(activeTopics.map((t) => [t.id, t]));
    const editing = editingId ? state.glossary.find((g) => g.id === editingId) : null;

    const list = state.glossary.filter((g) => {
      if (filter === "abbr" && !g.abbreviation) return false;
      if (filter === "syn" && (!g.synonyms || g.synonyms.length === 0)) return false;
      if (query) {
        const hay = [g.term, g.abbreviation, ...(g.synonyms || []), g.definition].join(" ").toLowerCase();
        if (!hay.includes(query.toLowerCase())) return false;
      }
      return true;
    });

    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow"><a href="#/library" class="footer-link">Library</a> ${icon("chevron-right", { size: 14 })} Glossary</p>
          <h1 class="page-title">Glossary &amp; synonyms</h1>
          <p class="page-lead">Abbreviations and synonyms expand universal search automatically.</p>
        </div>
      </div>

      <form id="gloss-form" class="card">
        <h2 style="margin-top:0;">${editing ? "Edit glossary term" : "Add glossary term"}</h2>
        <div class="grid-2">
          <div class="field"><label for="gl-term">Term</label><input id="gl-term" class="input" value="${escapeHtml(editing?.term || "")}" placeholder="e.g. Thyroid function tests" required></div>
          <div class="field"><label for="gl-abbr">Abbreviation (optional)</label><input id="gl-abbr" class="input" value="${escapeHtml(editing?.abbreviation || "")}" placeholder="e.g. TFT"></div>
        </div>
        <div class="grid-2">
          <div class="field"><label for="gl-syn">Synonyms (comma-separated)</label><input id="gl-syn" class="input" value="${escapeHtml((editing?.synonyms || []).join(", "))}" placeholder="e.g. TSH, free T4"></div>
          <div class="field">
            <label for="gl-topic">Linked topic (optional)</label>
            <select id="gl-topic" class="select">
              <option value="">None</option>
              ${activeTopics.map((t) => `<option value="${escapeHtml(t.id)}" ${(editing?.topicIds || []).includes(t.id) ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field"><label for="gl-def">Definition / note (never enter patient details)</label><input id="gl-def" class="input" value="${escapeHtml(editing?.definition || "")}" placeholder="Plain-language meaning"></div>
        <div class="row-actions">
          <button type="submit" class="btn btn-primary btn-sm">${editing ? "Update term" : "Add term"}</button>
          ${editing ? '<button type="button" class="btn btn-sm" id="gl-cancel">Cancel</button>' : ""}
        </div>
      </form>

      <div class="search-bar">
        <label class="skip-link" for="gl-search">Filter glossary</label>
        <input id="gl-search" class="input" type="search" value="${escapeHtml(query)}" placeholder="Search glossary terms, abbreviations, synonyms…">
      </div>
      <div class="tabs">
        <button type="button" class="tab-btn ${filter === "all" ? "active" : ""}" data-gfilt="all">All (${state.glossary.length})</button>
        <button type="button" class="tab-btn ${filter === "abbr" ? "active" : ""}" data-gfilt="abbr">Abbreviations</button>
        <button type="button" class="tab-btn ${filter === "syn" ? "active" : ""}" data-gfilt="syn">Synonyms</button>
      </div>

      <div class="item-list">
        ${list.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">No matching glossary entries.</p></div>' : list.map((g) => `
          <div class="card">
            <div class="row-actions" style="justify-content:space-between;">
              <div>
                <strong>${escapeHtml(g.term)}</strong>
                ${g.abbreviation ? ' <span class="badge badge-info">' + escapeHtml(g.abbreviation) + '</span>' : ""}
                ${(g.synonyms || []).length > 0 ? ' <span class="muted">· ' + escapeHtml(g.synonyms.join(", ")) + '</span>' : ""}
              </div>
              <span class="row-actions">
                <button type="button" class="btn btn-sm" data-gl-edit="${escapeHtml(g.id)}">Edit</button>
                <button type="button" class="btn btn-sm btn-danger" data-gl-del="${escapeHtml(g.id)}">Delete</button>
              </span>
            </div>
            ${g.definition ? '<p class="muted" style="margin:6px 0 0;">' + escapeHtml(g.definition) + '</p>' : ""}
            ${(g.topicIds || []).length > 0 ? '<p style="margin:8px 0 0;">' + g.topicIds.map((tid) => topicMap.get(tid) ? '<a href="#/topic/' + encodeURIComponent(tid) + '" class="footer-link">' + icon("arrow-right", { size: 14 }) + ' ' + escapeHtml(topicMap.get(tid).name) + '</a>' : '').join(" ") + '</p>' : ""}
          </div>
        `).join("")}
      </div>
    `;

    root.querySelector("#gl-search")?.addEventListener("input", (e) => { query = e.target.value; render(); });
    root.querySelectorAll("[data-gfilt]").forEach((b) => b.addEventListener("click", () => { filter = b.getAttribute("data-gfilt"); render(); }));
    root.querySelector("#gl-cancel")?.addEventListener("click", () => { editingId = null; render(); });
    root.querySelector("#gloss-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const term = root.querySelector("#gl-term").value.trim();
      const abbreviation = root.querySelector("#gl-abbr").value.trim();
      const synonyms = root.querySelector("#gl-syn").value.split(",").map((x) => x.trim()).filter(Boolean);
      const tid = root.querySelector("#gl-topic").value;
      const definition = root.querySelector("#gl-def").value.trim();
      await saveGlossaryTerm({ id: editingId || undefined, term, abbreviation, synonyms, definition, topicIds: tid ? [tid] : [] });
      editingId = null;
      await ctx.refresh();
      ctx.toast("Glossary term saved.");
      render();
    });
    root.querySelectorAll("[data-gl-edit]").forEach((b) => b.addEventListener("click", () => { editingId = b.getAttribute("data-gl-edit"); render(); }));
    root.querySelectorAll("[data-gl-del]").forEach((b) => b.addEventListener("click", async () => {
      await deleteGlossaryTerm(b.getAttribute("data-gl-del"));
      await ctx.refresh();
      ctx.toast("Glossary term deleted.");
      render();
    }));
  }

  render();
}

// ---------- Relationship List Editor & Reverse Lookup (Screen 18) ----------
export function renderRelationshipsView(root, state, ctx) {
  function render() {
    const activeTopics = state.topics.filter((t) => !t.deletedAt);
    const activeSources = state.sources.filter((s) => !s.deletedAt);
    const topicMap = new Map(activeTopics.map((t) => [t.id, t]));
    const sourceMap = new Map(activeSources.map((s) => [s.id, s]));

    const itemLabel = (type, id) => type === "source"
      ? (sourceMap.get(id)?.title || id)
      : (topicMap.get(id)?.name || id);

    const sharedSources = activeSources.filter((s) => (s.topicIds || []).length >= 2);
    const optionsHtml = [
      ...activeTopics.map((t) => `<option value="topic::${escapeHtml(t.id)}">Topic: ${escapeHtml(t.name)}</option>`),
      ...activeSources.map((s) => `<option value="source::${escapeHtml(s.id)}">Source: ${escapeHtml(s.title)}</option>`)
    ].join("");

    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow"><a href="#/library" class="footer-link">Library</a> ${icon("chevron-right", { size: 14 })} Relationships</p>
          <h1 class="page-title">Relationship list</h1>
          <p class="page-lead">Accessible list of linked topics and shared sources. Removing a relationship never deletes the topic or source.</p>
        </div>
      </div>

      <form id="rel-form" class="card">
        <h2 style="margin-top:0;">Add relationship</h2>
        <div class="grid-2">
          <div class="field"><label for="rel-from">From</label><select id="rel-from" class="select">${optionsHtml}</select></div>
          <div class="field"><label for="rel-to">To</label><select id="rel-to" class="select">${optionsHtml}</select></div>
        </div>
        <div class="field">
          <label for="rel-kind">Relationship</label>
          <select id="rel-kind" class="select">
            <option value="related_topic">Related topic</option>
            <option value="related_source">Related source</option>
          </select>
        </div>
        <div id="rel-err" class="card card-warn" role="alert" hidden></div>
        <button type="submit" class="btn btn-primary btn-sm">Add relationship</button>
      </form>

      <h2>Recorded relationships (${state.relations.length})</h2>
      <div class="item-list" style="margin-bottom:var(--space-6);">
        ${state.relations.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">No custom relationships yet.</p></div>' : state.relations.map((r) => `
          <div class="card row-actions" style="justify-content:space-between;">
            <span><strong>${escapeHtml(itemLabel(r.fromType, r.fromId))}</strong> ${icon("arrow-right", { size: 14 })} <span class="badge badge-info">${escapeHtml(String(r.kind || "related").replace(/_/g, " "))}</span> ${icon("arrow-right", { size: 14 })} <strong>${escapeHtml(itemLabel(r.toType, r.toId))}</strong></span>
            <button type="button" class="btn btn-sm btn-danger" data-rel-del="${escapeHtml(r.id)}">Remove</button>
          </div>
        `).join("")}
      </div>

      <h2>Shared sources — reverse lookup (${sharedSources.length})</h2>
      <div class="item-list">
        ${sharedSources.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">No sources belong to multiple topics yet.</p></div>' : sharedSources.map((s) => `
          <div class="card">
            <strong><a href="#/source/${encodeURIComponent(s.id)}" class="footer-link">${escapeHtml(s.title)}</a></strong>
            <div class="row-actions" style="margin-top:8px;">
              ${(s.topicIds || []).map((tid) => topicMap.get(tid) ? '<a href="#/topic/' + encodeURIComponent(tid) + '" class="btn btn-sm">' + escapeHtml(topicMap.get(tid).name) + '</a>' : '').join("")}
            </div>
          </div>
        `).join("")}
      </div>
    `;

    root.querySelector("#rel-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = root.querySelector("#rel-err");
      errEl.hidden = true;
      try {
        const [fromType, fromId] = root.querySelector("#rel-from").value.split("::");
        const [toType, toId] = root.querySelector("#rel-to").value.split("::");
        const kind = root.querySelector("#rel-kind").value;
        await saveRelation({ fromType, fromId, toType, toId, kind, status: "accepted" });
        await ctx.refresh();
        ctx.toast("Relationship added.");
        render();
      } catch (err) {
        errEl.textContent = err?.message || String(err);
        errEl.hidden = false;
      }
    });
    root.querySelectorAll("[data-rel-del]").forEach((b) => b.addEventListener("click", async () => {
      await deleteRelation(b.getAttribute("data-rel-del"));
      await ctx.refresh();
      ctx.toast("Relationship removed (items kept).");
      render();
    }));
  }

  render();
}
