/* Lyrify
 * background.js: کش LRU، صف نرخ درخواست، ساخت پرامپت، و ارتباط با
 * Google Gemini و Groq (سازگار با OpenAI API).
 * منطق ترجمه فقط اینجاست؛ content script فقط DOM را هوک می‌کند.
 */
"use strict";

const api = (typeof browser !== "undefined") ? browser : chrome;

/* ---------------- پیش‌فرض‌ها ---------------- */

const DEFAULTS = {
  enabled: true,
  provider: "gemini",      // gemini | groq
  apiKey: "",
  model: "",               // خالی = مدل پیشنهادی همان پرووایدر
  targetLang: "fa",        // زبان مقصد ترجمه
  style: "poetic",         // poetic | balanced
  translationFont: "spotify",       // spotify | vazirmatn | noto | system | custom
  translationFontCustom: "",        // نام فونت دلخواه
  translationSizeMode: "relative",  // relative | fixed
  translationSizeOffset: -2,        // پوینت نسبت به خط اصلی (پیش‌فرض ۲ پوینت کوچک‌تر)
  translationSizeFixed: 16,         // اندازهٔ ثابت (پیکسل)
  translationColorMode: "auto",     // auto | custom
  translationColor: "#ffffff",      // رنگ دلخواه ترجمه
  translationOpacity: 85,           // شفافیت (٪)
  cacheEnabled: true,
  cacheMaxKB: 2048,        // حداکثر حجم کش بر حسب کیلوبایت (پیش‌فرض ۲ مگابایت)
  lrclibEnabled: true,
  neteaseEnabled: true,
  kugouEnabled: true,
  lyricsOvhEnabled: true,
  minIntervalMs: 600,      // فاصلهٔ حداقلی بین درخواست‌ها (تنظیم داخلی)
  backoffMs: 1200,         // مکث اولیهٔ تلاش مجدد (تنظیم داخلی)
  retryAfterCapMs: 5000,   // سقف انتظار برای header «Retry-After» (تنظیم داخلی)
  fetchTimeoutMs: 30000,   // سقف هر تلاش fetch (۳۰ ثانیه)
  deadlineMs: 65000        // حداکثر زمان کل ترجمهٔ یک آهنگ
};

const PROVIDERS = {
  gemini: {
    label: "Google Gemini — کلید رایگان AI Studio",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: [
      "gemini-flash-lite-latest",
      "gemini-3-flash-preview",
      "gemini-3.5-flash-lite",
      "gemini-flash-latest"
    ],
    modelMeta: {
      "gemini-flash-lite-latest": { desc: "پیشنهادی برای استفادهٔ روزمره — بهترین تعادل سرعت و دقت", recommended: true },
      "gemini-3-flash-preview": { desc: "بهترین کیفیت ترجمه و درک استعاره؛ کمی کندتر (تایم‌اوت ۳۰+ ثانیه)" },
      "gemini-3.5-flash-lite": { desc: "مدل سبک و سریع نسل ۳.۵ با مصرف سهمیهٔ پایین" },
      "gemini-flash-latest": { desc: "آخرین نسخهٔ Flash استاندارد — متعادل بین سرعت و عمق" }
    }
  },
  groq: {
    label: "Groq — سریع، پلن رایگان",
    base: "https://api.groq.com/openai/v1",
    models: [
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "qwen/qwen3.8-27b"
    ],
    modelMeta: {
      "openai/gpt-oss-120b": { desc: "بسیار روان و دقیق برای ترجمهٔ ادبی روی Groq", recommended: true },
      "openai/gpt-oss-20b": { desc: "سبک و سریع با مصرف سهمیهٔ کمتر" },
      "qwen/qwen3.8-27b": { desc: "متعادل و توانمند در چندزبانه‌بودن و فارسی" }
    }
  }
};

const MODEL_CACHE_KEY = "modelListCacheV1";
const MODEL_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // ۱۲ ساعت

const LANG_NAMES = {
  fa: "Persian (Farsi)", en: "English", ar: "Arabic", tr: "Turkish", fr: "French",
  de: "German", es: "Spanish", it: "Italian", pt: "Portuguese", ru: "Russian",
  ja: "Japanese", ko: "Korean", zh: "Chinese (Mandarin)", hi: "Hindi", ur: "Urdu",
  ku: "Kurdish (Sorani)"
};

