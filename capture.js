// P2b Capture module: Link, PDF, Book page, Video timestamp, Image link + Android share target.
// Enforces paid-source locator-only rules, PDF quota/hash checks (100 MB / 1 GB), patient-data warning, and pending suggestions.
// Zero external network calls. No personal names.

import {
  saveSource, saveNote, savePdfAttachment, deleteAttachmentById, findDuplicateSource,
  setMeta, generateId, deriveTitleFromUrl, extractPublisher, isDemoMode, setDemoMode, getAllData
} from "./db.js?v=2";
import {
  isRestrictedUrl, isRestrictedSource, defaultAccessStatusForUrl,
  parseTimestampToSeconds, formatSecondsToTimestamp, detectPatientDataWarning
} from "./restricted.js";
import { escapeHtml } from "./search.js?v=2";
import { icon } from "./icons.js?v=2";

// Parse Android share_target GET params (?title=...&text=...&url=...&source_app=...&shared_file=1)
export function parseShareTargetParams(searchStr) {
  const params = new URLSearchParams(searchStr || "");
  const rawTitle = (params.get("title") || "").trim();
  const rawText = (params.get("text") || "").trim();
  const rawUrl = (params.get("url") || "").trim();
  const sourceApp = (params.get("source_app") || "").trim();
  const sharedFile = params.get("shared_file") === "1" || params.has("file");

  if (!rawTitle && !rawText && !rawUrl && !sharedFile) return null;

  if (sharedFile) {
    return { kind: "file", url: "", title: rawTitle, text: rawText, sourceApp };
  }

  let url = rawUrl;
  let note = rawText;
  if (!url && rawText) {
    const match = rawText.match(/https?:\/\/[^\s<>"{}|\\^\[\]]+/i);
    if (match) {
      url = match[0];
      note = rawText.replace(match[0], "").trim();
    }
  }

  if (url) {
    // Strip shared selection if coming from a restricted paid domain (Condition 8)
    const safeNote = isRestrictedUrl(url) ? "" : note;
    return { kind: "link", url, title: rawTitle, text: safeNote, sourceApp };
  }

  return { kind: "text_only", url: "", title: rawTitle || "Shared note", text: rawText, sourceApp };
}

// Local keyword + glossary topic and tag suggestions (never auto-applied; FR-14)
export function computeSuggestions(textInput, { topics = [], glossary = [] }) {
  const lower = String(textInput || "").toLowerCase();
  if (!lower.trim()) return { topics: [], tags: [] };

  const activeTopics = topics.filter((t) => !t.deletedAt);
  const matchedTopicIds = new Set();
  const matchedTags = new Set();

  for (const t of activeTopics) {
    const words = t.name.toLowerCase().split(/\W+/).filter((w) => w.length >= 4);
    if (words.some((w) => lower.includes(w))) matchedTopicIds.add(t.id);
  }

  for (const g of glossary) {
    const forms = [g.term, g.abbreviation, ...(g.synonyms || [])].map((s) => String(s || "").toLowerCase()).filter(Boolean);
    if (forms.some((f) => f.length >= 2 && new RegExp("\\b" + f.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + "\\b", "i").test(lower))) {
      for (const tid of (g.topicIds || [])) matchedTopicIds.add(tid);
      if (g.abbreviation) matchedTags.add(g.abbreviation.toLowerCase());
    }
  }

  const suggestedTopics = activeTopics.filter((t) => matchedTopicIds.has(t.id)).slice(0, 3);
  return { topics: suggestedTopics, tags: Array.from(matchedTags).slice(0, 4) };
}

export function renderCaptureView(container, state, options = {}) {
  const { isSheet = false, prefill = {}, onSaved = null, onClose = null } = options;
  const activeTopics = state.topics.filter((t) => !t.deletedAt);

  let mode = prefill.mode || "later"; // "later" | "reference"
  let type = prefill.type || (prefill.shareKind === "file" ? "pdf" : "link");
  const lastBookTitle = state.meta.lastBookTitle || "";
  let acceptedTopicIds = new Set(prefill.topicIds || []);
  let rejectedTopicIds = new Set();
  let selectedFile = null;
  let allowDuplicateOnce = false;

  const draft = {
    url: prefill.url || "",
    title: prefill.title || "",
    locator: "",
    excerpt: "",
    note: prefill.text || "",
    tags: "",
    topicId: prefill.topicIds?.[0] || "",
    access: prefill.url ? defaultAccessStatusForUrl(prefill.url) : "public",
    bookTitle: lastBookTitle,
    bookAuthor: "",
    bookEdition: "",
    bookChapter: "",
    bookPage: "",
    vidStart: "",
    vidEnd: "",
    imgUrl: "",
    imgDesc: "",
    pdfPerm: false
  };

  function syncDraftFromDom() {
    const val = (sel) => container.querySelector(sel)?.value;
    if (container.querySelector("#cap-url")) draft.url = val("#cap-url") || "";
    if (container.querySelector("#cap-title")) draft.title = val("#cap-title") || "";
    if (container.querySelector("#cap-locator")) draft.locator = val("#cap-locator") || "";
    if (container.querySelector("#cap-excerpt")) draft.excerpt = val("#cap-excerpt") || "";
    if (container.querySelector("#cap-note")) draft.note = val("#cap-note") || "";
    if (container.querySelector("#cap-tags")) draft.tags = val("#cap-tags") || "";
    if (container.querySelector("#cap-topic")) draft.topicId = val("#cap-topic") || "";
    if (container.querySelector("#cap-access")) draft.access = val("#cap-access") || "public";
    if (container.querySelector("#cap-book-title")) draft.bookTitle = val("#cap-book-title") || "";
    if (container.querySelector("#cap-book-author")) draft.bookAuthor = val("#cap-book-author") || "";
    if (container.querySelector("#cap-book-edition")) draft.bookEdition = val("#cap-book-edition") || "";
    if (container.querySelector("#cap-book-chapter")) draft.bookChapter = val("#cap-book-chapter") || "";
    if (container.querySelector("#cap-book-page")) draft.bookPage = val("#cap-book-page") || "";
    if (container.querySelector("#cap-vid-start")) draft.vidStart = val("#cap-vid-start") || "";
    if (container.querySelector("#cap-vid-end")) draft.vidEnd = val("#cap-vid-end") || "";
    if (container.querySelector("#cap-img-url")) draft.imgUrl = val("#cap-img-url") || "";
    if (container.querySelector("#cap-img-desc")) draft.imgDesc = val("#cap-img-desc") || "";
      }

  function render() {
    const shareBanner = prefill.shareKind === "link"
      ? `<div class="card card-alt" role="status"><strong>Shared link received</strong>${prefill.sourceApp ? " from " + escapeHtml(prefill.sourceApp) : ""}. Tap Save for later to keep it in 1 tap.</div>`
      : prefill.shareKind === "text_only"
      ? `<div class="card card-alt" role="status"><strong>Shared text received (no link)</strong>${prefill.sourceApp ? " from " + escapeHtml(prefill.sourceApp) : ""}. It will be saved as a note-only item in Saved for later.</div>`
      : prefill.shareKind === "file"
      ? `<div class="card card-warn" role="status"><strong>Shared file notice:</strong> Browsers cannot send files through a web share link. Choose the PDF file below to store it locally.</div>`
      : "";

    const headerHtml = isSheet
      ? `<div class="sheet-header">
           <div style="min-width:0;">
             <h2 id="sheet-title" style="margin:0;">${prefill.shareKind ? "Shared to The Neuron" : "Save something"}</h2>
             <span class="chip chip-device" style="margin-top:6px;"><span class="chip-dot" aria-hidden="true"></span>This device only</span>
           </div>
           <button type="button" class="btn sheet-close-btn" id="cap-close-btn" aria-label="Close capture">Close</button>
         </div>`
      : `<div class="page-header">
           <div>
             <p class="page-eyebrow">Capture</p>
             <h1 class="page-title">Save something</h1>
             <p class="page-lead">Two ways to save. No folders or tags needed first.</p>
           </div>
         </div>`;

    const typeTabs = prefill.shareKind === "text_only"
      ? ""
      : `<div class="tabs" role="tablist" aria-label="Source type">
          ${[
            ["link", "Link"],
            ["pdf", "PDF"],
            ["book", "Book page"],
            ["video", "Video timestamp"],
            ["image", "Image link"]
          ].map(([k, lbl]) => `<button type="button" role="tab" aria-selected="${type === k}" class="tab-btn ${type === k ? "active" : ""}" data-cap-type="${k}">${lbl}</button>`).join("")}
        </div>`;

    const modeSwitch = prefill.shareKind === "text_only"
      ? ""
      : `<div class="tabs" role="group" aria-label="Save mode">
          <button type="button" class="tab-btn ${mode === "later" ? "active" : ""}" data-cap-mode="later">Save for later</button>
          <button type="button" class="tab-btn ${mode === "reference" ? "active" : ""}" data-cap-mode="reference">Save a passage / reference</button>
        </div>`;

    let typeFields = "";
    if (prefill.shareKind === "text_only") {
      typeFields = `
        <div class="field">
          <label for="cap-title">Title</label>
          <input id="cap-title" class="input" type="text" value="${escapeHtml(prefill.title || "Shared note")}" placeholder="Short title">
        </div>
        <div class="field">
          <label for="cap-note">Shared text (never enter patient details)</label>
          <textarea id="cap-note" class="textarea">${escapeHtml(draft.note)}</textarea>
        </div>`;
    } else if (type === "link") {
      const restrictedNow = isRestrictedUrl(prefill.url || "");
      typeFields = `
        <div class="field">
          <label for="cap-url">Web link (URL)</label>
          <input id="cap-url" class="input" type="url" value="${escapeHtml(draft.url)}" placeholder="https://www1.racgp.org.au/ajgp/...">
          <p class="field-hint" id="cap-restricted-hint">${restrictedNow ? "Recognised login-only source: saved as locator only (no copied text or excerpts)." : "Title is prefilled automatically if left blank."}</p>
        </div>
        <div class="field">
          <label for="cap-title">Title (optional)</label>
          <input id="cap-title" class="input" type="text" value="${escapeHtml(draft.title)}" placeholder="Prefilled from URL">
        </div>
        ${mode === "reference" ? `
          <div class="grid-2">
            <div class="field">
              <label for="cap-locator">Section or anchor locator (optional)</label>
              <input id="cap-locator" class="input" type="text" placeholder="e.g. Flowchart 1 or #management">
            </div>
            <div class="field">
              <label for="cap-access">Access status</label>
              <select id="cap-access" class="select">
                <option value="public" ${!restrictedNow ? "selected" : ""}>Public</option>
                <option value="login_required" ${restrictedNow ? "selected" : ""}>Login required (locator only)</option>
                <option value="subscription">Subscription (locator only)</option>
                <option value="unknown">Unknown</option>
              </select>
            </div>
          </div>
          <div class="field" id="cap-excerpt-wrap">
            <label for="cap-excerpt">Permitted excerpt (optional, public/permitted sources only)</label>
            <textarea id="cap-excerpt" class="textarea" placeholder="Short permitted passage…" ${restrictedNow ? "disabled" : ""}></textarea>
          </div>
        ` : ""}`;
    } else if (type === "pdf") {
      typeFields = `
        <div class="field">
          <label for="cap-pdf-file">Choose PDF file (up to 100 MB, stored on this device only)</label>
          <input id="cap-pdf-file" class="input" type="file" accept="application/pdf,.pdf">
          <p class="field-hint">Checked for PDF format, duplicate SHA-256 hash, and remaining browser storage before saving.</p>
        </div>
        <p class="field-hint" id="cap-pdf-perm-note">Pressing <strong>Confirm permission &amp; save PDF</strong> confirms you are allowed to keep a local copy of this PDF on this device. Never store subscription or login-only PDFs (e.g. eTG, AMH, RACGP GP Learning); save a link or locator instead.</p>
        <div class="grid-2">
          <div class="field">
            <label for="cap-title">Title (optional — prefilled from file name)</label>
            <input id="cap-title" class="input" type="text" placeholder="Document title">
          </div>
          <div class="field">
            <label for="cap-locator">Page locator (optional)</label>
            <input id="cap-locator" class="input" type="text" placeholder="e.g. p. 14">
          </div>
        </div>
        <div class="field">
          <label for="cap-access">Source access status</label>
          <select id="cap-access" class="select">
            <option value="public" selected>Public / permitted copy</option>
            <option value="login_required">Login required (PDF upload blocked — locator only)</option>
            <option value="subscription">Subscription (PDF upload blocked — locator only)</option>
          </select>
        </div>`;
    } else if (type === "book") {
      typeFields = `
        <p class="field-hint" style="margin-bottom:var(--space-3);">The book stays outside the app — save edition, chapter and page locators only.</p>
        <div class="grid-2">
          <div class="field">
            <label for="cap-book-title">Book title</label>
            <input id="cap-book-title" class="input" type="text" value="${escapeHtml(draft.bookTitle)}" placeholder="e.g. Murtagh's General Practice">
          </div>
          <div class="field">
            <label for="cap-book-author">Author (optional)</label>
            <input id="cap-book-author" class="input" type="text" placeholder="e.g. John Murtagh">
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="cap-book-edition">Edition (optional — leave blank if unknown)</label>
            <input id="cap-book-edition" class="input" type="text" value="${escapeHtml(draft.bookEdition)}" placeholder="e.g. 8th ed.">
          </div>
          <div class="field">
            <label for="cap-book-chapter">Chapter (optional)</label>
            <input id="cap-book-chapter" class="input" type="text" value="${escapeHtml(draft.bookChapter)}" placeholder="e.g. Ch. 19 Diabetes">
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="cap-book-page">Page (optional)</label>
            <input id="cap-book-page" class="input" type="text" value="${escapeHtml(draft.bookPage)}" placeholder="e.g. p. 214">
          </div>
          <div class="field">
            <label for="cap-title">Entry title (optional)</label>
            <input id="cap-title" class="input" type="text" placeholder="e.g. Oral hypoglycaemic agents">
          </div>
        </div>
        <div class="field">
          <label for="cap-excerpt">Permitted short excerpt (optional)</label>
          <textarea id="cap-excerpt" class="textarea" placeholder="Short permitted passage…">${escapeHtml(draft.excerpt)}</textarea>
        </div>`;
    } else if (type === "video") {
      typeFields = `
        <div class="field">
          <label for="cap-url">Video link (URL)</label>
          <input id="cap-url" class="input" type="url" value="${escapeHtml(draft.url)}" placeholder="https://www.youtube.com/watch?v=...">
        </div>
        <div class="field">
          <label for="cap-title">Video title (optional)</label>
          <input id="cap-title" class="input" type="text" value="${escapeHtml(draft.title)}" placeholder="Prefilled from URL">
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="cap-vid-start">Start timestamp (MM:SS or HH:MM:SS)</label>
            <input id="cap-vid-start" class="input" type="text" value="${escapeHtml(draft.vidStart)}" placeholder="e.g. 02:20">
          </div>
          <div class="field">
            <label for="cap-vid-end">End timestamp (optional)</label>
            <input id="cap-vid-end" class="input" type="text" value="${escapeHtml(draft.vidEnd)}" placeholder="e.g. 07:40">
          </div>
        </div>`;
    } else if (type === "image") {
      typeFields = `
        <div class="image-placeholder" style="margin-bottom:var(--space-3);">
          ${icon("image", { size: 18 })}
          <span>Only the link and description are saved. Remote images are never loaded or copied into the app.</span>
        </div>
        <div class="field">
          <label for="cap-url">Source page link (URL)</label>
          <input id="cap-url" class="input" type="url" value="${escapeHtml(draft.url)}" placeholder="https://dermnetnz.org/topics/...">
        </div>
        <div class="field">
          <label for="cap-img-url">Direct image link (optional, stored as link only)</label>
          <input id="cap-img-url" class="input" type="url" value="${escapeHtml(draft.imgUrl)}" placeholder="https://...">
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="cap-title">Title (optional)</label>
            <input id="cap-title" class="input" type="text" placeholder="e.g. Skin signs linked to thyroid disease">
          </div>
          <div class="field">
            <label for="cap-access">Access / permission status</label>
            <select id="cap-access" class="select">
              <option value="public" selected>External link only (public)</option>
              <option value="login_required">Login required</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label for="cap-img-desc">Description / context (never enter patient details)</label>
          <textarea id="cap-img-desc" class="textarea" placeholder="What this visual reference shows…">${escapeHtml(draft.imgDesc)}</textarea>
        </div>`;
    }

    const commonFields = prefill.shareKind === "text_only" ? "" : `
      <div class="field">
        <label for="cap-note">Personal note / thought (optional · never enter patient details)</label>
        <textarea id="cap-note" class="textarea" placeholder="Your takeaway or why you saved this…">${escapeHtml(draft.note)}</textarea>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="cap-tags">Optional tags (comma-separated)</label>
          <input id="cap-tags" class="input" type="text" value="${escapeHtml(draft.tags)}" placeholder="e.g. thyroid, viva">
        </div>
        <div class="field">
          <label for="cap-topic">File under topic (optional)</label>
          <select id="cap-topic" class="select">
            <option value="">Leave in Saved for later</option>
            ${activeTopics.map((t) => `<option value="${escapeHtml(t.id)}" ${(draft.topicId === t.id || acceptedTopicIds.has(t.id)) ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("")}
          </select>
        </div>
      </div>`;

    container.innerHTML = `
      ${headerHtml}
      ${shareBanner}
      <form id="capture-form" class="card" novalidate>
        ${modeSwitch}
        ${typeTabs}
        ${typeFields}
        ${commonFields}
        <div id="cap-patient-warn" class="card card-warn" role="alert" hidden></div>
        <div id="cap-error" class="card card-warn" role="alert" hidden></div>
        <div id="cap-dup-box" class="card card-alt" role="status" hidden></div>
        <div id="cap-suggestions" class="card card-alt" hidden></div>
        <div class="row-actions" style="margin-top:var(--space-4);">
          <button type="submit" class="btn btn-primary" id="cap-submit-btn">
            ${type === "pdf" && prefill.shareKind !== "text_only" ? "Confirm permission &amp; save PDF" : (mode === "later" || prefill.shareKind === "text_only" ? "Save for later" : "Save reference")}
          </button>
          ${isSheet ? '<button type="button" class="btn" id="cap-cancel-btn">Cancel</button>' : ""}
        </div>
      </form>
    `;

    container.querySelectorAll("[data-cap-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncDraftFromDom();
        type = btn.getAttribute("data-cap-type");
        if (type !== "link") mode = "reference";
        allowDuplicateOnce = false;
        render();
      });
    });
    container.querySelectorAll("[data-cap-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        syncDraftFromDom();
        mode = btn.getAttribute("data-cap-mode");
        allowDuplicateOnce = false;
        render();
      });
    });
    const closeBtn = container.querySelector("#cap-close-btn");
    const cancelBtn = container.querySelector("#cap-cancel-btn");
    if (closeBtn && onClose) closeBtn.addEventListener("click", onClose);
    if (cancelBtn && onClose) cancelBtn.addEventListener("click", onClose);

    const fileInput = container.querySelector("#cap-pdf-file");
    if (fileInput) {
      fileInput.addEventListener("change", () => {
        selectedFile = fileInput.files?.[0] || null;
        const titleEl = container.querySelector("#cap-title");
        if (selectedFile && titleEl && !titleEl.value.trim()) {
          titleEl.value = selectedFile.name.replace(/\.pdf$/i, "");
        }
      });
    }

    const urlInput = container.querySelector("#cap-url");
    if (urlInput) {
      urlInput.addEventListener("input", () => {
        const restricted = isRestrictedUrl(urlInput.value);
        const hint = container.querySelector("#cap-restricted-hint");
        const exc = container.querySelector("#cap-excerpt");
        const acc = container.querySelector("#cap-access");
        if (hint) {
          hint.textContent = restricted
            ? "Recognised login-only source: saved as locator only (no copied text or excerpts)."
            : "Title is prefilled automatically if left blank.";
        }
        if (exc) {
          exc.disabled = restricted;
          if (restricted) exc.value = "";
        }
        if (acc && restricted) acc.value = "login_required";
        updateLiveHelpers();
      });
    }

    [container.querySelector("#cap-note"), container.querySelector("#cap-title"), container.querySelector("#cap-book-title"), container.querySelector("#cap-img-desc"), container.querySelector("#cap-excerpt")].forEach((el) => {
      if (el) el.addEventListener("input", updateLiveHelpers);
    });

    function updateLiveHelpers() {
      const combinedText = [
        container.querySelector("#cap-title")?.value,
        container.querySelector("#cap-book-title")?.value,
        container.querySelector("#cap-book-chapter")?.value,
        container.querySelector("#cap-note")?.value,
        container.querySelector("#cap-img-desc")?.value,
        container.querySelector("#cap-excerpt")?.value
      ].filter(Boolean).join(" ");

      const warnEl = container.querySelector("#cap-patient-warn");
      const warnMsg = detectPatientDataWarning(combinedText);
      if (warnEl) {
        if (warnMsg) { warnEl.textContent = warnMsg; warnEl.hidden = false; }
        else { warnEl.hidden = true; }
      }

      const sugBox = container.querySelector("#cap-suggestions");
      if (sugBox && prefill.shareKind !== "text_only") {
        const sug = computeSuggestions(combinedText, state);
        const visibleTopics = sug.topics.filter((t) => !acceptedTopicIds.has(t.id) && !rejectedTopicIds.has(t.id));
        if (visibleTopics.length > 0) {
          sugBox.hidden = false;
          sugBox.innerHTML = '<p style="margin:0 0 8px;font-weight:600;">Suggested connections (pending your approval)</p>' +
            visibleTopics.map((t) => `
              <div class="row-actions" style="justify-content:space-between;margin-bottom:6px;">
                <span>${escapeHtml(t.name)}</span>
                <span class="row-actions">
                  <button type="button" class="btn btn-sm btn-primary" data-sug-accept="${escapeHtml(t.id)}">Accept</button>
                  <button type="button" class="btn btn-sm" data-sug-reject="${escapeHtml(t.id)}">Reject</button>
                </span>
              </div>`).join("");
          sugBox.querySelectorAll("[data-sug-accept]").forEach((b) => {
            b.addEventListener("click", () => {
              const tid = b.getAttribute("data-sug-accept");
              acceptedTopicIds.add(tid);
              const sel = container.querySelector("#cap-topic");
              if (sel) sel.value = tid;
              updateLiveHelpers();
            });
          });
          sugBox.querySelectorAll("[data-sug-reject]").forEach((b) => {
            b.addEventListener("click", () => {
              rejectedTopicIds.add(b.getAttribute("data-sug-reject"));
              updateLiveHelpers();
            });
          });
        } else {
          sugBox.hidden = true;
        }
      }
    }

    updateLiveHelpers();

    const form = container.querySelector("#capture-form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = container.querySelector("#cap-error");
      const dupEl = container.querySelector("#cap-dup-box");
      errEl.hidden = true;
      dupEl.hidden = true;

      try {
        let switchedFromDemo = false;
        if (isDemoMode()) {
          setDemoMode(false);
          switchedFromDemo = true;
        }
        const now = new Date().toISOString();
        const noteText = (container.querySelector("#cap-note")?.value || "").trim();
        const rawTags = (container.querySelector("#cap-tags")?.value || "")
          .split(",").map((t) => t.trim()).filter(Boolean);
        const pickedTopic = container.querySelector("#cap-topic")?.value || "";
        let topicIds = Array.from(new Set([...acceptedTopicIds, ...(pickedTopic ? [pickedTopic] : [])]));
        if (switchedFromDemo && topicIds.length > 0) {
          const realNow = await getAllData({ includeAttachmentBlobs: false });
          const realTopicIds = new Set(realNow.topics.filter((t) => !t.deletedAt).map((t) => t.id));
          topicIds = topicIds.filter((id) => realTopicIds.has(id));
        }

        let sourcePatch = {
          type: prefill.shareKind === "text_only" ? "note" : type,
          topicIds,
          tags: rawTags,
          jurisdiction: "unknown",
          publicationDate: "unknown",
          updatedDate: "unknown",
          readingState: "unread",
          approvalState: "approved",
          locators: []
        };

        if (prefill.shareKind === "text_only") {
          const title = (container.querySelector("#cap-title")?.value || "").trim() || "Shared note";
          if (!noteText) throw new Error("Shared note text cannot be empty.");
          sourcePatch.title = title;
          sourcePatch.url = "";
          sourcePatch.accessStatus = "public";
        } else if (type === "link") {
          const url = (container.querySelector("#cap-url")?.value || "").trim();
          const title = (container.querySelector("#cap-title")?.value || "").trim() || deriveTitleFromUrl(url);
          const locVal = (container.querySelector("#cap-locator")?.value || "").trim();
          const access = container.querySelector("#cap-access")?.value || defaultAccessStatusForUrl(url);
          const excerptText = (container.querySelector("#cap-excerpt")?.value || "").trim();

          const dup = await findDuplicateSource({ type: "link", url });
          if (dup) {
            dupEl.hidden = false;
            dupEl.innerHTML = `<strong>Already in your library:</strong> ${escapeHtml(dup.source.title)}. <a href="#/source/${encodeURIComponent(dup.source.id)}" class="footer-link">Open existing source</a>`;
            return;
          }
          sourcePatch.url = url;
          sourcePatch.title = title;
          sourcePatch.publisher = extractPublisher(url);
          sourcePatch.accessStatus = access;
          if (locVal) {
            sourcePatch.locators.push({
              id: generateId("loc"),
              kind: locVal.startsWith("#") ? "anchor" : "web_section",
              value: locVal,
              label: "Section",
              createdAt: now
            });
          }
          if (excerptText) sourcePatch.excerpt = { text: excerptText, permitted: true };
        } else if (type === "pdf") {
          const access = container.querySelector("#cap-access")?.value || "public";
          const rawTitle = (container.querySelector("#cap-title")?.value || "").trim();
          if (
            access === "login_required" ||
            access === "subscription" ||
            isRestrictedSource({ title: rawTitle, fileName: selectedFile?.name || "", accessStatus: access })
          ) {
            throw new Error("Paid/restricted sources (e.g. eTG, AMH, RACGP GP Learning) cannot store PDF files. Save a link or locator instead.");
          }
          // Pressing the explicit "Confirm permission & save PDF" submit button is the permission confirmation.
          const perm = true;
          const pdfRes = await savePdfAttachment(selectedFile, { permissionConfirmed: perm });
          if (pdfRes.duplicate && pdfRes.existingSource) {
            dupEl.hidden = false;
            dupEl.innerHTML = `<strong>This PDF is already in your library (same SHA-256 hash):</strong> ${escapeHtml(pdfRes.existingSource.title)}. <a href="#/source/${encodeURIComponent(pdfRes.existingSource.id)}" class="footer-link">Open existing source</a>`;
            return;
          }
          const title = rawTitle || pdfRes.attachment.fileName.replace(/\.pdf$/i, "");
          const pageVal = (container.querySelector("#cap-locator")?.value || "").trim();
          sourcePatch.url = "";
          sourcePatch.title = title;
          sourcePatch.accessStatus = "public";
          sourcePatch.attachmentId = pdfRes.attachment.id;
          sourcePatch.fileHash = pdfRes.attachment.sha256;
          sourcePatch._newlyCreatedAttachmentId = pdfRes.duplicate ? null : pdfRes.attachment.id;
          if (pageVal) {
            sourcePatch.locators.push({ id: generateId("loc"), kind: "pdf_page", value: pageVal, label: "PDF page", createdAt: now });
          }
        } else if (type === "book") {
          const bookTitle = (container.querySelector("#cap-book-title")?.value || "").trim();
          if (!bookTitle) throw new Error("Please enter a book title.");
          const author = (container.querySelector("#cap-book-author")?.value || "").trim();
          const edition = (container.querySelector("#cap-book-edition")?.value || "").trim();
          const chapter = (container.querySelector("#cap-book-chapter")?.value || "").trim();
          const page = (container.querySelector("#cap-book-page")?.value || "").trim();
          const entryTitle = (container.querySelector("#cap-title")?.value || "").trim() || bookTitle;
          const excerptText = (container.querySelector("#cap-excerpt")?.value || "").trim();

          if (!allowDuplicateOnce) {
            const dup = await findDuplicateSource({ type: "book", book: { title: bookTitle, edition: edition || "unknown" }, title: entryTitle });
            if (dup) {
              dupEl.hidden = false;
              dupEl.innerHTML = `<strong>Similar book already in your library:</strong> ${escapeHtml(dup.source.title)} (${escapeHtml(dup.source.book?.edition || "unknown edition")}). <div class="row-actions" style="margin-top:var(--space-2);"><a href="#/source/${encodeURIComponent(dup.source.id)}" class="btn btn-sm">Open existing</a><button type="button" class="btn btn-sm" id="cap-keep-both-btn">Save as a separate copy</button></div>`;
              dupEl.querySelector("#cap-keep-both-btn")?.addEventListener("click", () => { allowDuplicateOnce = true; form.requestSubmit(); });
              return;
            }
          }
          allowDuplicateOnce = false;
          await setMeta("lastBookTitle", bookTitle);
          sourcePatch.url = "";
          sourcePatch.title = entryTitle;
          sourcePatch.publisher = bookTitle;
          sourcePatch.authors = author;
          sourcePatch.accessStatus = "public";
          sourcePatch.book = { title: bookTitle, author, edition: edition || "unknown", chapter, page };
          const locParts = [edition ? "Ed. " + edition : "", chapter, page].filter(Boolean);
          if (locParts.length > 0) {
            sourcePatch.locators.push({ id: generateId("loc"), kind: "book", value: locParts.join(" · "), label: "Book page", createdAt: now });
          }
          if (excerptText) sourcePatch.excerpt = { text: excerptText, permitted: true };
        } else if (type === "video") {
          const url = (container.querySelector("#cap-url")?.value || "").trim();
          const title = (container.querySelector("#cap-title")?.value || "").trim() || deriveTitleFromUrl(url);
          const startRaw = (container.querySelector("#cap-vid-start")?.value || "").trim();
          const endRaw = (container.querySelector("#cap-vid-end")?.value || "").trim();
          const startSec = startRaw ? parseTimestampToSeconds(startRaw) : null;
          const endSec = endRaw ? parseTimestampToSeconds(endRaw) : null;
          if (startRaw && startSec === null) throw new Error("Start timestamp must be MM:SS, HH:MM:SS, or seconds.");
          if (endRaw && endSec === null) throw new Error("End timestamp must be MM:SS, HH:MM:SS, or seconds.");
          if (startSec !== null && endSec !== null && endSec < startSec) throw new Error("End timestamp must be after start timestamp.");

          const dup = await findDuplicateSource({ type: "video", url });
          const locVal = startSec !== null
            ? (endSec !== null ? formatSecondsToTimestamp(startSec) + "–" + formatSecondsToTimestamp(endSec) : formatSecondsToTimestamp(startSec))
            : "";

          if (dup) {
            if (locVal) {
              const nextLocs = [...(dup.source.locators || []), { id: generateId("loc"), kind: "video_time", value: locVal, label: "Timestamp", startSec, endSec, createdAt: now }];
              const mergedTopics = Array.from(new Set([...(dup.source.topicIds || []), ...topicIds]));
              const mergedTags = Array.from(new Set([...(dup.source.tags || []), ...rawTags]));
              const updated = await saveSource({ ...dup.source, locators: nextLocs, topicIds: mergedTopics, tags: mergedTags });
              if (noteText) {
                await saveNote({ sourceId: updated.id, topicId: mergedTopics[0] || null, kind: "note", text: noteText });
              }
              if (onSaved) await onSaved(updated, "Timestamp added to existing video.");
              return;
            }
            dupEl.hidden = false;
            dupEl.innerHTML = `<strong>Video already in your library:</strong> ${escapeHtml(dup.source.title)}. <a href="#/source/${encodeURIComponent(dup.source.id)}" class="footer-link">Open existing source</a>`;
            return;
          }

          sourcePatch.url = url;
          sourcePatch.title = title;
          sourcePatch.publisher = extractPublisher(url);
          sourcePatch.accessStatus = defaultAccessStatusForUrl(url);
          sourcePatch.video = { startSec, endSec };
          if (locVal) {
            sourcePatch.locators.push({ id: generateId("loc"), kind: "video_time", value: locVal, label: "Timestamp", startSec, endSec, createdAt: now });
          }
        } else if (type === "image") {
          const url = (container.querySelector("#cap-url")?.value || "").trim();
          const imgUrl = (container.querySelector("#cap-img-url")?.value || "").trim();
          const title = (container.querySelector("#cap-title")?.value || "").trim() || deriveTitleFromUrl(url);
          const desc = (container.querySelector("#cap-img-desc")?.value || "").trim();
          const access = container.querySelector("#cap-access")?.value || "public";
          if (!allowDuplicateOnce && url) {
            const dup = await findDuplicateSource({ type: "image", url });
            if (dup) {
              dupEl.hidden = false;
              dupEl.innerHTML = `<strong>Image source already in your library:</strong> ${escapeHtml(dup.source.title)}. <div class="row-actions" style="margin-top:var(--space-2);"><a href="#/source/${encodeURIComponent(dup.source.id)}" class="btn btn-sm">Open existing</a><button type="button" class="btn btn-sm" id="cap-keep-both-btn">Save as a separate copy</button></div>`;
              dupEl.querySelector("#cap-keep-both-btn")?.addEventListener("click", () => { allowDuplicateOnce = true; form.requestSubmit(); });
              return;
            }
          }
          allowDuplicateOnce = false;
          sourcePatch.url = url;
          sourcePatch.title = title;
          sourcePatch.publisher = extractPublisher(url);
          sourcePatch.accessStatus = access;
          sourcePatch.image = { imageUrl: imgUrl, sourcePageUrl: url, description: desc, permissionNote: "External link only" };
          sourcePatch.locators.push({ id: generateId("loc"), kind: "image", value: desc || "Source page recorded", label: "Image link", createdAt: now });
        }

        const orphanAttId = sourcePatch._newlyCreatedAttachmentId || null;
        delete sourcePatch._newlyCreatedAttachmentId;
        let saved;
        try {
          saved = await saveSource(sourcePatch);
        } catch (saveErr) {
          if (orphanAttId) await deleteAttachmentById(orphanAttId);
          throw saveErr;
        }
        if (noteText) {
          await saveNote({ sourceId: saved.id, topicId: topicIds[0] || null, kind: "note", text: noteText });
        }
        const toastMsg = switchedFromDemo ? "Saved to your library — demo switched off" : (mode === "later" || prefill.shareKind === "text_only" ? "Saved for later" : "Reference saved");
        if (onSaved) await onSaved(saved, toastMsg);
      } catch (err) {
        errEl.textContent = err?.message || String(err);
        errEl.hidden = false;
      }
    });
  }

  render();
}
