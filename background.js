/* ترانه‌یاب — TaraneYab
 * background.js: کش LRU، صف نرخ درخواست، ساخت پرامپت، و ارتباط با
 * پرووایدرهای OpenAI-سازگار (Groq / OpenRouter / Cerebras / ...).
 * منطق ترجمه فقط اینجاست؛ content script فقط DOM را هوک می‌کند.
 */
"use strict";

const api = (typeof browser !== "undefined") ? browser : chrome;

/* ---------------- پیش‌فرض‌ها ---------------- */

const DEFAULTS = {
  enabled: true,
  provider: "groq",        // groq | openrouter | cerebras | together | gemini | deepseek | mistral | custom
  apiKey: "",
  model: "",               // خالی = اولین مدل پیشنهادی همان پرووایدر
  baseUrl: "",             // فقط برای custom
  targetLang: "fa",        // زبان مقصد ترجمه
  style: "poetic",         // poetic | balanced | literal
  cacheEnabled: true,
  cacheMax: 400,           // حداکثر تعداد آهنگ‌های کش‌شده
  minIntervalMs: 600,      // فاصلهٔ حداقلی بین درخواست‌ها (تنظیم داخلی)
  backoffMs: 1200,         // مکث اولیهٔ تلاش مجدد (تنظیم داخلی)
  retryAfterCapMs: 5000,   // سقف انتظار برای header «Retry-After» (تنظیم داخلی)
  fetchTimeoutMs: 15000,   // سقف هر تلاش fetch
  deadlineMs: 60000        // حداکثر زمان کل ترجمهٔ یک آهنگ
};

const PROVIDERS = {
  groq: {
    label: "Groq — سریع، پلن رایگان",
    base: "https://api.groq.com/openai/v1",
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b", "llama-3.3-70b-versatile", "llama-3.1-8b-instant"]
  },
  openrouter: {
    label: "OpenRouter — مدل‌های پسوند :free",
    base: "https://openrouter.ai/api/v1",
    models: ["deepseek/deepseek-chat-v3.1:free", "meta-llama/llama-3.3-70b-instruct:free", "qwen/qwen3-235b-a22b:free", "mistralai/mistral-small-3.2-24b-instruct:free", "google/gemini-2.0-flash-exp:free", "moonshotai/kimi-k2:free"]
  },
  cerebras: {
    label: "Cerebras — فوق‌سریع، سهمیهٔ رایگان روزانه",
    base: "https://api.cerebras.ai/v1",
    models: ["llama-3.3-70b", "qwen-3-32b", "gpt-oss-120b", "llama3.1-8b"]
  },
  together: {
    label: "Together AI",
    base: "https://api.together.xyz/v1",
    models: ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "Qwen/Qwen2.5-72B-Instruct-Turbo", "deepseek-ai/DeepSeek-V3"]
  },
  gemini: {
    label: "Google Gemini — کلید رایگان AI Studio",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.5-flash-lite"]
  },
  deepseek: {
    label: "DeepSeek",
    base: "https://api.deepseek.com/v1",
    models: ["deepseek-chat"]
  },
  mistral: {
    label: "Mistral",
    base: "https://api.mistral.ai/v1",
    models: ["mistral-small-latest", "mistral-large-latest"]
  },
  custom: {
    label: "سرور OpenAI-سازگار سفارشی (مثل llama-server لوکال)",
    base: "",
    models: []
  }
};

const LANG_NAMES = {
  fa: "Persian (Farsi)", en: "English", ar: "Arabic", tr: "Turkish", fr: "French",
  de: "German", es: "Spanish", it: "Italian", pt: "Portuguese", ru: "Russian",
  ja: "Japanese", ko: "Korean", zh: "Chinese (Mandarin)", hi: "Hindi", ur: "Urdu",
  ku: "Kurdish (Sorani)"
};

const STYLE_RULES = {
  poetic: "Prioritize a natural, lyrical, poetic rendering that sings well in the target language. Beauty and emotional force over strict literalism — but never sacrifice the meaning.",
  balanced: "Balance fidelity and fluency: stay close to the original meaning while keeping the translation natural and readable.",
  literal: "Translate as literally as the target grammar allows, so a language learner can map words back to the original. Keep it grammatical but stay closest to the source wording."
};