const STYLE_RULES = {
  poetic: "Prioritize a natural, lyrical, poetic rendering that sings well in the target language. Beauty and emotional force over strict literalism — but never sacrifice the meaning.",
  balanced: "Balance fidelity and fluency: stay close to the original meaning while keeping the translation natural and readable."
};

const ERR_FA = {
  "no-key": "کلید API تنظیم نشده — از تنظیمات افزونه واردش کن",
  "http-401": "کلید API نامعتبر یا منقضی است",
  "http-403": "دسترسی به این مدل با این کلید مجاز نیست",
  "http-404": "شناسهٔ مدل پیدا نشد — مدل دیگری از فهرست تنظیمات انتخاب کن",
  "http-429": "محدودیت نرخ یا سهمیهٔ روزانه — کمی صبر کن یا مدل سبک‌تری انتخاب کن",
  "http-402": "اعتبار این پرووایدر کافی نیست",
  "timeout": "پاسخ مدل بیش از ۳۰ ثانیه طول کشید — مدل سبک‌تری مثل flash-lite امتحان کن",
  "network": "اتصال به سرور پرووایدر برقرار نشد — اینترنت یا فیلتر/تحریم را چک کن (با VPN معمولاً حل می‌شود)",
  "canceled": "ترجمهٔ این آهنگ لغو شد (آهنگ عوض شد)",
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

function normalizeSettings(raw) {
  const s = Object.assign({}, DEFAULTS, raw || {});
  if (!PROVIDERS[s.provider]) {
    const keys = s.apiKeys || {};
    s.provider = keys.gemini ? "gemini" : (keys.groq ? "groq" : "gemini");
  }
  if (s.apiKeys && typeof s.apiKeys === "object") {
    s.apiKey = s.apiKeys[s.provider] !== undefined ? s.apiKeys[s.provider] : (raw && raw.provider === s.provider ? (raw.apiKey || "") : "");
  }
  if (s.modelsByProvider && typeof s.modelsByProvider === "object" && s.modelsByProvider[s.provider] !== undefined) {
    s.model = s.modelsByProvider[s.provider];
  }
  if (!STYLE_RULES[s.style]) s.style = "poetic";
  if (typeof s.fetchTimeoutMs !== "number" || s.fetchTimeoutMs < 5000) s.fetchTimeoutMs = DEFAULTS.fetchTimeoutMs;
  if (typeof s.deadlineMs !== "number" || s.deadlineMs < 10000) s.deadlineMs = DEFAULTS.deadlineMs;
  // مهاجرت مدل‌های بازنشستهٔ Google Gemini (سری ۲.۵ و قدیمی‌تر)
  if (s.provider === "gemini" && s.model && !isAllowedModel("gemini", s.model)) {
    s.model = PROVIDERS.gemini.models[0];
  }
  return s;
}

async function getSettings() {
  const got = await storageGet("settings");
  return normalizeSettings((got && got.settings) || {});
}

async function saveSettings(patch) {
  const cur = await getSettings();
  const next = normalizeSettings(Object.assign({}, cur, patch || {}));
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

function jsonByteSize(obj) {
  const str = JSON.stringify(obj || {});
  try {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str).length;
  } catch (e) {}
  return str.length * 2;
}

async function cacheSet(key, lines, settings) {
  if (!settings.cacheEnabled) return;
  return withCache(async () => {
    const g = await storageGet(CACHE_KEY);
    const all = (g && g[CACHE_KEY]) || {};
    all[key] = { t: Date.now(), lines };
    const maxKB = (typeof settings.cacheMaxKB === "number" && settings.cacheMaxKB > 0)
      ? settings.cacheMaxKB
      : DEFAULTS.cacheMaxKB;
    const maxBytes = maxKB * 1024;
    if (jsonByteSize(all) > maxBytes) {
      const sorted = Object.keys(all).sort((a, b) => (all[a].t || 0) - (all[b].t || 0));
      for (let i = 0; i < sorted.length && jsonByteSize(all) > maxBytes; i++) {
        if (sorted[i] === key && i < sorted.length - 1) continue;
        delete all[sorted[i]];
      }
    }
    await storageSet({ [CACHE_KEY]: all });
  });
}

async function cacheStats() {
  const g = await storageGet(CACHE_KEY);
  const all = (g && g[CACHE_KEY]) || {};
  const count = Object.keys(all).length;
  const songs = Object.keys(all).filter((k) => k.startsWith("id:")).length;
  const bytes = count ? jsonByteSize(all) : 0;
  return { count, songs, bytes };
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
  const prov = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  const base = (prov.base || "").replace(/\/+$/, "");
  if (!base) throw new Error("network: آدرس سرور پرووایدر نامشخص است");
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

  const backoff = (typeof settings.backoffMs === "number" && settings.backoffMs >= 0) ? settings.backoffMs : 1200;
  const raCap = (typeof settings.retryAfterCapMs === "number" && settings.retryAfterCapMs > 0) ? settings.retryAfterCapMs : 5000;
  const fetchTimeout = (typeof settings.fetchTimeoutMs === "number" && settings.fetchTimeoutMs > 0) ? settings.fetchTimeoutMs : DEFAULTS.fetchTimeoutMs;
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

async function translateTrack(song, lines, opts) {
  const force = !!(opts && opts.force);
  const settings = await getSettings();
  const prov = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  const activeModel = settings.model || (prov.models[0] || "");
  const key = songKey(song) + ":" + settings.provider + ":" + activeModel + ":" + (settings.style || "poetic") + ":" + (settings.targetLang || "fa");
  if (!force) {
    const cached = await cacheGet(key, settings);
    if (cached) return { fromCache: true, lines: cached };
  }
  const existing = inflight.get(key);
  if (existing) {
    if (!force) return existing.promise;
    try { existing.ctl.abort(); } catch (e) {}
  }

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
  })().finally(() => {
    const cur = inflight.get(key);
    if (cur && cur.promise === p) inflight.delete(key);
  });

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

async function fetchWithTimeout(url, ms, initOpts) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, Object.assign({}, initOpts || {}, { signal: ctl.signal }));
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

