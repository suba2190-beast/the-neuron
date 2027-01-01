// Paid/restricted source enforcement, URL/timestamp helpers, and gentle patient-data guard.
// Zero external network calls. No personal names.

export const RESTRICTED_DOMAINS = [
  "tg.org.au",
  "tgldcdp.tg.org.au",
  "amhonline.amh.net.au",
  "amh.net.au",
  "gplearning.racgp.org.au"
];

export const RESTRICTED_PUBLISHER_PATTERNS = [
  /\btherapeutic guidelines\b/i,
  /\betg\b/i,
  /\baustralian medicines handbook\b/i,
  /\bamh\b/i,
  /\bracgp gp learning\b/i
];

export function isRestrictedUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^www\./, "");
    return RESTRICTED_DOMAINS.some((d) => host === d || host.endsWith("." + d));
  } catch {
    return false;
  }
}

export function isRestrictedPublisher(publisher) {
  if (!publisher || typeof publisher !== "string") return false;
  return RESTRICTED_PUBLISHER_PATTERNS.some((re) => re.test(publisher));
}

export function isRestrictedSource(source) {
  if (!source || typeof source !== "object") return false;
  if (source.accessStatus === "login_required" || source.accessStatus === "subscription") return true;
  if (isRestrictedUrl(source.url)) return true;
  if (isRestrictedPublisher(source.publisher) || isRestrictedPublisher(source.title) || isRestrictedPublisher(source.fileName)) return true;
  return false;
}

export function defaultAccessStatusForUrl(rawUrl, publisher = "") {
  if (isRestrictedUrl(rawUrl) || isRestrictedPublisher(publisher)) return "login_required";
  return "public";
}

// Parse video start/end timestamps like "2:20", "01:02:20", or "140" into seconds (or null)
export function parseTimestampToSeconds(input) {
  if (input === null || input === undefined) return null;
  const s = String(input).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const parts = s.split(":").map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const nums = parts.map(Number);
  if (nums.length === 2) {
    if (nums[1] >= 60) return null;
    return nums[0] * 60 + nums[1];
  }
  if (nums[1] >= 60 || nums[2] >= 60) return null;
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

export function formatSecondsToTimestamp(sec) {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? h + ":" + pad(m) + ":" + pad(s) : pad(m) + ":" + pad(s);
}

// Build a deep link for YouTube or Vimeo; return null for other hosts (FR-19: no false promise)
export function buildVideoTimestampUrl(rawUrl, startSec) {
  if (!rawUrl || typeof startSec !== "number" || !Number.isFinite(startSec) || startSec < 0) return null;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const sec = Math.floor(startSec);
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
      u.searchParams.set("t", String(sec));
      return u.toString();
    }
    if (host === "vimeo.com" || host.endsWith(".vimeo.com")) {
      u.hash = "t=" + sec + "s";
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

// Normalize video URL ignoring timestamp parameters for duplicate detection
export function normalizeVideoBaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    u.hostname = u.hostname.toLowerCase();
    u.searchParams.delete("t");
    u.searchParams.delete("start");
    u.searchParams.delete("end");
    if (/^#t=\d+s?$/i.test(u.hash)) u.hash = "";
    let out = u.toString();
    if (out.endsWith("/") && u.pathname === "/" && !u.search && !u.hash) out = out.slice(0, -1);
    return out;
  } catch {
    return "";
  }
}

// Build desktop bookmarklet href.
// Enforces Condition 8: NEVER carries window.getSelection() from restricted paid domains.
export function buildBookmarkletHref(appBaseUrl) {
  const base = appBaseUrl.replace(/#.*$/, "").replace(/\?.*$/, "");
  const restrictedList = JSON.stringify(RESTRICTED_DOMAINS);
  const code = "(function(){var d=" + restrictedList + ";var h=location.hostname.toLowerCase().replace(/^www\\./,'');var r=d.some(function(x){return h===x||h.slice(-(x.length+1))==='.'+x;});var sel='';if(!r&&window.getSelection){try{sel=String(window.getSelection()).trim().slice(0,400);}catch(e){}}var q='?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title);if(sel){q+='&text='+encodeURIComponent(sel);}window.open(" + JSON.stringify(base) + "+q,'_blank','noopener');})();";
  return "javascript:" + code;
}

// Gentle, non-blocking patient-data warning (NFR-02). Never sends anything anywhere.
const PATIENT_PATTERNS = [
  { label: "a Medicare-like number", re: /\b\d{4}[\s-]?\d{5}[\s-]?\d{1}\b/ },
  { label: "a date of birth label", re: /\b(dob|d\.o\.b\.|date of birth)\s*[:=-]?\s*\d/i },
  { label: "an Australian phone number", re: /\b(04\d{2}[\s-]?\d{3}[\s-]?\d{3}|\+61\s?4\d{2}[\s-]?\d{3}[\s-]?\d{3})\b/ },
  { label: "a patient name or MRN label", re: /\b(patient name|mrn|urn)\s*[:=-]\s*\S+/i }
];

export function detectPatientDataWarning(text) {
  if (!text || typeof text !== "string") return null;
  const matches = [];
  for (const p of PATIENT_PATTERNS) {
    if (p.re.test(text)) matches.push(p.label);
  }
  if (matches.length === 0) return null;
  return "Check before saving: this looks like it may contain " + matches.join(", ") + ". Never enter patient details in The Neuron.";
}