const ERR_FA = {
  "no-key": "کلید API تنظیم نشده — از تنظیمات افزونه واردش کن",
  "http-401": "کلید API نامعتبر یا منقضی است",
  "http-403": "دسترسی به این مدل با این کلید مجاز نیست",
  "http-404": "شناسهٔ مدل پیدا نشد — از دکمهٔ «بارگیری مدل‌ها» مدل درست را انتخاب کن",
  "http-429": "محدودیت نرخ یا سهمیهٔ روزانه — کمی صبر کن یا مدل سبک‌تری انتخاب کن",
  "http-402": "اعتبار این پرووایدر کافی نیست",
  "timeout": "پاسخ مدل بیش از حد طول کشید — مدل سبک‌تری امتحان کن",
  "network": "اتصال به سرور پرووایدر برقرار نشد — اینترنت یا فیلتر/تحریم را چک کن (با VPN معمولاً حل می‌شود)",
  "canceled": "ترجمهٔ این آهنگ لغو شد (آهنگ عوض شد)",
  "baseUrl-missing": "آدرس سرور سفارشی خالی است",
  "bad-response": "پاسخ مدل نامعتبر بود — مدل دیگری امتحان کن"
};

function faError(e) {
  const m = String((e && e.message) || e);
  /* خطاهای شبکهٔ fetch به‌صورت TypeError/NetworkError خام می‌رسند؛ باید
   * فارسیِ قابل فهم شوند وگرنه کاربر فقط «در حال ترجمه…» می‌بیند */
  if (/networkerror|failed to fetch|fetch failed|load failed|net::|connection|econnrefused|enotfound|etimedout/i.test(m)) {
    return ERR_FA["network"];
  }
  const key = m.split(":")[0];
  if (ERR_FA[key]) {
    const rest = m.slice(key.length + 1, 90);
    return ERR_FA[key] + (rest ? " (" + rest + ")" : "");
  }
  return m;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sleepAbortable(ms, signal) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(new Error("canceled"));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(t);
      reject(new Error("canceled"));
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/* ---------------- storage ( سازگار با Firefox و Chrome ) ---------------- */

function storageGet(keys) {
  return new Promise((resolve) => {
    try {
      const r = api.storage.local.get(keys, resolve);
      if (r && typeof r.then === "function") r.then(resolve);
    } catch (e) { resolve({}); }
  });
}
function storageSet(obj) {
  return new Promise((resolve) => {
    try {
      const r = api.storage.local.set(obj, resolve);
      if (r && typeof r.then === "function") r.then(resolve);
    } catch (e) { resolve(); }
  });
}
function storageRemove(keys) {
  return new Promise((resolve) => {
    try {
      const r = api.storage.local.remove(keys, resolve);
      if (r && typeof r.then === "function") r.then(resolve);
    } catch (e) { resolve(); }
  });
}

async function getSettings() {
  const got = await storageGet("settings");
  return Object.assign({}, DEFAULTS, (got && got.settings) || {});
}

async function saveSettings(patch) {
  const cur = await getSettings();
  const next = Object.assign({}, cur, patch || {});
  await storageSet({ settings: next });
  return next;
}

/* ---------------- کش LRU ---------------- */

const CACHE_KEY = "faCacheV1";

function hashStr(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}

function songKey(song) {
  const base = song.trackId
    ? "id:" + song.trackId
    : "t:" + (song.title || "") + "|" + (song.artist || "");
  return base + ":" + (song.lyricsHash || hashStr((song.title || "") + (song.artist || "")));
}

/* همهٔ عملیات کش از طریق یک زنجیرهٔ سریال اجرا می‌شود تا دو await
 * هم‌زمان روی storage.local نتیجه را خراب نکنند. */
let cacheMutex = Promise.resolve();
function withCache(fn) {
  cacheMutex = cacheMutex.then(fn, fn);
  return cacheMutex;
}

async function cacheGet(key, settings) {
  if (!settings.cacheEnabled) return null;
  return withCache(async () => {
    const g = await storageGet(CACHE_KEY);
    const all = (g && g[CACHE_KEY]) || {};
    const hit = all[key];
    if (!hit) return null;
    hit.t = Date.now(); // لمس برای LRU
    storageSet({ [CACHE_KEY]: all }); // async عمدی
    return hit.lines;
  });
}

async function cacheSet(key, lines, settings) {
  if (!settings.cacheEnabled) return;
  return withCache(async () => {
    const g = await storageGet(CACHE_KEY);
    const all = (g && g[CACHE_KEY]) || {};
    all[key] = { t: Date.now(), lines };
    const keys = Object.keys(all);
    if (keys.length > settings.cacheMax) {
      keys
        .sort((a, b) => all[a].t - all[b].t)
        .slice(0, keys.length - settings.cacheMax)
        .forEach((k) => delete all[k]);
    }
    await storageSet({ [CACHE_KEY]: all });
  });
}

async function cacheStats() {
  const g = await storageGet(CACHE_KEY);
  const all = (g && g[CACHE_KEY]) || {};
  const count = Object.keys(all).length;
  const songs = Object.keys(all).filter((k) => k.startsWith("id:")).length;
  return { count, songs };
}

/* ---------------- ساخت پرامپت ---------------- */

function buildMessages(song, lines, settings, opts) {
  const o = opts || {};
  const lang = LANG_NAMES[settings.targetLang] || "Persian (Farsi)";
  const styleRule = STYLE_RULES[settings.style] || STYLE_RULES.poetic;
  const n = lines.length;
  const numbered = lines.map((l, i) => (i + 1) + ". " + l).join("\n");

  const system =
    "You are an expert literary translator who specializes in song lyrics. You translate lyrics into " + lang + " with full poetic fidelity.\n" +
    "Rules:\n" +
    "- Detect the source language automatically; it may be any language.\n" +
    "- Preserve tone, register, metaphor, imagery, wordplay and emotional intensity. " + styleRule + "\n" +
    "- Never add explanations, notes, brackets, romanization or the original text.\n" +
    "- Transliterate proper nouns (names, places, brands) into the " + lang + " script using customary transliteration.\n" +
    "- Keep repetitions, hooks and interjections as repetitions.\n" +
    "- Instrumental markers, pure punctuation or empty lines must be copied unchanged.\n" +
    "- Never merge, split, reorder, add or drop lines.";

  const user =
    'Translate the following ' + n + ' lines of the song "' + (song.title || "Unknown") + '" by "' + (song.artist || "Unknown") + '" (part ' + (song.part || "1/1") + ') into ' + lang + '.\n' +
    'Return ONLY a JSON object exactly like {"lines":["...","..."]} containing exactly ' + n + ' strings in the same order, with no markdown fences and no extra text.\n\n' +
    numbered +
    (o.reminder ? "\n\nIMPORTANT: " + o.reminder : "");

  return [
    { role: "system", content: system },
    { role: "user", content: user }
  ];
}

/* ---------------- تجزیهٔ پاسخ مدل ---------------- */

function parseTranslation(raw, expected) {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, reason: "empty" };
  let txt = raw.trim();
  const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) txt = fence[1].trim();
  let obj = null;
  const s = txt.indexOf("{");
  const e = txt.lastIndexOf("}");
  if (s !== -1 && e > s) {
    try { obj = JSON.parse(txt.slice(s, e + 1)); } catch (err) { obj = null; }
  }
  if (!obj) {
    const a = txt.indexOf("[");
    const b = txt.lastIndexOf("]");
    if (a !== -1 && b > a) {
      try { obj = { lines: JSON.parse(txt.slice(a, b + 1)) }; } catch (err) { obj = null; }
    }
  }
  let lines = null;
  if (obj) {
    if (Array.isArray(obj)) lines = obj;
    else if (Array.isArray(obj.lines)) lines = obj.lines;
    else if (obj.translations && Array.isArray(obj.translations)) lines = obj.translations;
  }
  if (!lines) return { ok: false, reason: "no-json" };
  lines = lines.map((x) => (typeof x === "string" ? x : x == null ? "" : String(x)));
  if (lines.length !== expected) return { ok: false, reason: "count:" + lines.length, lines };
  return { ok: true, lines };
}

