const DATA_URL = "./verbs.json";
const KNOWN_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];

let verbs = [];
let activeDeck = [];
let currentIndex = 0;

const cardEl = document.getElementById("cardEl");
const counterEl = document.getElementById("counter");
const searchForm = document.getElementById("searchForm");
const searchInput = document.getElementById("searchInput");
const searchStatus = document.getElementById("searchStatus");
const sortOrderEl = document.getElementById("sortOrder");
const levelFilterEl = document.getElementById("levelFilter");
const progressFillEl = document.getElementById("progressFill");
const numberBadgeEl = document.getElementById("numberBadge");
const cefrBadgeEl = document.getElementById("cefrBadge");
const domainBadgeEl = document.getElementById("domainBadge");
const arabicWordEl = document.getElementById("arabicWord");
const englishWordEl = document.getElementById("englishWord");
const ttsBtn = document.getElementById("ttsBtn");
const ttsNoteEl = document.getElementById("ttsNote");
const levelNoteEl = document.getElementById("levelNote");
const answerDetailsEl = document.getElementById("answerDetails");
const summaryLabelEl = document.getElementById("summaryLabel");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");

const speechSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
if (!speechSupported) {
  ttsBtn.hidden = true;
  ttsNoteEl.hidden = false;
}

function clearSearchStatus() {
  searchStatus.textContent = "";
}

function stopSpeech() {
  if (speechSupported) {
    window.speechSynthesis.cancel();
    ttsBtn.classList.remove("speaking");
    ttsBtn.textContent = "🔊 Listen";
  }
}

function speakCurrentVerb() {
  if (!speechSupported || !activeDeck[currentIndex]) return;
  const word = activeDeck[currentIndex].verb;
  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(word);
  utterance.lang = "en-US";
  utterance.rate = 0.9;
  utterance.onstart = () => {
    ttsBtn.classList.add("speaking");
    ttsBtn.textContent = "🔊 Speaking...";
  };
  utterance.onend = utterance.onerror = () => {
    ttsBtn.classList.remove("speaking");
    ttsBtn.textContent = "🔊 Listen";
  };
  window.speechSynthesis.speak(utterance);
}

// --- Different search architecture: precomputed search record per entry ---

const STOP_TOKENS = new Set(["to", "a", "an", "the", "sb", "sth", "someone", "something", "somebody", "oneself"]);

