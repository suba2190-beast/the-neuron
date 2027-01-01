// P3a module: Study (Flashcards, Short-answer self-check, Leitner 1/3/7/16/35 days, Create/Edit per screen 25,
// Android session per screen 13 hiding bottom nav/FAB with End session) and Progress (real attempt counts only).
// Zero external calls. Never invents clinical answers or readiness scores. No personal names.

import {
  saveFlashcard, saveQuestion, recordAttempt, recordSession,
  moveToTrash, setMeta, generateId
} from "./db.js?v=2";
import { detectPatientDataWarning } from "./restricted.js";
import { escapeHtml } from "./search.js?v=2";
import { icon } from "./icons.js?v=2";

export const DEFAULT_LEITNER_INTERVALS = [1, 3, 7, 16, 35];

// Leitner 5-box scheduler (days)
export function scheduleNext(prevSched, rating, intervals = DEFAULT_LEITNER_INTERVALS, nowMs = Date.now()) {
  const iv = Array.isArray(intervals) && intervals.length === 5 ? intervals : DEFAULT_LEITNER_INTERVALS;
  const curBox = Math.min(5, Math.max(1, Number(prevSched?.box) || 1));
  let nextBox = curBox;
  let days = iv[0];
  let lapses = Number(prevSched?.lapses) || 0;

  if (rating === "again" || rating === "missed" || rating === "unsure") {
    nextBox = 1;
    days = iv[0];
    lapses += 1;
  } else if (rating === "hard" || rating === "partly") {
    nextBox = curBox;
    days = Math.max(1, Math.round(iv[curBox - 1] / 2));
  } else if (rating === "good" || rating === "got_it") {
    nextBox = Math.min(5, curBox + 1);
    days = iv[nextBox - 1];
  } else if (rating === "easy") {
    nextBox = Math.min(5, curBox + 2);
    days = iv[nextBox - 1];
  }

  const dueAt = new Date(nowMs + days * 24 * 60 * 60 * 1000).toISOString();
  return { box: nextBox, dueAt, lastResult: rating, lapses };
}

export function isDueNow(item, nowIso = new Date().toISOString()) {
  const due = item?.sched?.dueAt;
  return !due || due <= nowIso;
}

// Compute suggested study topic with clear reason (FR-30, FR-34)
export function computeSuggestedStudy(state, nowIso = new Date().toISOString()) {
  const todayStr = nowIso.slice(0, 10);
  if (state.meta.dismissedStudyDate === todayStr) return null;

  const activeTopics = state.topics.filter((t) => !t.deletedAt);
  const activeCards = state.flashcards.filter((c) => !c.deletedAt);
  const activeQs = state.questions.filter((q) => !q.deletedAt);
  const activeSources = state.sources.filter((s) => !s.deletedAt && s.approvalState === "approved");

  // Priority 1: Topic with most due cards/questions today
  let bestDue = null;
  for (const t of activeTopics) {
    const dueCount = [...activeCards, ...activeQs].filter((x) => (x.topicIds || []).includes(t.id) && isDueNow(x, nowIso)).length;
    if (dueCount > 0 && (!bestDue || dueCount > bestDue.count)) {
      bestDue = { topic: t, count: dueCount, reason: dueCount + " item" + (dueCount === 1 ? "" : "s") + " due today" };
    }
  }
  if (bestDue) return bestDue;

  // Priority 2: Highest share of Again/Missed in last 10 attempts (min 3 attempts)
  let bestWeak = null;
  for (const t of activeTopics) {
    const tAttempts = state.attempts.filter((a) => (a.topicIds || []).includes(t.id)).sort((a, b) => (b.at || "").localeCompare(a.at || "")).slice(0, 10);
    if (tAttempts.length >= 3) {
      const misses = tAttempts.filter((a) => ["again", "missed", "unsure"].includes(a.result)).length;
      const ratio = misses / tAttempts.length;
      if (misses > 0 && (!bestWeak || ratio > bestWeak.ratio)) {
        bestWeak = { topic: t, ratio, reason: misses + " of your last " + tAttempts.length + " attempts marked Again/Missed" };
      }
    }
  }
  if (bestWeak) return bestWeak;

  // Priority 3: Topic with approved sources but never practised
  for (const t of activeTopics) {
    const hasSrc = activeSources.some((s) => (s.topicIds || []).includes(t.id));
    const hasAtt = state.attempts.some((a) => (a.topicIds || []).includes(t.id));
    if (hasSrc && !hasAtt) {
      return { topic: t, reason: "Has saved sources, not practised yet" };
    }
  }
  return null;
}