/* ---------------- فراخوانی پرووایدر ---------------- */

function extractContent(data) {
  const ch = data && data.choices && data.choices[0];
  if (!ch) return "";
  const msg = ch.message;
  let c = msg ? msg.content : undefined;
  if (c === undefined || c === null) c = ch.text;
  if (Array.isArray(c)) c = c.map((p) => (p && p.text) || "").join("");
  return typeof c === "string" ? c : "";
}

async function callProvider(settings, messages, opts) {
  const o = opts || {};
  const prov = PROVIDERS[settings.provider] || PROVIDERS.custom;
  const base = ((settings.provider === "custom" ? settings.baseUrl : prov.base) || "").replace(/\/+$/, "");
  if (!base) throw new Error("baseUrl-missing");
  if (!settings.apiKey) throw new Error("no-key");

  const url = base + "/chat/completions";
  const model = settings.model || prov.models[0];
  if (!model) throw new Error("http-404: مدل مشخص نشده");
  const body = {
    model,
    messages,
    temperature: 0.35,
    max_tokens: o.maxTokens || 3000
  };
  const headers = {
    "Content-Type": "application/json",
    "Authorization": "Bearer " + settings.apiKey
  };
  if (settings.provider === "openrouter") {
    headers["HTTP-Referer"] = "https://open.spotify.com";
    headers["X-Title"] = "TaraneYab";
  }

  const backoff = (typeof settings.backoffMs === "number" && settings.backoffMs >= 0) ? settings.backoffMs : 1200;
  const raCap = (typeof settings.retryAfterCapMs === "number" && settings.retryAfterCapMs > 0) ? settings.retryAfterCapMs : 5000;
  const fetchTimeout = (typeof settings.fetchTimeoutMs === "number" && settings.fetchTimeoutMs > 0) ? settings.fetchTimeoutMs : 15000;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (o.signal && o.signal.aborted) throw new Error("canceled");
    if (o.deadlineAt && Date.now() > o.deadlineAt) throw new Error("timeout: زمان کل ترجمه تمام شد");

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), fetchTimeout);
    const onExtAbort = () => ctl.abort();
    if (o.signal) o.signal.addEventListener("abort", onExtAbort);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctl.signal
      });
      if (res.ok) {
        const data = await res.json();
        const content = extractContent(data);
        if (!content) throw new Error("bad-response: پاسخ خالی");
        return { ok: true, content, model };
      }
      const errText = await res.text().catch(() => "");
      lastErr = new Error("http-" + res.status + (errText ? ": " + errText.slice(0, 240) : ""));
      if (attempt === 0 && (res.status === 429 || res.status >= 500)) {
        const ra = parseInt((res.headers && res.headers.get("retry-after")) || "", 10);
        let wait = ra > 0 ? ra * 1000 : backoff;
        wait = Math.min(wait, raCap);
        if (o.deadlineAt && Date.now() + wait >= o.deadlineAt) throw new Error("timeout: زمان کل ترجمه تمام شد");
        await sleepAbortable(wait, o.signal);
        continue;
      }
      throw lastErr;
    } catch (e) {
      if (e && e.name === "AbortError") {
        if (o.signal && o.signal.aborted) throw new Error("canceled");
        lastErr = new Error("timeout");
        if (attempt === 0) {
          await sleepAbortable(backoff, o.signal);
          continue;
        }
        throw lastErr;
      }
      if (e && /^http-/.test(String(e.message))) throw e;
      if (e && /^(canceled|timeout)/.test(String(e.message))) throw e;
      lastErr = e;
      if (attempt === 0) {
        await sleepAbortable(backoff, o.signal);
        continue;
      }
      throw lastErr;
    } finally {
      if (o.signal) o.signal.removeEventListener("abort", onExtAbort);
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error("bad-response");
}