function decodeBase64Utf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(out));
}

function cleanCreditLines(parsed) {
  if (!parsed || !parsed.lines.length) return parsed;
  const creditRe = /^(?:作词|作曲|编曲|制作|ti:|ar:|al:|by:|offset:|lyrics?\s*[:\-])/i;
  const items = [];
  const lines = [];
  for (let i = 0; i < parsed.items.length; i++) {
    const it = parsed.items[i];
    const clean = (it.text || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    if (!clean) continue;
    if (i < 4 && (creditRe.test(clean) || /^\[?(?:作词|作曲|编曲)/.test(clean))) continue;
    items.push({ time: it.time, text: clean });
    lines.push(clean);
  }
  return { items, lines };
}

async function fetchFromLrclib(title, artist) {
  let hadNetErr = false;
  try {
    let url = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}`;
    let res = await fetchWithTimeout(url, 6000);
    if (res.ok) {
      let data = await res.json();
      let lrc = data.syncedLyrics || data.plainLyrics;
      if (lrc) {
        const parsed = parseLrc(lrc);
        if (parsed && parsed.lines.length > 0) {
          return { result: { source: "lrclib", isSynced: !!data.syncedLyrics, items: parsed.items, lines: parsed.lines } };
        }
      }
    } else if (res.status >= 500) hadNetErr = true;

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
      res = await fetchWithTimeout(qObj.url, 6500);
      if (res.ok) {
        let list = await res.json();
        let best = pickBestLrclibMatch(list, qObj.t, qObj.a);
        if (best) {
          let lrc = best.syncedLyrics || best.plainLyrics;
          const parsed = parseLrc(lrc);
          if (parsed && parsed.lines.length > 0) {
            return { result: { source: "lrclib", isSynced: !!best.syncedLyrics, items: parsed.items, lines: parsed.lines } };
          }
        }
      } else if (res.status >= 500) hadNetErr = true;
    }
  } catch (e) {
    hadNetErr = true;
  }
  return { result: null, error: hadNetErr ? "LRCLIB" : null };
}

async function fetchFromNetease(title, artist) {
  let hadNetErr = false;
  try {
    const cleanT = cleanTrackTitle(title) || title;
    const cleanA = primaryArtist(artist) || artist;
    const q = (cleanT + " " + cleanA).trim();
    const res = await fetchWithTimeout("https://music.163.com/api/search/get", 6500, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Referer": "https://music.163.com/" },
      body: `s=${encodeURIComponent(q)}&type=1&offset=0&limit=5`
    });
    if (!res.ok) return { result: null, error: res.status >= 500 ? "NetEase" : null };
    const data = await res.json();
    const songs = (data && data.result && data.result.songs) || [];
    if (!songs.length) return { result: null };

    const nTitle = normalizeMatch(cleanT);
    const nArtist = normalizeMatch(cleanA);
    let bestSong = null;
    let bestScore = -1;
    for (const s of songs) {
      if (!s || !s.id) continue;
      let sc = 0;
      const st = normalizeMatch(s.name);
      const sa = normalizeMatch(((s.artists || []).map((x) => x.name)).join(" "));
      if (nTitle && st === nTitle) sc += 8;
      else if (nTitle && (st.includes(nTitle) || nTitle.includes(st))) sc += 4;
      if (nArtist && (sa === nArtist || sa.includes(nArtist) || nArtist.includes(sa))) sc += 8;
      if (sc > bestScore) { bestScore = sc; bestSong = s; }
    }
    if (!bestSong || bestScore < 4) return { result: null };

    const lrcRes = await fetchWithTimeout(
      `https://music.163.com/api/song/lyric?id=${bestSong.id}&lv=1&kv=1&tv=-1`,
      6500,
      { headers: { "Referer": "https://music.163.com/" } }
    );
    if (!lrcRes.ok) return { result: null, error: lrcRes.status >= 500 ? "NetEase" : null };
    const lrcJson = await lrcRes.json();
    const lrcText = (lrcJson && lrcJson.lrc && lrcJson.lrc.lyric) || "";
    if (!lrcText) return { result: null };

    const parsed = cleanCreditLines(parseLrc(lrcText));
    if (parsed && parsed.lines.length >= 2) {
      const hasTimed = parsed.items.some((x) => x.time >= 0);
      return { result: { source: "NetEase", isSynced: hasTimed, items: parsed.items, lines: parsed.lines } };
    }
  } catch (e) {
    hadNetErr = true;
  }
  return { result: null, error: hadNetErr ? "NetEase" : null };
}

