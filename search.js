// Local-only fast keyword search across topics, sources, URLs, and notes.
// Zero network calls, zero AI. Safe HTML escaping before highlight marks.

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

export function tokenize(query) {
  return String(query || "")
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

function scoreText(haystack, tokens, weight = 1) {
  const lower = String(haystack || "").toLowerCase();
  let score = 0;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok);
    if (idx === -1) return 0; // require all tokens to match across the combined item
    score += (idx === 0 ? 3 : 1) * weight;
  }
  return score;
}

export function runSearch(query, { topics, sources, notes }) {
  const tokens = tokenize(query);
  if (tokens.length === 0) {
    return { query: "", topics: [], sources: [], notes: [], total: 0 };
  }

  const topicMap = new Map(topics.map((t) => [t.id, t]));
  const notesBySource = new Map();
  for (const n of notes) {
    if (n.sourceId) {
      if (!notesBySource.has(n.sourceId)) notesBySource.set(n.sourceId, []);
      notesBySource.get(n.sourceId).push(n);
    }
  }

  const matchedTopics = [];
  for (const t of topics) {
    const combined = (t.name + " " + (t.description || "")).toLowerCase();
    if (tokens.every((tok) => combined.includes(tok))) {
      const score = scoreText(t.name, tokens, 4) + (combined.includes(tokens.join(" ")) ? 5 : 1);
      matchedTopics.push({ item: t, score });
    }
  }
  matchedTopics.sort((a, b) => b.score - a.score);

  const matchedSources = [];
  for (const s of sources) {
    const topicNames = (s.topicIds || [])
      .map((id) => topicMap.get(id)?.name || "")
      .join(" ");
    const sourceNotesText = (notesBySource.get(s.id) || [])
      .map((n) => n.text)
      .join(" ");
    const combined = [s.title, s.url, s.publisher, topicNames, sourceNotesText].join(" ").toLowerCase();
    if (tokens.every((tok) => combined.includes(tok))) {
      let score = 1;
      const titleLower = s.title.toLowerCase();
      const urlLower = s.url.toLowerCase();
      for (const tok of tokens) {
        if (titleLower.includes(tok)) score += 6;
        if (topicNames.toLowerCase().includes(tok)) score += 4;
        if (urlLower.includes(tok)) score += 3;
        if (sourceNotesText.toLowerCase().includes(tok)) score += 2;
      }
      matchedSources.push({
        item: s,
        score,
        matchedInNotes: tokens.some((tok) => sourceNotesText.toLowerCase().includes(tok))
      });
    }
  }
  matchedSources.sort((a, b) => b.score - a.score);

  const matchedNotes = [];
  for (const n of notes) {
    const combined = n.text.toLowerCase();
    if (tokens.every((tok) => combined.includes(tok))) {
      matchedNotes.push({ item: n, score: combined.includes(tokens.join(" ")) ? 5 : 2 });
    }
  }
  matchedNotes.sort((a, b) => b.score - a.score);

  return {
    query: query.trim(),
    topics: matchedTopics.map((x) => x.item),
    sources: matchedSources,
    notes: matchedNotes.map((x) => x.item),
    total: matchedTopics.length + matchedSources.length + matchedNotes.length
  };
}

// Parse Android share_target GET params (?title=...&text=...&url=...)
// Android apps frequently put the URL inside "text" instead of "url".
export function parseShareTargetParams(searchString) {
  const params = new URLSearchParams(searchString || "");
  const rawUrl = (params.get("url") || "").trim();
  const rawTitle = (params.get("title") || "").trim();
  const rawText = (params.get("text") || "").trim();

  if (!rawUrl && !rawTitle && !rawText) return null;

  let extractedUrl = "";
  let remainingText = rawText;

  const urlRegex = /https?:\/\/[^\s<>"'\)\]]+/i;
  if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
    extractedUrl = rawUrl;
  } else if (rawText) {
    const match = rawText.match(urlRegex);
    if (match) {
      extractedUrl = match[0].replace(/[.,;!?]+$/, "");
      remainingText = rawText.replace(match[0], "").trim();
    }
  }

  let title = rawTitle;
  let note = "";
  if (!title && remainingText && remainingText.length <= 120) {
    title = remainingText;
  } else if (remainingText && remainingText !== title) {
    note = remainingText;
  }

  return {
    url: extractedUrl,
    title,
    note,
    raw: { url: rawUrl, title: rawTitle, text: rawText }
  };
}