/* ---------------- صف نرخ و درخواست‌های هم‌زمان ---------------- */

let rateChain = Promise.resolve();
let lastCallAt = 0;
function rateGate(minIntervalMs) {
  const gap = (typeof minIntervalMs === "number" && minIntervalMs >= 0) ? minIntervalMs : 900;
  rateChain = rateChain.then(async () => {
    const wait = Math.max(0, lastCallAt + gap - Date.now());
    if (wait) await sleep(wait);
    lastCallAt = Date.now();
  });
  return rateChain;
}

/* ---------------- ارکستراسیون ترجمهٔ یک آهنگ ---------------- */

const inflight = new Map(); // key -> { promise, ctl, song }

const CHUNK_SIZE = 40;

function songSig(song) {
  return (song.trackId || "") + "\u00a7" + (song.title || "") + "\u00a7" + (song.artist || "");
}

/* لغو درخواست‌های در جریانِ یک آهنگ (وقتی content script آهنگ را عوض می‌کند)
 * تا سهمیهٔ پرووایدر روی آهنگی که دیگر گوش نمی‌دهیم هدر نرود. */
function abortSong(song) {
  const sig = songSig(song);
  let n = 0;
  inflight.forEach((entry) => {
    if (songSig(entry.song) === sig) { entry.ctl.abort(); n++; }
  });
  return n;
}