async function fetchFromKugou(title, artist) {
  let hadNetErr = false;
  try {
    const cleanT = cleanTrackTitle(title) || title;
    const cleanA = primaryArtist(artist) || artist;
    const q = (cleanA ? (cleanA + " - " + cleanT) : cleanT).trim();
    const searchUrl = `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(q)}`;
    const sRes = await fetchWithTimeout(searchUrl, 6500);
    if (!sRes.ok) return { result: null, error: sRes.status >= 500 ? "KuGou" : null };
    const sJson = await sRes.json();
    const cands = (sJson && sJson.candidates) || [];
    if (!cands.length) return { result: null };

    const nTitle = normalizeMatch(cleanT);
    const nArtist = normalizeMatch(cleanA);
    let best = null;
    let bestScore = -1;
    for (const c of cands) {
      if (!c || !c.id || !c.accesskey) continue;
      let sc = (c.score || 0) / 25;
      const cs = normalizeMatch(c.song);
      const ca = normalizeMatch(c.singer);
      if (nTitle && cs === nTitle) sc += 8;
      else if (nTitle && (cs.includes(nTitle) || nTitle.includes(cs))) sc += 4;
      if (nArtist && (ca === nArtist || ca.includes(nArtist) || nArtist.includes(ca))) sc += 8;
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    if (!best) best = cands[0];
    if (!best || !best.id || !best.accesskey) return { result: null };

    const dlUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(best.id)}&accesskey=${encodeURIComponent(best.accesskey)}&fmt=lrc&charset=utf8`;
    const dlRes = await fetchWithTimeout(dlUrl, 6500);
    if (!dlRes.ok) return { result: null, error: dlRes.status >= 500 ? "KuGou" : null };
    const dlJson = await dlRes.json();
    if (!dlJson || !dlJson.content) return { result: null };
    const lrcText = decodeBase64Utf8(dlJson.content);
    const parsed = cleanCreditLines(parseLrc(lrcText));
    if (parsed && parsed.lines.length >= 2) {
      // حذف خط اول عنوان "Title - Artist" اگر تکراری باشد
      if (parsed.items.length > 2 && normalizeMatch(parsed.lines[0]).includes(nTitle) && (!nArtist || normalizeMatch(parsed.lines[0]).includes(nArtist))) {
        parsed.items.shift();
        parsed.lines.shift();
      }
      const hasTimed = parsed.items.some((x) => x.time >= 0);
      return { result: { source: "KuGou", isSynced: hasTimed, items: parsed.items, lines: parsed.lines } };
    }
  } catch (e) {
    hadNetErr = true;
  }
  return { result: null, error: hadNetErr ? "KuGou" : null };
}

async function fetchFromLyricsOvh(title, artist) {
  let hadNetErr = false;
  try {
    const cleanT = cleanTrackTitle(title) || title;
    const cleanA = primaryArtist(artist) || artist;
    if (!cleanA || !cleanT) return { result: null };
    const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(cleanA)}/${encodeURIComponent(cleanT)}`;
    const res = await fetchWithTimeout(url, 7000);
    if (res.ok) {
      const data = await res.json();
      let raw = (data && data.lyrics) || "";
      if (raw) {
        const lines = raw.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.length && (/^Paroles de la chanson/i.test(lines[0]) || (lines[0].toLowerCase().includes(cleanA.toLowerCase()) && lines[0].toLowerCase().includes(cleanT.toLowerCase())))) {
          lines.shift();
        }
        if (lines.length >= 2) {
          const items = lines.map((text) => ({ time: -1, text }));
          return { result: { source: "Lyrics.ovh", isSynced: false, items, lines } };
        }
      }
    } else if (res.status >= 500) {
      hadNetErr = true;
    }
  } catch (e) {
    hadNetErr = true;
  }
  return { result: null, error: hadNetErr ? "Lyrics.ovh" : null };
}