// Deterministic library-locator questions (deterministic, never states clinical facts)
function buildDeterministicQuestions(topicId, state) {
  const sources = state.sources.filter((s) => !s.deletedAt && s.approvalState === "approved" && (s.topicIds || []).includes(topicId));
  const out = [];
  for (const s of sources) {
    const loc = (s.locators || []).map((l) => l.value).filter(Boolean).join(" · ");
    if (loc) {
      out.push({
        id: "det-" + s.id,
        itemType: "question",
        deterministic: true,
        topicIds: [topicId],
        prompt: "Where did you save \"" + s.title + "\"?",
        answerText: "Saved locator: " + loc + " (Built from your library)",
        sourceId: s.id,
        origin: "from_locator"
      });
    }
  }
  return out;
}

export function renderStudyView(root, state, ctx, initialTopicId = null) {
  let activeSession = null; // { id, mode, topicId, topicName, reason, startedAt, queue: [], idx: 0, revealed: false, doneCount: 0 }
  let editorMode = null;    // null | { kind: "flashcard"|"question", item: null|obj }
  const intervals = state.meta.settings?.leitnerIntervals || DEFAULT_LEITNER_INTERVALS;

  function setSessionBodyClass(on) {
    document.body.classList.toggle("study-session-active", Boolean(on));
  }

  function startSession(topicId, mode = "self", reason = "") {
    const topic = state.topics.find((t) => t.id === topicId && !t.deletedAt);
    const nowIso = new Date().toISOString();
    const cards = state.flashcards
      .filter((c) => !c.deletedAt && (!topicId || (c.topicIds || []).includes(topicId)))
      .map((c) => ({ ...c, itemType: "flashcard" }));
    const qs = state.questions
      .filter((q) => !q.deletedAt && (!topicId || (q.topicIds || []).includes(topicId)))
      .map((q) => ({ ...q, itemType: "question" }));

    let queue = [...cards, ...qs].sort((a, b) => (isDueNow(b, nowIso) ? 1 : 0) - (isDueNow(a, nowIso) ? 1 : 0));
    if (queue.length === 0 && topicId) {
      queue = buildDeterministicQuestions(topicId, state);
    }
    queue = queue.slice(0, 20);

    activeSession = {
      id: generateId("sess"),
      mode,
      topicId: topicId || null,
      topicName: topic ? topic.name : "All due items",
      reason,
      startedAt: nowIso,
      queue,
      idx: 0,
      revealed: false,
      doneCount: 0,
      finished: queue.length === 0
    };
    setSessionBodyClass(true);
    render();
  }

  async function endSession() {
    if (activeSession && activeSession.doneCount > 0) {
      await recordSession({
        id: activeSession.id,
        mode: activeSession.mode,
        topicIds: activeSession.topicId ? [activeSession.topicId] : [],
        startedAt: activeSession.startedAt,
        endedAt: new Date().toISOString(),
        itemCount: activeSession.doneCount,
        suggestionReason: activeSession.reason || ""
      });
      await ctx.refresh();
    }
    activeSession = null;
    setSessionBodyClass(false);
    render();
  }

  function render() {
    const activeTopics = state.topics.filter((t) => !t.deletedAt);
    const activeSources = state.sources.filter((s) => !s.deletedAt && s.approvalState === "approved");
    const sourceMap = new Map(activeSources.map((s) => [s.id, s]));

    // ---------- Screen 25: Create / Edit card or question ----------
    if (editorMode) {
      setSessionBodyClass(false);
      const isQ = editorMode.kind === "question";
      const it = editorMode.item;
      root.innerHTML = `
        <div class="page-header">
          <div>
            <p class="page-eyebrow">Study ${icon("chevron-right", { size: 14 })} ${it ? "Edit" : "Create"}</p>
            <h1 class="page-title">${it ? "Edit study item" : "Create study item"}</h1>
          </div>
          <button type="button" class="btn" id="ed-cancel-top">Cancel</button>
        </div>
        <form id="study-item-form" class="card">
          ${!it ? `
            <div class="tabs" role="group" aria-label="Study item type">
              <button type="button" class="tab-btn ${!isQ ? "active" : ""}" data-ed-kind="flashcard">Flashcard</button>
              <button type="button" class="tab-btn ${isQ ? "active" : ""}" data-ed-kind="question">Short question</button>
            </div>` : ""}
          <div class="field">
            <label for="st-front">${isQ ? "Question prompt" : "Front (question)"}</label>
            <textarea id="st-front" class="textarea" required>${escapeHtml(isQ ? (it?.prompt || "") : (it?.front || ""))}</textarea>
          </div>
          <div class="field">
            <label for="st-back">${isQ ? "Your reference answer / key points (optional · never enter patient details)" : "Back (answer · never enter patient details)"}</label>
            <textarea id="st-back" class="textarea" ${isQ ? "" : "required"}>${escapeHtml(isQ ? (it?.answerText || "") : (it?.back || ""))}</textarea>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="st-topic">Topic</label>
              <select id="st-topic" class="select">
                <option value="">No topic</option>
                ${activeTopics.map((t) => `<option value="${escapeHtml(t.id)}" ${(it?.topicIds || []).includes(t.id) ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label for="st-source">Linked approved source (optional)</label>
              <select id="st-source" class="select">
                <option value="">No source linked</option>
                ${activeSources.map((s) => `<option value="${escapeHtml(s.id)}" ${it?.sourceId === s.id ? "selected" : ""}>${escapeHtml(s.title)}</option>`).join("")}
              </select>
            </div>
          </div>
          <div id="st-warn" class="card card-warn" role="alert" hidden></div>
          <div class="row-actions">
            <button type="submit" class="btn btn-primary">Save ${isQ ? "question" : "card"}</button>
            <button type="button" class="btn" id="ed-cancel">Cancel</button>
            ${it ? '<button type="button" class="btn btn-danger" id="ed-delete">Delete</button>' : ""}
          </div>
        </form>
      `;

      root.querySelectorAll("[data-ed-kind]").forEach((b) => b.addEventListener("click", () => {
        editorMode = { kind: b.getAttribute("data-ed-kind"), item: null };
        render();
      }));
      const cancel = () => { editorMode = null; render(); };
      root.querySelector("#ed-cancel")?.addEventListener("click", cancel);
      root.querySelector("#ed-cancel-top")?.addEventListener("click", cancel);
      root.querySelector("#ed-delete")?.addEventListener("click", async () => {
        await moveToTrash(isQ ? "questions" : "flashcards", it.id);
        editorMode = null;
        await ctx.refresh();
        ctx.toast("Moved to Trash.");
        render();
      });
      root.querySelector("#study-item-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const front = root.querySelector("#st-front").value.trim();
        const back = root.querySelector("#st-back").value.trim();
        const tid = root.querySelector("#st-topic").value;
        const sid = root.querySelector("#st-source").value || null;
        if (isQ) {
          await saveQuestion({ id: it?.id, prompt: front, answerText: back, topicIds: tid ? [tid] : [], sourceId: sid });
        } else {
          await saveFlashcard({ id: it?.id, front, back, topicIds: tid ? [tid] : [], sourceId: sid });
        }
        editorMode = null;
        await ctx.refresh();
        ctx.toast(isQ ? "Question saved." : "Flashcard saved.");
        render();
      });
      return;
    }

    // ---------- Active Session (Screens 08 & 13) ----------
    if (activeSession) {
      if (activeSession.finished || activeSession.idx >= activeSession.queue.length) {
        root.innerHTML = `
          <div class="page-header">
            <div>
              <p class="page-eyebrow">Study · Session complete</p>
              <h1 class="page-title">${escapeHtml(activeSession.topicName)}</h1>
            </div>
            <button type="button" class="btn btn-primary" id="end-sess-btn">End session</button>
          </div>
          <div class="card">
            <p>${activeSession.doneCount === 0 ? "No flashcards or questions in this topic yet." : "Completed " + activeSession.doneCount + " item" + (activeSession.doneCount === 1 ? "" : "s") + ". Your schedule has been updated on this device."}</p>
            <div class="row-actions">
              <button type="button" class="btn btn-primary" id="done-back-btn">Back to Study</button>
              <a href="#/progress" class="btn">View progress</a>
            </div>
          </div>
        `;
        root.querySelector("#end-sess-btn")?.addEventListener("click", endSession);
        root.querySelector("#done-back-btn")?.addEventListener("click", endSession);
        return;
      }

      const item = activeSession.queue[activeSession.idx];
      const src = item.sourceId ? sourceMap.get(item.sourceId) : null;
      const locText = src ? (src.locators || []).map((l) => l.value).filter(Boolean).join(" · ") : "";
      const isQ = item.itemType === "question";
      const srcNotes = src ? state.notes.filter((n) => !n.deletedAt && n.sourceId === src.id) : [];

      root.innerHTML = `
        <div class="page-header" style="margin-bottom:var(--space-4);">
          <div>
            <p class="page-eyebrow">Study · ${escapeHtml(activeSession.topicName)} · ${activeSession.idx + 1} / ${activeSession.queue.length}</p>
            <span class="chip chip-device"><span class="chip-dot" aria-hidden="true"></span>This device only</span>
          </div>
          <button type="button" class="btn" id="end-sess-btn">End session</button>
        </div>

        <article class="card" style="padding:var(--space-6);">
          <div class="source-meta" style="margin-bottom:var(--space-3);">
            <span class="badge badge-info">${isQ ? "Short question" : "Flashcard"}</span>
            ${item.deterministic ? '<span class="badge badge-approved">Built from your library</span>' : ""}
            ${item.origin === "from_note" ? '<span class="badge badge-note">From your note — not published guidance</span>' : ""}
            ${item.sched ? '<span class="muted">Box ' + item.sched.box + ' of 5</span>' : ""}
          </div>
          <h2 style="margin-top:0;font-size:var(--font-size-2xl);line-height:var(--line-height-snug);">${escapeHtml(isQ ? item.prompt : item.front)}</h2>

          ${isQ && !activeSession.revealed ? `
            <div class="field" style="margin-top:var(--space-4);">
              <label for="short-ans-input">Your answer (optional — write or think it, then check against the source; never enter patient details)</label>
              <textarea id="short-ans-input" class="textarea" placeholder="Optional notes before checking…"></textarea>
            </div>
            <button type="button" class="btn btn-primary" id="reveal-btn">Check against source</button>
          ` : !activeSession.revealed ? `
            <button type="button" class="btn btn-primary" id="reveal-btn" style="margin-top:var(--space-4);">Reveal answer</button>
          ` : `
            <div class="card card-alt" style="margin-top:var(--space-4);">
              <p class="page-eyebrow">${isQ ? "Self-check reference" : "Revealed answer"}</p>
              ${(isQ ? item.answerText : item.back) ? '<p style="margin:6px 0 10px;">' + escapeHtml(isQ ? item.answerText : item.back) + '</p>' : '<p class="muted" style="margin:6px 0 10px;">Check your answer against the linked source below.</p>'}
              ${src ? `
                <div class="row-actions" style="margin-top:8px;">
                  <span class="badge badge-approved">Source: ${escapeHtml(src.title)}</span>
                  ${locText ? '<span class="locator-pill">' + escapeHtml(locText) + '</span>' : ""}
                  ${src.url ? '<a href="' + escapeHtml(src.url) + '" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Open original ${icon("external-link", { size: 15 })}</a>' : ""}
                </div>
              ` : '<p class="muted" style="margin:0;">No source linked.</p>'}
              ${srcNotes.length > 0 ? '<div class="card card-note" style="margin-top:12px;"><strong>Personal note:</strong> ' + escapeHtml(srcNotes[0].text) + '</div>' : ""}
            </div>

            <div class="rating-grid" role="group" aria-label="Rate your recall">
              ${isQ ? `
                <button type="button" class="btn btn-danger" data-rate="missed">Missed</button>
                <button type="button" class="btn" data-rate="unsure">Unsure</button>
                <button type="button" class="btn" data-rate="partly">Partly</button>
                <button type="button" class="btn btn-primary" data-rate="got_it">Got it</button>
              ` : `
                <button type="button" class="btn btn-danger" data-rate="again">Again</button>
                <button type="button" class="btn" data-rate="hard">Hard</button>
                <button type="button" class="btn" data-rate="good">Good</button>
                <button type="button" class="btn btn-primary" data-rate="easy">Easy</button>
              `}
            </div>
          `}
        </article>
      `;

      root.querySelector("#end-sess-btn")?.addEventListener("click", endSession);
      root.querySelector("#reveal-btn")?.addEventListener("click", () => {
        activeSession.revealed = true;
        render();
      });
      root.querySelectorAll("[data-rate]").forEach((b) => b.addEventListener("click", async () => {
        const rating = b.getAttribute("data-rate");
        await recordAttempt({
          sessionId: activeSession.id,
          itemType: item.itemType,
          itemId: item.id,
          topicIds: item.topicIds || (activeSession.topicId ? [activeSession.topicId] : []),
          result: rating
        });
        if (!item.deterministic) {
          const nextSched = scheduleNext(item.sched, rating, intervals);
          if (item.itemType === "flashcard") await saveFlashcard({ id: item.id, sched: nextSched });
          else await saveQuestion({ id: item.id, sched: nextSched });
        }
        activeSession.doneCount += 1;
        if (rating === "again" || rating === "missed") {
          // Re-queue later in this session
          activeSession.queue.push({ ...item });
        }
        activeSession.idx += 1;
        activeSession.revealed = false;
        await ctx.refresh();
        render();
      }));
      return;
    }

    // ---------- Study Home / Topic Selection ----------
    setSessionBodyClass(false);
    const suggestion = computeSuggestedStudy(state);
    const activeCards = state.flashcards.filter((c) => !c.deletedAt);
    const activeQs = state.questions.filter((q) => !q.deletedAt);
    const activeNotes = state.notes.filter((n) => !n.deletedAt);

    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow">Study</p>
          <h1 class="page-title">Revision</h1>
          <p class="page-lead">Choose a topic yourself or take a suggestion based on your real history. Leitner boxes: ${intervals.join(" / ")} days.</p>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-primary" id="new-card-btn">${icon("plus", { size: 15 })} Flashcard</button>
          <button type="button" class="btn" id="new-q-btn">${icon("plus", { size: 15 })} Short question</button>
        </div>
      </div>

      ${suggestion ? `
        <section class="card card-alt">
          <p class="page-eyebrow">Suggested for today</p>
          <h2 style="margin:4px 0;">${escapeHtml(suggestion.topic.name)}</h2>
          <p class="muted" style="margin:0 0 12px;">Reason: ${escapeHtml(suggestion.reason)}</p>
          <div class="row-actions">
            <button type="button" class="btn btn-primary" id="start-sug-btn">Start suggested session</button>
            <button type="button" class="btn" id="dismiss-sug-btn">Not today</button>
          </div>
        </section>
      ` : ""}

      <section class="card">
        <h2 style="margin-top:0;">Choose a topic</h2>
        <div class="item-list">
          ${activeTopics.map((t) => {
            const count = activeCards.filter((c) => (c.topicIds || []).includes(t.id)).length + activeQs.filter((q) => (q.topicIds || []).includes(t.id)).length;
            const due = [...activeCards, ...activeQs].filter((x) => (x.topicIds || []).includes(t.id) && isDueNow(x)).length;
            return `
              <div class="row-actions" style="justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--color-border);">
                <span><strong>${escapeHtml(t.name)}</strong> <span class="muted">· ${count} saved item${count === 1 ? "" : "s"} (${due} due)</span></span>
                <button type="button" class="btn btn-sm btn-primary" data-start-topic="${escapeHtml(t.id)}">Start</button>
              </div>
            `;
          }).join("")}
        </div>
      </section>

      <section class="card">
        <h2 style="margin-top:0;">Your flashcards &amp; questions (${activeCards.length + activeQs.length})</h2>
        ${activeCards.length + activeQs.length === 0 ? '<p class="muted">No flashcards or questions yet. Create one above, or turn one of your personal notes into a card below.</p>' : `
          <div class="item-list">
            ${activeCards.map((c) => `
              <div class="row-actions" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--color-border);">
                <span><span class="badge badge-info">Card</span> ${escapeHtml(c.front)} <span class="muted">(Box ${c.sched?.box || 1})</span></span>
                <button type="button" class="btn btn-sm" data-edit-fc="${escapeHtml(c.id)}">Edit</button>
              </div>`).join("")}
            ${activeQs.map((q) => `
              <div class="row-actions" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--color-border);">
                <span><span class="badge badge-info">Question</span> ${escapeHtml(q.prompt)}</span>
                <button type="button" class="btn btn-sm" data-edit-q="${escapeHtml(q.id)}">Edit</button>
              </div>`).join("")}
          </div>`}
        ${activeNotes.length > 0 ? `
          <div style="margin-top:16px;">
            <button type="button" class="btn btn-sm" id="make-from-note-btn">Make flashcard from latest personal note</button>
          </div>` : ""}
      </section>
    `;

    root.querySelector("#new-card-btn")?.addEventListener("click", () => { editorMode = { kind: "flashcard", item: null }; render(); });
    root.querySelector("#new-q-btn")?.addEventListener("click", () => { editorMode = { kind: "question", item: null }; render(); });
    root.querySelector("#start-sug-btn")?.addEventListener("click", () => startSession(suggestion.topic.id, "suggested", suggestion.reason));
    root.querySelector("#dismiss-sug-btn")?.addEventListener("click", async () => {
      await setMeta("dismissedStudyDate", new Date().toISOString().slice(0, 10));
      await ctx.refresh();
      render();
    });
    root.querySelectorAll("[data-start-topic]").forEach((b) => b.addEventListener("click", () => startSession(b.getAttribute("data-start-topic"), "self")));
    root.querySelectorAll("[data-edit-fc]").forEach((b) => b.addEventListener("click", () => {
      editorMode = { kind: "flashcard", item: activeCards.find((c) => c.id === b.getAttribute("data-edit-fc")) };
      render();
    }));
    root.querySelectorAll("[data-edit-q]").forEach((b) => b.addEventListener("click", () => {
      editorMode = { kind: "question", item: activeQs.find((q) => q.id === b.getAttribute("data-edit-q")) };
      render();
    }));
    root.querySelector("#make-from-note-btn")?.addEventListener("click", async () => {
      const latest = activeNotes[0];
      await saveFlashcard({
        front: "Recall your note" + (latest.sourceId ? " on " + (sourceMap.get(latest.sourceId)?.title || "saved source") : ""),
        back: latest.text,
        topicIds: latest.topicId ? [latest.topicId] : [],
        sourceId: latest.sourceId || null,
        origin: "from_note"
      });
      await ctx.refresh();
      ctx.toast("Flashcard created from personal note.");
      render();
    });
  }

  if (initialTopicId) startSession(initialTopicId, "self");
  else render();

  return () => setSessionBodyClass(false);
}

// ---------- Progress View (Screen 09 — real attempts only, zero invented scores) ----------
export function renderProgressView(root, state, ctx) {
  const nowMs = Date.now();
  const fourteenDaysAgo = new Date(nowMs - 14 * 24 * 60 * 60 * 1000).toISOString();
  const recentSessions = state.sessions.filter((s) => (s.endedAt || s.startedAt || "") >= fourteenDaysAgo);
  const totalAttempts = state.attempts.length;
  const activeCards = state.flashcards.filter((c) => !c.deletedAt);
  const activeQs = state.questions.filter((q) => !q.deletedAt);
  const dueToday = [...activeCards, ...activeQs].filter((x) => isDueNow(x)).length;
  const activeTopics = state.topics.filter((t) => !t.deletedAt);

  if (totalAttempts === 0 && state.sessions.length === 0) {
    root.innerHTML = `
      <div class="page-header">
        <div>
          <p class="page-eyebrow">Progress</p>
          <h1 class="page-title">Your practice so far</h1>
          <p class="page-lead">Only real attempts and completed sessions are counted. No readiness scores.</p>
        </div>
      </div>
      <div class="card">
        <p style="margin-top:0;"><strong>No sessions yet.</strong> Start a short study session to record real practice counts by topic.</p>
        <a href="#/study" class="btn btn-primary">Go to Study</a>
      </div>
    `;
    return;
  }

  const chapterStats = activeTopics.map((t) => {
    const tAtts = state.attempts.filter((a) => (a.topicIds || []).includes(t.id));
    const againCount = tAtts.filter((a) => ["again", "missed", "unsure"].includes(a.result)).length;
    const dueCount = [...activeCards, ...activeQs].filter((x) => (x.topicIds || []).includes(t.id) && isDueNow(x)).length;
    return { topic: t, practised: tAtts.length, againCount, dueCount };
  });

  const revisit = chapterStats.filter((c) => c.againCount > 0 || c.dueCount > 0).sort((a, b) => (b.againCount + b.dueCount) - (a.againCount + a.dueCount)).slice(0, 4);

  root.innerHTML = `
    <div class="page-header">
      <div>
        <p class="page-eyebrow">Progress</p>
        <h1 class="page-title">Your practice so far</h1>
        <p class="page-lead">Only real attempts and completed sessions are counted. No readiness scores.</p>
      </div>
    </div>

    <div class="stat-grid">
      <div class="card"><span class="muted">Sessions, last 14 days</span><p class="stat-value">${recentSessions.length}</p></div>
      <div class="card"><span class="muted">Items reviewed</span><p class="stat-value">${totalAttempts}</p></div>
      <div class="card"><span class="muted">Due today</span><p class="stat-value">${dueToday}</p></div>
    </div>

    <section class="card">
      <h2 style="margin-top:0;">By topic</h2>
      ${chapterStats.map((c) => `
        <div style="margin-bottom:14px;">
          <div class="row-actions" style="justify-content:space-between;">
            <strong>${escapeHtml(c.topic.name)}</strong>
            <span class="muted">${c.practised === 0 ? "Not started" : c.practised + " practised · " + c.againCount + " Again/Missed"}</span>
          </div>
          <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${Math.min(100, c.practised * 10)}%;"></div></div>
        </div>
      `).join("")}
    </section>

    ${revisit.length > 0 ? `
      <section class="card">
        <h2 style="margin-top:0;">Worth revisiting</h2>
        ${revisit.map((c) => `
          <div class="row-actions" style="justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--color-border);">
            <span><strong>${escapeHtml(c.topic.name)}</strong> · <span class="muted">${c.againCount > 0 ? c.againCount + " marked Again/Missed" : c.dueCount + " due today"}</span></span>
            <a href="#/study?topic=${encodeURIComponent(c.topic.id)}" class="btn btn-sm btn-primary">Revise</a>
          </div>
        `).join("")}
      </section>` : ""}

    <section class="card card-alt">
      <h2 style="margin-top:0;">Backup</h2>
      <p class="muted">Study history travels with your backup file. All data stays on this device only.</p>
      <a href="#/settings" class="btn btn-sm">Settings &amp; backup</a>
    </section>
  `;
}