async function translateTrack(song, lines) {
  const settings = await getSettings();
  const key = songKey(song) + ":" + settings.provider + ":" + (settings.model || (PROVIDERS[settings.provider] || PROVIDERS.custom).models[0]);
  const cached = await cacheGet(key, settings);
  if (cached) return { fromCache: true, lines: cached };
  const existing = inflight.get(key);
  if (existing) return existing.promise;

  const ctl = new AbortController();
  const deadlineMs = (typeof settings.deadlineMs === "number" && settings.deadlineMs > 0) ? settings.deadlineMs : 300000;
  const deadlineAt = Date.now() + deadlineMs;

  const p = (async () => {
    const parts = [];
    for (let i = 0; i < lines.length; i += CHUNK_SIZE) parts.push(lines.slice(i, i + CHUNK_SIZE));
    const out = [];
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      const partSong = Object.assign({}, song, { part: parts.length > 1 ? (pi + 1) + "/" + parts.length : "1/1" });
      let parsed = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (ctl.signal.aborted) throw new Error("canceled");
        if (Date.now() > deadlineAt) throw new Error("timeout: زمان کل ترجمه تمام شد");
        const reminder = attempt === 0 ? null :
          "Your previous reply was invalid (" + (lastErr && lastErr.reason ? lastErr.reason : "parse error") + "). " +
          "Now reply with a raw JSON object only: {\"lines\":[...]} containing exactly " + part.length + " strings, one per input line, same order. No fences, no commentary.";
        await rateGate(settings.minIntervalMs);
        const msgs = buildMessages(partSong, part, settings, { reminder });
        const r = await callProvider(settings, msgs, {
          maxTokens: Math.max(2500, part.length * 80),
          signal: ctl.signal,
          deadlineAt
        });
        parsed = parseTranslation(r.content, part.length);
        if (parsed.ok) break;
        lastErr = parsed;
      }
      if (!parsed || !parsed.ok) {
        throw new Error("bad-response (" + (parsed && parsed.reason ? parsed.reason : "unknown") + ")");
      }
      out.push.apply(out, parsed.lines);
    }
    await cacheSet(key, out, settings);
    return { fromCache: false, lines: out };
  })().finally(() => { inflight.delete(key); });

  inflight.set(key, { promise: p, ctl, song });
  return p;
}

function parseLrc(lrcText) {
  if (!lrcText) return null;
  const rawLines = lrcText.split("\n");
  const items = [];
  const lines = [];
  for (let raw of rawLines) {
    raw = raw.trim();
    if (!raw) continue;
    const m = raw.match(/^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/);
    if (m) {
      const time = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
      const text = m[3].trim();
      if (text) {
        items.push({ time, text });
        lines.push(text);
      }
    } else if (!raw.startsWith("[")) {
      items.push({ time: -1, text: raw });
      lines.push(raw);
    }
  }
  return { items, lines };
}

const lyricsMemCache = new Map();
const coverColorMemCache = new Map();

