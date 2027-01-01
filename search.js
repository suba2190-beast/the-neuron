// Local-only fast keyword search across topics, sources (all types, locators, tags), notes, and glossary.
// Zero network calls. Safe HTML escaping before highlight marks.

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function tokenize(query) {
  return String(query || "")
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

export function highlightMatches(text, query) {
  const safe = escapeHtml(text);
  const tokens = tokenize(query);
  if (tokens.length === 0) return safe;
  const escapedTokens = tokens
    .map((t) => t.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
    .sort((a, b) => b.length - a.length);
  const re = new RegExp("(" + escapedTokens.join("|") + ")", "gi");
  return safe.replace(re, "<mark>$1</mark>");
}

// Expand query using glossary terms, abbreviations, and synonyms (FR-04, FR-16, FR-17)
export function expandWithGlossary(query, glossary = []) {
  const qLower = String(query || "").toLowerCase().trim();
  const baseTokens = tokenize(query);
  const expandedTerms = new Set();
  const matchedTopicIds = new Set();

  for (const g of glossary) {
    const forms = [g.term, g.abbreviation, ...(g.synonyms || [])]
      .map((s) => String(s || "").toLowerCase().trim())
      .filter(Boolean);
    const hit = forms.some((f) => f === qLower || baseTokens.includes(f) || (f.length >= 3 && qLower.includes(f)));
    if (hit) {
      for (const f of forms) {
        if (f !== qLower) expandedTerms.add(f);
      }
      for (const tid of (g.topicIds || [])) matchedTopicIds.add(tid);
    }
  }
  return {
    baseTokens,
    expandedTerms: Array.from(expandedTerms),
    matchedTopicIds
  };
}

export function runSearch(query, data, filters = {}) {
  const { topics = [], sources = [], notes = [], glossary = [] } = data;
  const { baseTokens, expandedTerms, matchedTopicIds } = expandWithGlossary(query, glossary);
  const hasQuery = baseTokens.length > 0;

  const activeTopics = topics.filter((t) => !t.deletedAt);
  const topicMap = new Map(activeTopics.map((t) => [t.id, t]));

  const activeNotes = notes.filter((n) => !n.deletedAt);
  const notesBySource = new Map();
  for (const n of activeNotes) {
    if (n.sourceId) {
      if (!notesBySource.has(n.sourceId)) notesBySource.set(n.sourceId, []);
      notesBySource.get(n.sourceId).push(n);
    }
  }

  function matchesQuery(haystack, topicIds = []) {
    if (!hasQuery) return true;
    const lower = haystack.toLowerCase();
    if (baseTokens.every((tok) => lower.includes(tok))) return true;
    if (expandedTerms.some((term) => lower.includes(term))) return true;
    if (topicIds.some((tid) => matchedTopicIds.has(tid))) return true;
    return false;
  }

  // Filter sources
  const statusFilter = filters.status || "approved"; // approved | saved_for_later | out_of_date | trashed | all
  const matchedSources = [];
  for (const s of sources) {
    if (statusFilter === "trashed") {
      if (!s.deletedAt) continue;
    } else {
      if (s.deletedAt) continue;
      if (statusFilter === "approved" && s.approvalState !== "approved") continue;
      if (statusFilter === "saved_for_later" && s.status !== "inbox") continue;
      if (statusFilter === "out_of_date" && s.staleState === "none") continue;
    }
    if (filters.topicId && !(s.topicIds || []).includes(filters.topicId)) continue;
    if (filters.type && s.type !== filters.type) continue;
    if (filters.readingState && s.readingState !== filters.readingState) continue;
    if (filters.date && s.publicationDate !== filters.date && !(s.retrievedAt || "").startsWith(filters.date)) continue;

    const topicNames = (s.topicIds || []).map((id) => topicMap.get(id)?.name || "").join(" ");
    const locatorText = (s.locators || []).map((l) => l.value + " " + (l.label || "")).join(" ");
    const bookText = s.book ? [s.book.author, s.book.edition, s.book.chapter, s.book.page].join(" ") : "";
    const tagText = (s.tags || []).join(" ");
    const srcNotes = (notesBySource.get(s.id) || []).map((n) => n.text).join(" ");
    const combined = [s.title, s.url, s.publisher, s.authors, topicNames, locatorText, bookText, tagText, srcNotes, s.image?.description || ""].join(" ");

    if (!matchesQuery(combined, s.topicIds || [])) continue;

    let score = 1;
    const titleLower = (s.title || "").toLowerCase();
    if (hasQuery && baseTokens.every((t) => titleLower.includes(t))) score += 10;
    if (s.jurisdiction === "AU") score += 2;
    if (s.staleState && s.staleState !== "none") score -= 1;
    matchedSources.push({ item: s, score });
  }
  matchedSources.sort((a, b) => b.score - a.score);

  const matchedTopics = [];
  if (hasQuery && statusFilter !== "trashed") {
    for (const t of activeTopics) {
      const combined = t.name + " " + (t.description || "");
      if (matchesQuery(combined, [t.id])) {
        matchedTopics.push({ item: t, score: t.name.toLowerCase().includes(baseTokens[0]) ? 10 : 3 });
      }
    }
    matchedTopics.sort((a, b) => b.score - a.score);
  }

  const matchedNotes = [];
  if (hasQuery && statusFilter !== "trashed") {
    for (const n of activeNotes) {
      if (filters.topicId && n.topicId !== filters.topicId) continue;
      if (matchesQuery(n.text, n.topicId ? [n.topicId] : [])) {
        matchedNotes.push({ item: n, score: 5 });
      }
    }
  }

  // Direct glossary search (FR-16, Stage 1 condition 6)
  const matchedGlossary = [];
  if (hasQuery && statusFilter !== "trashed") {
    for (const g of glossary) {
      const combined = [g.term, g.abbreviation, ...(g.synonyms || []), g.definition].join(" ");
      if (matchesQuery(combined, g.topicIds || [])) {
        matchedGlossary.push({ item: g, score: 6 });
      }
    }
  }

  return {
    query,
    expandedTerms,
    topics: matchedTopics.map((x) => x.item),
    sources: matchedSources.map((x) => x.item),
    notes: matchedNotes.map((x) => x.item),
    glossary: matchedGlossary.map((x) => x.item),
    total: matchedTopics.length + matchedSources.length + matchedNotes.length + matchedGlossary.length
  };
}