function foldText(input) {
  return String(input || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip combining marks / Arabic tashkeel if any
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[^a-z0-9\u0600-\u06ff\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractEnglishSource(entry) {
  const candidates = [
    entry.verb,
    entry.phrase,
    entry.term,
    entry.expression,
    entry.lemma,
    entry.word,
    entry.english
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function extractArabicSource(entry) {
  const candidates = [entry.translation, entry.arabic, entry.meaning, entry.ar];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function buildSearchRecord(verb, translation) {
  const foldedEn = foldText(verb);
  const foldedAr = foldText(translation);
  const rawTokens = foldedEn ? foldedEn.split(" ") : [];
  const coreTokens = rawTokens.filter((t) => !STOP_TOKENS.has(t));

  return {
    foldedEn,
    foldedAr,
    rawTokens,
    coreTokens: coreTokens.length ? coreTokens : rawTokens
  };
}

function normalizeVerb(entry, fallbackRank) {
  if (!entry || typeof entry !== "object") return null;
  const verb = extractEnglishSource(entry);
  const translation = extractArabicSource(entry);
  if (!verb && !translation) return null;

  const rawLevel = String(entry.level || entry.cefr || "A1").trim().toUpperCase();
  const level = KNOWN_LEVELS.includes(rawLevel) ? rawLevel : (rawLevel || "OTHER");
  const domain = String(entry.domain || "everyday").trim().toLowerCase() === "academic"
    ? "academic"
    : "everyday";
  const rank = Number.isFinite(Number(entry.rank)) ? Number(entry.rank) : fallbackRank;

  const safeVerb = verb || "(missing)";
  const safeTranslation = translation || "(missing)";

  return {
    verb: safeVerb,
    translation: safeTranslation,
    level,
    domain,
    rank,
    _search: buildSearchRecord(safeVerb, safeTranslation)
  };
}

function isSubsequence(needleTokens, haystackTokens) {
  if (!needleTokens.length) return false;
  let i = 0;
  for (const tok of haystackTokens) {
    if (tok === needleTokens[i]) {
      i++;
      if (i === needleTokens.length) return true;
    }
  }
  return false;
}

function scoreEntry(item, queryFolded, queryRawTokens, queryCoreTokens) {
  const rec = item._search;
  if (!rec) return -1;

  // Exact match
  if (rec.foldedEn === queryFolded) return 10000;

  // Exact core phrase match (e.g., "get together with" vs "to get together with someone")
  const recCorePhrase = rec.coreTokens.join(" ");
  const queryCorePhrase = queryCoreTokens.join(" ");
  if (queryCorePhrase && recCorePhrase === queryCorePhrase) return 9000;

  // Contiguous phrase inside English entry
  if (queryFolded.includes(" ") && rec.foldedEn.includes(queryFolded)) return 8000;
  if (queryCorePhrase.includes(" ") && recCorePhrase.includes(queryCorePhrase)) return 7500;

  // Ordered phrasal-verb subsequence (handles "use up" -> "use something up")
  if (queryCoreTokens.length >= 2 && isSubsequence(queryCoreTokens, rec.coreTokens)) {
    return 7000;
  }

  // Starts with query at token boundary
  if (rec.foldedEn.startsWith(queryFolded + " ") || rec.foldedEn.startsWith(queryFolded)) {
    return 6000;
  }

  // All query core tokens present in any order
  if (queryCoreTokens.length && queryCoreTokens.every((t) => rec.coreTokens.includes(t))) {
    return 5000 - Math.abs(rec.coreTokens.length - queryCoreTokens.length) * 50;
  }

  // Single-word substring fallback
  if (queryRawTokens.length === 1 && rec.foldedEn.includes(queryFolded)) {
    return 4000;
  }

  // Arabic translation match
  if (rec.foldedAr && rec.foldedAr.includes(queryFolded)) {
    return 2000;
  }

  return -1;
}

function findVerbIndex(deck, rawQuery) {
  const queryFolded = foldText(rawQuery);
  if (!queryFolded) return -1;
  const queryRawTokens = queryFolded.split(" ");
  const queryCoreTokens = queryRawTokens.filter((t) => !STOP_TOKENS.has(t));
  const effectiveCore = queryCoreTokens.length ? queryCoreTokens : queryRawTokens;

  let bestIdx = -1;
  let bestScore = -1;

  for (let i = 0; i < deck.length; i++) {
    const score = scoreEntry(deck[i], queryFolded, queryRawTokens, effectiveCore);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function populateLevelFilter(items) {
  const previous = levelFilterEl.value || "ALL";
  const presentLevels = [...new Set(items.map((v) => v.level))];
  const orderedLevels = [
    ...KNOWN_LEVELS.filter((lvl) => presentLevels.includes(lvl)),
    ...presentLevels.filter((lvl) => !KNOWN_LEVELS.includes(lvl))
  ];

  levelFilterEl.innerHTML = `<option value="ALL">All Levels</option>`;
  for (const lvl of orderedLevels) {
    const opt = document.createElement("option");
    opt.value = lvl;
    opt.textContent = lvl;
    levelFilterEl.appendChild(opt);
  }

  levelFilterEl.value = orderedLevels.includes(previous) ? previous : "ALL";
}

function buildDeck(keepIndex = false) {
  const selectedLevel = levelFilterEl.value;
  const sortMode = sortOrderEl.value;

  let filtered = selectedLevel === "ALL"
    ? [...verbs]
    : verbs.filter((v) => v.level === selectedLevel);

  if (sortMode === "everyday-first") {
    filtered.sort((a, b) => (a.domain !== b.domain ? (a.domain === "everyday" ? -1 : 1) : a.rank - b.rank));
  } else if (sortMode === "academic-first") {
    filtered.sort((a, b) => (a.domain !== b.domain ? (a.domain === "academic" ? -1 : 1) : a.rank - b.rank));
  } else {
    filtered.sort((a, b) => a.rank - b.rank);
  }

  activeDeck = filtered;
  if (!keepIndex) {
    currentIndex = 0;
    renderVerb(false);
  }
}

function renderVerb(revealAnswer = false) {
  stopSpeech();
  cardEl.classList.remove("error");

  if (!activeDeck.length) {
    counterEl.textContent = "0 verbs";
    arabicWordEl.textContent = "لا توجد أفعال";
    englishWordEl.textContent = "No verbs match this filter";
    prevBtn.disabled = true;
    nextBtn.disabled = true;
    ttsBtn.disabled = true;
    progressFillEl.style.width = "0%";
    return;
  }

  ttsBtn.disabled = false;

  const item = activeDeck[currentIndex];
  const total = activeDeck.length;
  const domainLabel = item.domain === "academic" ? "Academic" : "Everyday";
  const badgeClass = KNOWN_LEVELS.includes(item.level) ? `cefr-${item.level}` : "cefr-OTHER";

  counterEl.textContent = `Verb ${currentIndex + 1} of ${total}`;
  numberBadgeEl.textContent = `#${currentIndex + 1}`;
  cefrBadgeEl.textContent = `CEFR ${item.level}`;
  cefrBadgeEl.className = `cefr-badge ${badgeClass}`;
  domainBadgeEl.textContent = domainLabel;
  domainBadgeEl.className = `domain-badge domain-${item.domain}`;
  arabicWordEl.textContent = item.translation;
  englishWordEl.textContent = item.verb;
  levelNoteEl.textContent = `CEFR ${item.level} • ${domainLabel} Use`;

  answerDetailsEl.open = revealAnswer;
  summaryLabelEl.textContent = revealAnswer ? "Hide English Verb" : "Show English Verb";
  progressFillEl.style.width = `${((currentIndex + 1) / total) * 100}%`;
  prevBtn.disabled = currentIndex === 0;
  nextBtn.disabled = currentIndex === total - 1;
}

function handleSearch(event) {
  event.preventDefault();
  const query = searchInput.value.trim();
  clearSearchStatus();

  if (!query) {
    searchStatus.textContent = "Please type an English verb or phrase to search.";
    return;
  }

  let matchIdx = findVerbIndex(activeDeck, query);

  if (matchIdx === -1 && levelFilterEl.value !== "ALL") {
    levelFilterEl.value = "ALL";
    buildDeck(true);
    matchIdx = findVerbIndex(activeDeck, query);
  }

  if (matchIdx === -1) {
    const samplePhrases = verbs
      .map((v) => v.verb)
      .filter((v) => v.includes(" "))
      .slice(0, 3);
    const hint = samplePhrases.length ? ` Loaded phrases include: ${samplePhrases.join(", ")}.` : " No multi-word phrases were found in verbs.json.";
    searchStatus.textContent = `No verb found matching "${query}".${hint}`;
    return;
  }

  currentIndex = matchIdx;
  renderVerb(true);
  searchInput.blur();
}

function showLoadError(message) {
  cardEl.classList.add("error");
  counterEl.textContent = "Data load error";
  arabicWordEl.textContent = "تعذّر تحميل الملف";
  englishWordEl.textContent = message;
  prevBtn.disabled = true;
  nextBtn.disabled = true;
  ttsBtn.disabled = true;
}

async function init() {
  try {
    const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : raw?.verbs;
    if (!Array.isArray(list)) throw new Error("JSON must be an array of verbs");

    verbs = list
      .map((entry, idx) => normalizeVerb(entry, idx + 1))
      .filter(Boolean);

    if (!verbs.length) throw new Error("No valid verb entries found");

    // Expose a quick read-only helper for DevTools inspection if needed
    window.__flashcardsDebug = {
      count: verbs.length,
      sample: verbs.slice(0, 5).map((v) => v.verb),
      phrases: verbs.filter((v) => v.verb.includes(" ")).map((v) => v.verb)
    };

    populateLevelFilter(verbs);
    buildDeck();
  } catch (err) {
    showLoadError(`Could not load verbs.json (${err.message})`);
  }
}

searchForm.addEventListener("submit", handleSearch);
searchInput.addEventListener("input", clearSearchStatus);
ttsBtn.addEventListener("click", speakCurrentVerb);
sortOrderEl.addEventListener("change", () => {
  clearSearchStatus();
  buildDeck(false);
});
levelFilterEl.addEventListener("change", () => {
  clearSearchStatus();
  buildDeck(false);
});

answerDetailsEl.addEventListener("toggle", () => {
  summaryLabelEl.textContent = answerDetailsEl.open ? "Hide English Verb" : "Show English Verb";
  if (!answerDetailsEl.open) stopSpeech();
});

prevBtn.addEventListener("click", () => {
  if (currentIndex > 0) {
    currentIndex--;
    renderVerb(false);
  }
});

nextBtn.addEventListener("click", () => {
  if (currentIndex < activeDeck.length - 1) {
    currentIndex++;
    renderVerb(false);
  }
});

document.addEventListener("keydown", (event) => {
  if (document.activeElement === searchInput) return;
  if (event.key === "ArrowLeft" && currentIndex > 0) {
    currentIndex--;
    renderVerb(false);
  } else if (event.key === "ArrowRight" && currentIndex < activeDeck.length - 1) {
    currentIndex++;
    renderVerb(false);
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopSpeech();
});

init();