function normalizeMatch(s) {
  return (s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function pickBestLrclibMatch(list, title, artist) {
  if (!Array.isArray(list) || !list.length) return null;
  const nTitle = normalizeMatch(title);
  const nArtist = normalizeMatch(artist);
  let best = null;
  let bestScore = -1;
  for (const item of list) {
    if (!item || (!item.syncedLyrics && !item.plainLyrics)) continue;
    let score = item.syncedLyrics ? 10 : 2;
    const itTitle = normalizeMatch(item.trackName || item.name);
    const itArtist = normalizeMatch(item.artistName);
    if (nTitle && itTitle === nTitle) score += 8;
    else if (nTitle && itTitle.includes(nTitle)) score += 4;
    if (nArtist && (itArtist === nArtist || itArtist.includes(nArtist) || nArtist.includes(itArtist))) score += 8;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

async function fetchWithTimeout(url, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function cleanTrackTitle(t) {
  return (t || "")
    .replace(/\s*[\[(](?:feat\.?|ft\.?|with|remaster(?:ed)?|live|deluxe|bonus|explicit|radio edit|version|single)[^\])]*[\])]/gi, "")
    .replace(/\s+-\s+(?:\d{4}\s+)?(?:remaster(?:ed)?|live|single|radio|acoustic|demo|mix|edit|version).*$/i, "")
    .trim();
}

function primaryArtist(a) {
  return (a || "").split(/\s*[,&×]\s*|\s+(?:feat\.?|ft\.?|with)\s+/i)[0].trim();
}

async function fetchLyricsFromProviders(song, settings) {
  const title = (song && song.title) || "";
  const artist = (song && song.artist) || "";
  if (!title) return null;

  const cacheKey = normalizeMatch(artist) + "|" + normalizeMatch(title);
  if (lyricsMemCache.has(cacheKey)) {
    return lyricsMemCache.get(cacheKey);
  }

  function cacheHit(out) {
    if (lyricsMemCache.size > 80) lyricsMemCache.delete(lyricsMemCache.keys().next().value);
    lyricsMemCache.set(cacheKey, out);
    return out;
  }

  if (settings.lrclibEnabled === false) {
    return { result: null, disabled: true };
  }

  let hadNetworkError = false;
  try {
    let url = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}`;
    let res = await fetchWithTimeout(url, 6000);
    if (res.ok) {
      let data = await res.json();
      let lrc = data.syncedLyrics || data.plainLyrics;
      if (lrc) {
        const parsed = parseLrc(lrc);
        if (parsed && parsed.lines.length > 0) {
          return { result: cacheHit({ source: "lrclib", isSynced: !!data.syncedLyrics, items: parsed.items, lines: parsed.lines }) };
        }
      }
    } else if (res.status >= 500) {
      hadNetworkError = true;
    }

    const cleanT = cleanTrackTitle(title);
    const cleanA = primaryArtist(artist);
    const queries = [
      { url: `https://lrclib.net/api/search?q=${encodeURIComponent((title + " " + artist).trim())}`, t: title, a: artist }
    ];
    if ((cleanT && cleanT !== title) || (cleanA && cleanA !== artist)) {
      queries.push({
        url: `https://lrclib.net/api/search?q=${encodeURIComponent(((cleanT || title) + " " + (cleanA || artist)).trim())}`,
        t: cleanT || title,
        a: cleanA || artist
      });
    }
    if (cleanA) {
      queries.push({
        url: `https://lrclib.net/api/search?track_name=${encodeURIComponent(cleanT || title)}&artist_name=${encodeURIComponent(cleanA)}`,
        t: cleanT || title,
        a: cleanA
      });
    }

    for (const qObj of queries) {
      res = await fetchWithTimeout(qObj.url, 7000);
      if (res.ok) {
        let list = await res.json();
        let best = pickBestLrclibMatch(list, qObj.t, qObj.a);
        if (best) {
          let lrc = best.syncedLyrics || best.plainLyrics;
          const parsed = parseLrc(lrc);
          if (parsed && parsed.lines.length > 0) {
            return { result: cacheHit({ source: "lrclib", isSynced: !!best.syncedLyrics, items: parsed.items, lines: parsed.lines }) };
          }
        }
      } else if (res.status >= 500) {
        hadNetworkError = true;
      }
    }
  } catch (e) {
    hadNetworkError = true;
  }

  return hadNetworkError ? { result: null, error: "اتصال به LRCLIB برقرار نشد" } : { result: null, notFound: true };
}

/* ---------------- ابزارهای تنظیمات ---------------- */

async function fetchModels() {
  const settings = await getSettings();
  const prov = PROVIDERS[settings.provider] || PROVIDERS.custom;
  const base = ((settings.provider === "custom" ? settings.baseUrl : prov.base) || "").replace(/\/+$/, "");
  if (!base) throw new Error("baseUrl-missing");
  if (!settings.apiKey) throw new Error("no-key");
  const res = await fetch(base + "/models", {
    headers: { "Authorization": "Bearer " + settings.apiKey }
  });
  if (!res.ok) throw new Error("http-" + res.status);
  const data = await res.json();
  const ids = (data.data || data.models || [])
    .map((m) => (m && (m.id || m.name)) || String(m))
    .filter(Boolean)
    .sort();
  return ids;
}

async function runTest() {
  const settings = await getSettings();
  const song = { trackId: "", title: "The Sound of Silence", artist: "Simon & Garfunkel", part: "1/1" };
  const lines = ["Hello darkness, my old friend", "I've come to talk with you again"];
  const msgs = buildMessages(song, lines, settings);
  const r = await callProvider(settings, msgs, { maxTokens: 1200 });
  const parsed = parseTranslation(r.content, lines.length);
  if (!parsed.ok) throw new Error("bad-response (" + parsed.reason + ")");
  return parsed.lines;
}

async function extractCoverColor(imageUrl) {
  if (!imageUrl) return null;
  if (coverColorMemCache.has(imageUrl)) {
    return coverColorMemCache.get(imageUrl);
  }
  try {
    const res = await fetchWithTimeout(imageUrl, 6000);
    if (!res.ok) return null;
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);

    let ctx = null;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(16, 16);
      ctx = canvas.getContext("2d");
    } else if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 16;
      ctx = canvas.getContext("2d");
    }
    if (!ctx) return null;

    ctx.drawImage(bitmap, 0, 0, 16, 16);
    if (bitmap.close) bitmap.close();
    const imgData = ctx.getImageData(0, 0, 16, 16).data;

    let weightedR = 0, weightedG = 0, weightedB = 0, totalWeight = 0;
    let fallbackR = 0, fallbackG = 0, fallbackB = 0, fallbackCount = 0;

    for (let i = 0; i < imgData.length; i += 4) {
      const r = imgData[i];
      const g = imgData[i + 1];
      const b = imgData[i + 2];
      const a = imgData[i + 3];
      if (a < 128) continue;

      fallbackR += r;
      fallbackG += g;
      fallbackB += b;
      fallbackCount++;

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

      // Prefer saturated mid-tone pixels over pure black/white
      if (lum > 0.08 && lum < 0.92) {
        const weight = 0.25 + sat * 2.5;
        weightedR += r * weight;
        weightedG += g * weight;
        weightedB += b * weight;
        totalWeight += weight;
      }
    }

    let baseR, baseG, baseB;
    if (totalWeight > 0) {
      baseR = weightedR / totalWeight;
      baseG = weightedG / totalWeight;
      baseB = weightedB / totalWeight;
    } else if (fallbackCount > 0) {
      baseR = fallbackR / fallbackCount;
      baseG = fallbackG / fallbackCount;
      baseB = fallbackB / fallbackCount;
    } else {
      return null;
    }

    // Normalize target luminance for dark card background (~0.18 relative brightness for high contrast with white text)
    const lum = Math.max(1, 0.299 * baseR + 0.587 * baseG + 0.114 * baseB);
    const targetCardLum = 56;
    const scale = Math.min(1.4, Math.max(0.28, targetCardLum / lum));

    const cardR = Math.min(140, Math.max(24, Math.round(baseR * scale)));
    const cardG = Math.min(140, Math.max(24, Math.round(baseG * scale)));
    const cardB = Math.min(140, Math.max(24, Math.round(baseB * scale)));
    const cardColor = `rgba(${cardR}, ${cardG}, ${cardB}, 1)`;

    // Tinted inactive color matching Spotify's --lyrics-color-inactive
    const inactR = Math.min(245, Math.round(cardR + (255 - cardR) * 0.72));
    const inactG = Math.min(245, Math.round(cardG + (255 - cardG) * 0.72));
    const inactB = Math.min(245, Math.round(cardB + (255 - cardB) * 0.72));
    const inactiveColor = `rgba(${inactR}, ${inactG}, ${inactB}, 1)`;

    // Fullscreen background gradient matching card color
    const fullTopR = Math.min(165, Math.max(30, Math.round(cardR * 1.18)));
    const fullTopG = Math.min(165, Math.max(30, Math.round(cardG * 1.18)));
    const fullTopB = Math.min(165, Math.max(30, Math.round(cardB * 1.18)));
    const fullBotR = Math.max(16, Math.round(cardR * 0.55));
    const fullBotG = Math.max(16, Math.round(cardG * 0.55));
    const fullBotB = Math.max(16, Math.round(cardB * 0.55));
    const gradient = `linear-gradient(180deg, rgb(${fullTopR}, ${fullTopG}, ${fullTopB}) 0%, rgb(${fullBotR}, ${fullBotG}, ${fullBotB}) 100%)`;

    const result = { cardColor, inactiveColor, gradient };
    if (coverColorMemCache.size > 50) coverColorMemCache.delete(coverColorMemCache.keys().next().value);
    coverColorMemCache.set(imageUrl, result);
    return result;
  } catch (e) {}
  return null;
}