async function fetchLyricsFromProviders(song, settings) {
  const title = (song && song.title) || "";
  const artist = (song && song.artist) || "";
  if (!title) return null;

  const useLrclib = settings.lrclibEnabled !== false;
  const useNetease = settings.neteaseEnabled !== false;
  const useKugou = settings.kugouEnabled !== false;
  const useOvh = settings.lyricsOvhEnabled !== false;

  if (!useLrclib && !useNetease && !useKugou && !useOvh) {
    return { result: null, disabled: true };
  }

  const enabledMask = [useLrclib ? "1" : "0", useNetease ? "1" : "0", useKugou ? "1" : "0", useOvh ? "1" : "0"].join("");
  const cacheKey = normalizeMatch(artist) + "|" + normalizeMatch(title) + "|" + enabledMask;
  if (lyricsMemCache.has(cacheKey)) {
    return { result: lyricsMemCache.get(cacheKey) };
  }

  function cacheHit(out) {
    if (lyricsMemCache.size > 80) lyricsMemCache.delete(lyricsMemCache.keys().next().value);
    lyricsMemCache.set(cacheKey, out);
    return out;
  }

  const errors = [];
  const tasks = [];
  if (useLrclib) tasks.push(() => fetchFromLrclib(title, artist));
  if (useNetease) tasks.push(() => fetchFromNetease(title, artist));
  if (useKugou) tasks.push(() => fetchFromKugou(title, artist));
  if (useOvh) tasks.push(() => fetchFromLyricsOvh(title, artist));

  for (const run of tasks) {
    const res = await run();
    if (res && res.result) {
      return { result: cacheHit(res.result) };
    }
    if (res && res.error) errors.push(res.error);
  }

  return errors.length === tasks.length
    ? { result: null, error: "اتصال به منابع لایریک (" + errors.join("، ") + ") برقرار نشد" }
    : { result: null, notFound: true };
}

/* ---------------- ابزارهای تنظیمات ---------------- */

const EXCLUDED_MODEL_RE = /(tts|whisper|orpheus|audio|voice|speech|transcrib|imagen|image|-img\b|veo|video|sora|embed|rerank|bge|guard|safeguard|moderation|safety|shield|robotics|computer-use|antigravity|deep-research|research|codex|coding|\bcode-|codegemma|starcoder|aqa|text-bison|chat-bison|learnlm|nano-banana|lyria|music|native-audio|dialog|realtime|live-|tuning|deprecated|customtools|compound)/i;

function isAllowedModel(providerId, id) {
  const clean = String(id || "").trim();
  if (!clean) return false;
  if (EXCLUDED_MODEL_RE.test(clean)) return false;
  const low = clean.toLowerCase();

  if (providerId === "gemini") {
    if (!low.startsWith("gemini-")) return false;
    // حذف نسل‌های قدیمی/بازنشسته (1.x و 2.x از جمله 2.5)
    if (/^gemini-(?:1|2)(?:\.|-|$)/.test(low)) return false;
    // حذف مدل‌های تخصصی یا تاریخ‌دارِ شلوغ
    if (/(?:-\d{3}$|-\d{2}-\d{2}$|-exp(?:-|$)|-pro(?:-|$)|vision)/.test(low)) return false;
    // فقط مدل‌های عمومی flash، flash-lite و preview عمومی
    return /(flash|lite|preview|latest)/.test(low);
  }

  if (providerId === "groq") {
    if (/(vision|tool-use|allam|distil-|playai)/.test(low)) return false;
    return true;
  }

  return false;
}

