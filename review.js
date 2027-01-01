import { icon } from "./icons.js?v=2";
// P3b module: Full Review inbox (All, Out of date manual flags, Suggested links/tags/removals, Saved for later,
// Import conflicts, Trash, Decision log) and Ask (supporting sources panel, local search only).
// Zero external calls. No personal names.

import {
  saveSource, saveNote, saveRelation, saveReviewItem, appendReviewLog,
  moveToTrash, restoreFromTrash, purgeFromTrash, emptyTrash, generateId
} from "./db.js?v=2";
import { runSearch, escapeHtml, highlightMatches } from "./search.js?v=2";

const STOP_WORDS = new Set([
  "what", "did", "i", "save", "about", "where", "is", "the", "a", "an", "for", "of",
  "in", "on", "to", "and", "or", "with", "my", "me", "find", "show", "original", "how"
]);

export function cleanAskQuery(raw) {
  const words = String(raw || "").toLowerCase().replace(/[^\w\s-]/g, " ").split(/\s+/).filter(Boolean);
  const meaningful = words.filter((w) => !STOP_WORDS.has(w) && w.length >= 2);
  return meaningful.length > 0 ? meaningful.join(" ") : String(raw || "").trim();
}

// ---------- Full Review Inbox (Screens 10, 26, 27) ----------
export function renderReviewView(root, state, ctx) {
  let tab = ctx.reviewTab || "all"; // all | stale | suggested | saved | conflicts | trash | log

  function render() {
    ctx.setReviewTab(tab);
    const activeTopics = state.topics.filter((t) => !t.deletedAt);
    const sourceMap = new Map(state.sources.map((s) => [s.id, s]));
    const topicMap = new Map(activeTopics.map((t) => [t.id, t]));

    const staleItems = state.reviewItems.filter((r) => r.kind === "stale_flag" && r.status === "pending");
    const suggestedItems = state.reviewItems.filter((r) =>
      ["suggested_topic", "suggested_relation", "suggested_tag", "suggested_removal", "manual_proposal"].includes(r.kind) && r.status === "pending"
    );
    const savedForLater = state.sources.filter((s) => !s.deletedAt && s.status === "inbox");
    const conflictItems = state.reviewItems.filter((r) => r.kind === "import_conflict" && r.status === "pending");
    const trashed = [
      ...state.sources.filter((s) => Boolean(s.deletedAt)).map((s) => ({ store: "sources", id: s.id, label: "Source: " + s.title })),
      ...state.notes.filter((n) => Boolean(n.deletedAt)).map((n) => ({ store: "notes", id: n.id, label: "Personal note: " + n.text.slice(0, 80) })),
      ...state.topics.filter((t) => Boolean(t.deletedAt)).map((t) => ({ store: "topics", id: t.id, label: "Topic: " + t.name })),
      ...state.flashcards.filter((c) => Boolean(c.deletedAt)).map((c) => ({ store: "flashcards", id: c.id, label: "Flashcard: " + c.front.slice(0, 80) })),
      ...state.questions.filter((q) => Boolean(q.deletedAt)).map((q) => ({ store: "questions", id: q.id, label: "Question: " + q.prompt.slice(0, 80) }))
    ];
    const logEntries = [...state.reviewLog].sort((a, b) => (b.at || "").localeCompare(a.at || "")).slice(0, 40);

    const totalWaiting = staleItems.length + suggestedItems.length + savedForLater.filter((s) => s.readingState !== "reviewed").length + conflictItems.length;

    const renderStaleCard = (r) => {
      const src = sourceMap.get(r.targetId);
      if (!src) return "";
      return `
        <article class="card">
          <div class="source-meta" style="margin-bottom:6px;">
            <span class="badge badge-warn">Out of date · ${escapeHtml((r.proposal?.staleState || "possibly_changed").replace("_", " "))}</span>
            <span>${escapeHtml(r.provenance || "")}</span>
          </div>
          <h3 style="margin:4px 0;">${escapeHtml(src.title)}</h3>
          <p class="muted" style="margin:4px 0;">Saved version: ${escapeHtml(r.proposal?.savedVersion || "unknown")} · Last checked: ${r.proposal?.lastCheckedAt ? escapeHtml(r.proposal.lastCheckedAt.slice(0, 10)) : "unknown"}</p>
          ${r.proposal?.note ? '<p style="margin:4px 0;">Note: ' + escapeHtml(r.proposal.note) + '</p>' : ""}
          <div class="row-actions" style="margin-top:10px;">
            ${src.url ? '<a href="' + escapeHtml(src.url) + '" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Compare original ' + icon("external-link", { size: 15 }) + '</a>' : ""}
            <button type="button" class="btn btn-sm btn-primary" data-stale-approve="${escapeHtml(r.id)}">Approve update (checked today)</button>
            <button type="button" class="btn btn-sm" data-stale-archive="${escapeHtml(r.id)}">Keep old &amp; archive</button>
            <button type="button" class="btn btn-sm btn-danger" data-stale-reject="${escapeHtml(r.id)}">Reject flag</button>
          </div>
        </article>`;
    };

    const renderSuggestedCard = (r) => {
      const src = sourceMap.get(r.targetId);
      const label = r.kind === "suggested_removal" ? "Suggested removal"
        : r.kind === "suggested_tag" ? "Suggested tag"
        : r.kind === "suggested_relation" ? "Suggested link"
        : "Suggested topic";
      return `
        <article class="card">
          <div class="source-meta" style="margin-bottom:6px;">
            <span class="badge badge-info">${label}</span>
            <span>${escapeHtml(r.provenance || "")}</span>
          </div>
          <h3 style="margin:4px 0;">${escapeHtml(src ? src.title : r.targetId)}</h3>
          <p class="muted" style="margin:4px 0;">${escapeHtml(r.proposal?.reason || r.proposal?.tag || (r.proposal?.topicId ? "Link to " + (topicMap.get(r.proposal.topicId)?.name || r.proposal.topicId) : "Pending approval"))}</p>
          <div class="row-actions" style="margin-top:10px;">
            <button type="button" class="btn btn-sm btn-primary" data-sug-approve="${escapeHtml(r.id)}">Approve</button>
            <button type="button" class="btn btn-sm btn-danger" data-sug-reject="${escapeHtml(r.id)}">Reject</button>
          </div>
        </article>`;
    };

    const renderSavedCard = (s) => `
      <article class="card">
        <div class="source-meta" style="margin-bottom:6px;">
          <span class="badge badge-approved">Saved for later</span>
          <span class="badge badge-info">${escapeHtml(s.readingState || "unread")}</span>
          ${s.publisher ? '<span>' + escapeHtml(s.publisher) + '</span>' : ""}
        </div>
        <h3 style="margin:4px 0;"><a href="#/source/${encodeURIComponent(s.id)}" class="footer-link">${escapeHtml(s.title)}</a></h3>
        <div class="row-actions" style="margin-top:10px;">
          ${s.url ? '<a href="' + escapeHtml(s.url) + '" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Open original ' + icon("external-link", { size: 15 }) + '</a>' : ""}
          <select class="select" style="max-width:210px;" data-file-select="${escapeHtml(s.id)}" aria-label="Choose topic to file into">
            <option value="">Move to topic…</option>
            ${activeTopics.map((t) => '<option value="' + escapeHtml(t.id) + '">' + escapeHtml(t.name) + '</option>').join("")}
          </select>
          <button type="button" class="btn btn-sm btn-primary" data-file-btn="${escapeHtml(s.id)}">Move to library</button>
          <button type="button" class="btn btn-sm" data-read-cycle="${escapeHtml(s.id)}">${s.readingState === "reviewed" ? "Mark unread" : s.readingState === "saved" ? "Mark reviewed" : "Mark saved"}</button>
          <button type="button" class="btn btn-sm btn-danger" data-discard-src="${escapeHtml(s.id)}">Discard</button>
        </div>
      </article>`;

    const renderConflictCard = (c) => `
      <article class="card">
        <p class="page-eyebrow">Import conflict · ${escapeHtml(c.targetType)}</p>
        <p class="muted">${escapeHtml(c.provenance || "")}</p>
        <div class="grid-2">
          <div class="card card-alt"><strong>This device</strong><pre style="white-space:pre-wrap;font-size:13px;">${escapeHtml(JSON.stringify(c.proposal?.local?.title || c.proposal?.local?.text || c.proposal?.local?.name || c.targetId, null, 2))}</pre></div>
          <div class="card card-alt"><strong>Backup version</strong><pre style="white-space:pre-wrap;font-size:13px;">${escapeHtml(JSON.stringify(c.proposal?.incoming?.title || c.proposal?.incoming?.text || c.proposal?.incoming?.name || c.targetId, null, 2))}</pre></div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-sm btn-primary" data-conf="${escapeHtml(c.id)}" data-choice="local">Keep this device</button>
          <button type="button" class="btn btn-sm" data-conf="${escapeHtml(c.id)}" data-choice="incoming">Use backup version</button>
          <button type="button" class="btn btn-sm" data-conf="${escapeHtml(c.id)}" data-choice="both">Keep both</button>
        </div>
      </article>`;

    let bodyHtml = "";
    if (tab === "all") {
      const parts = [
        ...staleItems.map(renderStaleCard),
        ...suggestedItems.map(renderSuggestedCard),
        ...conflictItems.map(renderConflictCard),
        ...savedForLater.map(renderSavedCard)
      ].filter(Boolean);
      bodyHtml = parts.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">Nothing waiting for review.</p></div>' : parts.join("");
    } else if (tab === "stale") {
      bodyHtml = staleItems.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">No out-of-date flags.</p></div>' : staleItems.map(renderStaleCard).join("");
    } else if (tab === "suggested") {
      bodyHtml = suggestedItems.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">No pending suggestions.</p></div>' : suggestedItems.map(renderSuggestedCard).join("");
    } else if (tab === "saved") {
      bodyHtml = savedForLater.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">No items in Saved for later.</p></div>' : savedForLater.map(renderSavedCard).join("");
    } else if (tab === "conflicts") {
      bodyHtml = conflictItems.length === 0 ? '<div class="card"><p class="muted" style="margin:0;">No import conflicts.</p></div>' : conflictItems.map(renderConflictCard).join("");
    } else if (tab === "trash") {
      bodyHtml = trashed.length === 0
        ? '<div class="card"><p class="muted" style="margin:0;">Trash is empty.</p></div>'
        : '<div class="card card-warn row-actions" style="justify-content:space-between;"><span>Permanent delete cannot be undone. Deleted IDs are recorded so older backups do not restore them.</span><button type="button" class="btn btn-sm btn-danger" id="empty-trash-btn">Empty trash</button></div>' +
          trashed.map((it) => `
            <div class="card row-actions" style="justify-content:space-between;">
              <span>${escapeHtml(it.label)}</span>
              <span class="row-actions">
                <button type="button" class="btn btn-sm" data-tr-restore="${escapeHtml(it.store)}::${escapeHtml(it.id)}">Restore</button>
                <button type="button" class="btn btn-sm btn-danger" data-tr-purge="${escapeHtml(it.store)}::${escapeHtml(it.id)}">Delete permanently</button>
              </span>
            </div>`).join("");
    } else if (tab === "log") {
      bodyHtml = logEntries.length === 0
        ? '<div class="card"><p class="muted" style="margin:0;">No review decisions recorded yet.</p></div>'
        : '<div class="card"><ul>' + logEntries.map((l) => '<li><strong>' + escapeHtml(l.at.slice(0, 10)) + '</strong> · ' + escapeHtml(l.action) + (l.summary ? ' — ' + escapeHtml(l.summary) : '') + '</li>').join("") + '</ul></div>';
    }

    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow">Review</p>
          <h1 class="page-title">Waiting for you</h1>
          <p class="page-lead">Nothing changes in your library until you approve it.</p>
        </div>
      </div>
      <div class="tabs" role="tablist">
        <button type="button" class="tab-btn ${tab === "all" ? "active" : ""}" data-rtab="all">All (${totalWaiting})</button>
        <button type="button" class="tab-btn ${tab === "stale" ? "active" : ""}" data-rtab="stale">Out of date (${staleItems.length})</button>
        <button type="button" class="tab-btn ${tab === "suggested" ? "active" : ""}" data-rtab="suggested">Suggested (${suggestedItems.length})</button>
        <button type="button" class="tab-btn ${tab === "saved" ? "active" : ""}" data-rtab="saved">Saved for later (${savedForLater.length})</button>
        <button type="button" class="tab-btn ${tab === "conflicts" ? "active" : ""}" data-rtab="conflicts">Import conflicts (${conflictItems.length})</button>
        <button type="button" class="tab-btn ${tab === "trash" ? "active" : ""}" data-rtab="trash">Trash (${trashed.length})</button>
        <button type="button" class="tab-btn ${tab === "log" ? "active" : ""}" data-rtab="log">Decision log</button>
      </div>
      ${bodyHtml}
    `;

    root.querySelectorAll("[data-rtab]").forEach((b) => b.addEventListener("click", () => { tab = b.getAttribute("data-rtab"); render(); }));

    // Out-of-date flag decisions (J05)
    root.querySelectorAll("[data-stale-approve]").forEach((b) => b.addEventListener("click", async () => {
      const r = state.reviewItems.find((x) => x.id === b.getAttribute("data-stale-approve"));
      if (!r) return;
      const now = new Date().toISOString();
      await saveSource({ id: r.targetId, staleState: "none", lastCheckedAt: now, updatedDate: now.slice(0, 10) });
      await saveReviewItem({ ...r, status: "approved", decidedAt: now });
      await appendReviewLog({ reviewItemId: r.id, sourceId: r.targetId, action: "approved_guideline_update", summary: "Marked checked on " + now.slice(0, 10) });
      await ctx.refresh();
      ctx.toast("Update approved and marked checked today.");
      render();
    }));
    root.querySelectorAll("[data-stale-archive]").forEach((b) => b.addEventListener("click", async () => {
      const r = state.reviewItems.find((x) => x.id === b.getAttribute("data-stale-archive"));
      if (!r) return;
      const now = new Date().toISOString();
      await saveSource({ id: r.targetId, staleState: "superseded", approvalState: "archived", lastCheckedAt: now });
      await saveReviewItem({ ...r, status: "archived", decidedAt: now });
      await appendReviewLog({ reviewItemId: r.id, sourceId: r.targetId, action: "archived_superseded", summary: "Kept old version and archived" });
      await ctx.refresh();
      ctx.toast("Source kept and archived as superseded.");
      render();
    }));
    root.querySelectorAll("[data-stale-reject]").forEach((b) => b.addEventListener("click", async () => {
      const r = state.reviewItems.find((x) => x.id === b.getAttribute("data-stale-reject"));
      if (!r) return;
      const now = new Date().toISOString();
      await saveReviewItem({ ...r, status: "rejected", decidedAt: now });
      await appendReviewLog({ reviewItemId: r.id, sourceId: r.targetId, action: "rejected_stale_flag", summary: "Flag dismissed" });
      await ctx.refresh();
      ctx.toast("Flag rejected.");
      render();
    }));

    // Suggested items (topics, tags, relations, removals)
    root.querySelectorAll("[data-sug-approve]").forEach((b) => b.addEventListener("click", async () => {
      const r = state.reviewItems.find((x) => x.id === b.getAttribute("data-sug-approve"));
      if (!r) return;
      const now = new Date().toISOString();
      const src = sourceMap.get(r.targetId);
      if (r.kind === "suggested_removal" && src) {
        await moveToTrash("sources", src.id);
      } else if (r.kind === "suggested_topic" && src && r.proposal?.topicId) {
        await saveSource({ id: src.id, topicIds: Array.from(new Set([...(src.topicIds || []), r.proposal.topicId])) });
      } else if (r.kind === "suggested_tag" && src && r.proposal?.tag) {
        await saveSource({ id: src.id, tags: Array.from(new Set([...(src.tags || []), r.proposal.tag])) });
      } else if (r.kind === "suggested_relation" && r.proposal?.fromId && r.proposal?.toId) {
        await saveRelation({ ...r.proposal, status: "accepted" });
      }
      await saveReviewItem({ ...r, status: "approved", decidedAt: now });
      await appendReviewLog({ reviewItemId: r.id, sourceId: r.targetId, action: "approved_" + r.kind });
      await ctx.refresh();
      ctx.toast("Approved.");
      render();
    }));
    root.querySelectorAll("[data-sug-reject]").forEach((b) => b.addEventListener("click", async () => {
      const r = state.reviewItems.find((x) => x.id === b.getAttribute("data-sug-reject"));
      if (!r) return;
      const now = new Date().toISOString();
      await saveReviewItem({ ...r, status: "rejected", decidedAt: now });
      await appendReviewLog({ reviewItemId: r.id, sourceId: r.targetId, action: "rejected_" + r.kind });
      await ctx.refresh();
      ctx.toast("Suggestion rejected.");
      render();
    }));

    // Saved for later actions
    root.querySelectorAll("[data-file-btn]").forEach((b) => b.addEventListener("click", async () => {
      const sid = b.getAttribute("data-file-btn");
      const sel = root.querySelector('[data-file-select="' + sid + '"]');
      const tid = sel?.value;
      if (!tid) { ctx.toast("Choose a topic first."); return; }
      const src = sourceMap.get(sid);
      await saveSource({ id: sid, topicIds: Array.from(new Set([...(src?.topicIds || []), tid])) });
      await ctx.refresh();
      ctx.toast("Moved to library.");
      render();
    }));
    root.querySelectorAll("[data-read-cycle]").forEach((b) => b.addEventListener("click", async () => {
      const src = sourceMap.get(b.getAttribute("data-read-cycle"));
      if (!src) return;
      const next = src.readingState === "unread" ? "saved" : src.readingState === "saved" ? "reviewed" : "unread";
      await saveSource({ id: src.id, readingState: next });
      await ctx.refresh();
      render();
    }));
    root.querySelectorAll("[data-discard-src]").forEach((b) => b.addEventListener("click", async () => {
      await moveToTrash("sources", b.getAttribute("data-discard-src"));
      await ctx.refresh();
      ctx.toast("Moved to Trash.");
      render();
    }));

    // Import conflicts (Keep this device / Use backup / Keep both)
    root.querySelectorAll("[data-conf]").forEach((b) => b.addEventListener("click", async () => {
      const cid = b.getAttribute("data-conf");
      const choice = b.getAttribute("data-choice");
      const item = state.reviewItems.find((x) => x.id === cid);
      if (!item) return;
      if (choice === "incoming" && item.proposal?.incoming) {
        if (item.targetType === "sources") await saveSource(item.proposal.incoming);
        else if (item.targetType === "notes") await saveNote(item.proposal.incoming);
      } else if (choice === "both" && item.proposal?.incoming) {
        if (item.targetType === "sources") {
          const copy = { ...item.proposal.incoming, id: generateId("src"), title: (item.proposal.incoming.title || "Item") + " (backup copy)" };
          await saveSource(copy);
        } else if (item.targetType === "notes") {
          await saveNote({ ...item.proposal.incoming, id: generateId("note") });
        }
      }
      await saveReviewItem({ ...item, status: "resolved", decisionNote: choice, decidedAt: new Date().toISOString() });
      await appendReviewLog({ reviewItemId: cid, sourceId: item.targetId, action: "resolve_conflict_" + choice });
      await ctx.refresh();
      ctx.toast("Conflict resolved.");
      render();
    }));

    // Trash actions
    root.querySelectorAll("[data-tr-restore]").forEach((b) => b.addEventListener("click", async () => {
      const [store, id] = b.getAttribute("data-tr-restore").split("::");
      await restoreFromTrash(store, id);
      await ctx.refresh();
      ctx.toast("Restored.");
      render();
    }));
    root.querySelectorAll("[data-tr-purge]").forEach((b) => b.addEventListener("click", async () => {
      const [store, id] = b.getAttribute("data-tr-purge").split("::");
      await purgeFromTrash(store, id);
      await ctx.refresh();
      ctx.toast("Deleted permanently.");
      render();
    }));
    root.querySelector("#empty-trash-btn")?.addEventListener("click", async () => {
      const n = await emptyTrash();
      await ctx.refresh();
      ctx.toast("Emptied Trash (" + n + " item" + (n === 1 ? "" : "s") + " removed permanently).");
      render();
    });
  }

  render();
}

// ---------- Ask View (Screens 07 & 30 — Supporting sources panel, local search only) ----------
export function renderAskView(root, state, ctx) {
  let q = ctx.getSearchQuery();

  function render() {
    const cleaned = cleanAskQuery(q);
    const res = cleaned ? runSearch(cleaned, state, { status: "approved" }) : null;

    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow">Ask</p>
          <h1 class="page-title">Ask your library</h1>
          <p class="page-lead">Searches your approved saved sources and personal notes on this device. No generated answers; check the original guideline directly.</p>
        </div>
      </div>

      <form id="ask-form" class="search-bar">
        <label class="skip-link" for="ask-input">Ask a question</label>
        <input id="ask-input" class="input" type="search" value="${escapeHtml(q)}" placeholder="e.g. What did I save about thyroid investigation?">
        <button type="submit" class="btn btn-primary">Find sources</button>
      </form>

      <div class="grid-topic">
        <section>
          ${!res ? '<div class="card"><p class="muted" style="margin:0;">Enter a question to list matching approved sources, locators, and personal notes from your library.</p></div>' :
            res.sources.length === 0 && res.notes.length === 0
              ? '<div class="card"><p style="margin:0;">Nothing in your library matches. This does not mean no guidance exists — try different keywords or browse the library.</p><div class="row-actions" style="margin-top:12px;"><a href="#/library" class="btn btn-sm">Browse library</a><a href="#/search" class="btn btn-sm">Open full search</a></div></div>'
              : `
                <p class="muted" style="margin-top:0;">Matching approved sources (${res.sources.length}) and personal notes (${res.notes.length})${res.expandedTerms.length > 0 ? " · includes synonyms: " + escapeHtml(res.expandedTerms.slice(0, 4).join(", ")) : ""}</p>
                <div class="item-list">
                  ${res.sources.map((s) => ctx.renderSourceRow(s, cleaned)).join("")}
                  ${res.notes.map((n) => ctx.renderNoteCard(n, cleaned)).join("")}
                </div>
              `
          }
        </section>

        <aside class="card card-alt" aria-label="Supporting sources panel">
          <h2 style="margin-top:0;">Matching sources</h2>
          ${res && res.sources.length > 0
            ? '<ol style="padding-left:20px;margin:0;">' + res.sources.map((s) => `
                <li style="margin-bottom:10px;">
                  <div><strong><a href="#/source/${encodeURIComponent(s.id)}" class="footer-link">${escapeHtml(s.title)}</a></strong></div>
                  <div class="muted" style="font-size:13px;">${escapeHtml(s.publisher || "unknown")} · ${escapeHtml(s.jurisdiction || "unknown")}</div>
                  ${s.url ? '<a href="' + escapeHtml(s.url) + '" target="_blank" rel="noopener noreferrer" class="footer-link" style="font-size:13px;">Open original ' + icon("external-link", { size: 15 }) + '</a>' : ""}
                </li>`).join("") + '</ol>'
            : '<p class="muted" style="margin:0;">Direct links to matching approved sources appear here.</p>'}
          <p class="field-hint" style="margin-top:14px;">A pointer to your sources, not clinical advice. Check the original guideline.</p>
        </aside>
      </div>
    `;

    root.querySelector("#ask-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      q = (root.querySelector("#ask-input")?.value || "").trim();
      ctx.setSearchQuery(q);
      render();
    });
  }

  render();
}