/* ---------------- مسیریاب پیام‌ها ---------------- */

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case "translate": {
          const r = await translateTrack(msg.song, msg.lines);
          sendResponse({ ok: true, fromCache: r.fromCache, lines: r.lines });
          break;
        }
        case "abort": {
          sendResponse({ ok: true, aborted: abortSong(msg.song || {}) });
          break;
        }
        case "extractCoverColor": {
          const res = await extractCoverColor(msg.imageUrl);
          sendResponse({ ok: true, result: res });
          break;
        }
        case "settings":
          sendResponse({ ok: true, settings: await getSettings() });
          break;
        case "saveSettings":
          sendResponse({ ok: true, settings: await saveSettings(msg.patch || {}) });
          break;
        case "providers":
          sendResponse({ ok: true, providers: PROVIDERS });
          break;
        case "models":
          sendResponse({ ok: true, models: await fetchModels() });
          break;
        case "fetchExternalLyrics": {
          const settings = await getSettings();
          const out = await fetchLyricsFromProviders(msg.song, settings);
          if (out && out.error) {
            sendResponse({ ok: false, error: out.error });
          } else {
            sendResponse({
              ok: true,
              result: out ? out.result : null,
              notFound: !!(out && out.notFound),
              disabled: !!(out && out.disabled)
            });
          }
          break;
        }
        case "test":
          sendResponse({ ok: true, lines: await runTest() });
          break;
        case "clearCache":
          await storageRemove(CACHE_KEY);
          sendResponse({ ok: true });
          break;
        case "cacheStats":
          sendResponse({ ok: true, stats: await cacheStats() });
          break;
        default:
          sendResponse({ ok: false, error: "unknown-message" });
      }
    } catch (e) {
      // code = کلید خطا قبل از «:» تا content script بتواند «canceled» را تشخیص دهد
      sendResponse({ ok: false, error: faError(e), code: String((e && e.message) || e).split(":")[0] });
    }
  })();
  return true; // پاسخ async
});

/* ---------------- خروجی برای تست‌ها (در مرورگر بی‌اثر است) ---------------- */

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
      __test: {
        DEFAULTS, PROVIDERS, getSettings, saveSettings, faError,
        cacheGet, cacheSet, cacheStats, cacheAll: () => storageGet(CACHE_KEY),
      songKey, hashStr, buildMessages, parseTranslation,
      callProvider, translateTrack, fetchModels, runTest, rateGate,
      abortSong, songSig
    }
  };
}