function modelRank(providerId, id) {
  const low = id.toLowerCase();
  if (providerId === "gemini") {
    if (low === "gemini-flash-lite-latest") return 0;
    if (low === "gemini-3-flash-preview") return 1;
    if (low === "gemini-3.5-flash-lite") return 2;
    if (low === "gemini-flash-latest") return 3;
    if (low.includes("flash-lite")) return 10;
    if (low.includes("flash")) return 20;
    return 30;
  }
  if (providerId === "groq") {
    if (low === "openai/gpt-oss-120b") return 0;
    if (low === "openai/gpt-oss-20b") return 1;
    if (low.includes("qwen")) return 2;
    return 20;
  }
  return 50;
}

function filterUsableModels(providerId, ids) {
  const seen = new Set();
  const out = [];
  (ids || []).forEach((raw) => {
    const clean = (providerId === "gemini" ? String(raw || "").replace(/^models\//i, "") : String(raw || "")).trim();
    if (!clean || seen.has(clean)) return;
    if (!isAllowedModel(providerId, clean)) return;
    seen.add(clean);
    out.push(clean);
  });
  return out.sort((a, b) => {
    const ra = modelRank(providerId, a);
    const rb = modelRank(providerId, b);
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

async function fetchModels(opts) {
  const o = opts || {};
  const settings = await getSettings();
  const providerId = o.provider && PROVIDERS[o.provider] ? o.provider : settings.provider;
  const prov = PROVIDERS[providerId] || PROVIDERS.gemini;
  const apiKey = (o.apiKey !== undefined ? String(o.apiKey) : ((settings.apiKeys && settings.apiKeys[providerId]) || settings.apiKey || "")).trim();
  const base = (prov.base || "").replace(/\/+$/, "");
  if (!base) throw new Error("network: آدرس سرور نامشخص است");
  if (!apiKey) return { models: filterUsableModels(providerId, prov.models), fromCache: false, live: false };

  const keyHash = hashStr(apiKey);
  const cacheObj = ((await storageGet(MODEL_CACHE_KEY)) || {})[MODEL_CACHE_KEY] || {};
  const cached = cacheObj[providerId];
  if (!o.force && cached && cached.keyHash === keyHash && Array.isArray(cached.models) && (Date.now() - (cached.t || 0)) < MODEL_CACHE_TTL_MS) {
    return { models: filterUsableModels(providerId, cached.models), fromCache: true, live: true, fetchedAt: cached.t };
  }

  const res = await fetchWithTimeout(base + "/models", 12000, {
    headers: { "Authorization": "Bearer " + apiKey }
  });
  if (!res.ok) throw new Error("http-" + res.status);
  const data = await res.json();
  const rawIds = (data.data || data.models || []).map((m) => (m && (m.id || m.name)) || String(m));
  const filtered = filterUsableModels(providerId, rawIds);
  const finalList = filtered.length ? filtered : filterUsableModels(providerId, prov.models);

  cacheObj[providerId] = { keyHash, models: finalList, t: Date.now() };
  await storageSet({ [MODEL_CACHE_KEY]: cacheObj });
  return { models: finalList, fromCache: false, live: true, fetchedAt: cacheObj[providerId].t };
}

async function warmupModelsOnce() {
  try {
    const settings = await getSettings();
    const keys = settings.apiKeys || {};
    const providersToWarm = ["gemini", "groq"].filter((p) => {
      const k = keys[p] || (settings.provider === p ? settings.apiKey : "");
      return !!(k && String(k).trim());
    });
    for (const p of providersToWarm) {
      try {
        await fetchModels({ provider: p, apiKey: keys[p] || settings.apiKey, force: false });
      } catch (e) { /* بی‌صدا در پس‌زمینه */ }
    }
  } catch (e) {}
}
warmupModelsOnce();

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
          const r = await translateTrack(msg.song, msg.lines, { force: !!msg.force });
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
        case "models": {
          const mr = await fetchModels({ provider: msg.provider, apiKey: msg.apiKey, force: !!msg.force });
          sendResponse({ ok: true, models: mr.models, fromCache: mr.fromCache, live: mr.live, fetchedAt: mr.fetchedAt });
          break;
        }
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
      callProvider, translateTrack, fetchModels, filterUsableModels, isAllowedModel, runTest, rateGate,
      abortSong, songSig, normalizeSettings
    }
  };
}
