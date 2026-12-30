/* Lyrify
 * background.js: کش LRU، صف نرخ درخواست، ساخت پرامپت، اعتبارسنجی پیام‌ها،
 * جداسازی کلیدهای API، و ارتباط با Google Gemini / Groq / سرور محلی (آفلاین).
 * منطق ترجمه و دسترسی به کلیدها فقط اینجاست؛ content script فقط DOM را هوک می‌کند.
 */
"use strict";

const api = (typeof browser !== "undefined") ? browser : chrome;

/* ---------------- پیش‌فرض‌ها ---------------- */

const SECRETS_KEY = "apiSecretsV1";
const CACHE_KEY = "faCacheV1";
const MODEL_CACHE_KEY = "modelListCacheV3";
const MODEL_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // ۱۲ ساعت
const PROMPT_VERSION = "v1"; // با هر تغییر معنایی در پرامپت ترجمه این مقدار را بالا ببر
const MAX_REQUESTS_PER_CHUNK = 3; // سقف مشترک کل درخواست‌های واقعی (شامل درخواست اولیه)
const MAX_REQUEST_TIMEOUT_RETRIES = 1; // خطای request-timeout حداکثر یک‌بار Retry می‌شود
const NON_RETRYABLE_HTTP = new Set([400, 401, 402, 403, 404, 422]);
const RETRYABLE_5XX_HTTP = new Set([500, 502, 503, 504]);

const DEFAULTS = {
  enabled: true,
  provider: "gemini",      // gemini | groq | custom
  model: "",               // خالی = مدل پیشنهادی همان پرووایدر
  baseUrl: "http://127.0.0.1:8080/v1", // فقط برای سرور محلی/آفلاین (custom)
  targetLang: "fa",        // زبان مقصد ترجمه
  style: "poetic",         // poetic | balanced | literal
  translationFont: "spotify",       // spotify | vazirmatn | noto | system | custom
  translationFontCustom: "",        // نام فونت دلخواه
  translationSizePercent: 75,       // درصد نسبت به اندازهٔ خط اصلی (۳۰٪ تا ۱۵۰٪، پیش‌فرض ۷۵٪)
  translationColorMode: "custom",   // auto | contrast | custom
  translationContrastSaturation: 100, // غلظت رنگ متضاد (۰ تا ۱۵۰، پیش‌فرض ۱۰۰)
  translationColor: "#ffffaa",      // رنگ پیش‌فرض ترجمه (#FFFFAA)
  translationOpacity: 85,           // شفافیت (٪)
  cacheEnabled: true,
  cacheMaxKB: 2048,        // حداکثر حجم کش بر حسب کیلوبایت (پیش‌فرض ۲ مگابایت)
  lrclibEnabled: true,
  neteaseEnabled: true,
  kugouEnabled: true,
  lyricsOvhEnabled: true,
  minIntervalMs: 600,      // فاصلهٔ حداقلی بین درخواست‌ها (تنظیم داخلی)
  backoffMs: 1200,         // مکث اولیهٔ تلاش مجدد (تنظیم داخلی)
  retryAfterCapMs: 15000,  // سقف انتظار برای header «Retry-After» (۱۵ ثانیه)
  fetchTimeoutMs: 30000,   // سقف هر تلاش fetch (۳۰ ثانیه)
  deadlineMs: 120000       // حداکثر زمان کل ترجمهٔ یک آهنگ (۱۲۰ ثانیه)
};

const PUBLIC_SETTING_KEYS = [
  "enabled", "provider", "model", "modelsByProvider", "baseUrl",
  "targetLang", "style",
  "translationFont", "translationFontCustom",
  "translationSizePercent",
  "translationColorMode", "translationContrastSaturation", "translationColor", "translationOpacity",
  "cacheEnabled", "cacheMaxKB",
  "lrclibEnabled", "neteaseEnabled", "kugouEnabled", "lyricsOvhEnabled"
];

const PROVIDERS = {
  gemini: {
    label: "Google Gemini — کلید رایگان AI Studio",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    requiresKey: true,
    models: [
      "gemini-flash-lite-latest",
      "gemini-flash-latest",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash",
      "gemini-3-flash-preview"
    ],
    modelMeta: {
      "gemini-flash-lite-latest": { desc: "پیشنهادی ★ — سریع‌ترین و پایدارترین گزینه برای ترجمهٔ زنده", recommended: true },
      "gemini-flash-latest": { desc: "آخرین نسخهٔ استاندارد Flash Google با تعادل خوب سرعت و کیفیت" },
      "gemini-3.5-flash-lite": { desc: "سبک و سریع نسل ۳.۵ — سهمیهٔ رایگان محدود است و زود تمام می‌شود" },
      "gemini-3.5-flash": { desc: "کیفیت خوب نسل ۳.۵ — سهمیهٔ رایگان محدود است و زود تمام می‌شود" },
      "gemini-3-flash-preview": { desc: "کیفیت ادبی خوب — نسخهٔ Preview است؛ سهمیه محدود دارد و زود تمام می‌شود" }
    }
  },
  groq: {
    label: "Groq — سریع، پلن رایگان",
    base: "https://api.groq.com/openai/v1",
    requiresKey: true,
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
  },
  custom: {
    label: "سرور محلی / آفلاین (llama-server / Ollama / LM Studio)",
    base: "",
    requiresKey: false,
    models: [],
    modelMeta: {}
  }
};

const FALLBACK_LANG_NAMES = {
  fa: "Persian (Farsi)", en: "English", ar: "Arabic", tr: "Turkish", fr: "French",
  de: "German", es: "Spanish", it: "Italian", pt: "Portuguese", ru: "Russian",
  ja: "Japanese", ko: "Korean", zh: "Chinese (Mandarin)", hi: "Hindi", ur: "Urdu",
  ku: "Kurdish (Sorani)"
};
const LANG_NAMES = (typeof globalThis !== "undefined" && globalThis.LyrifyLangs && globalThis.LyrifyLangs.LANG_NAMES)
  ? globalThis.LyrifyLangs.LANG_NAMES
  : FALLBACK_LANG_NAMES;

const STYLE_RULES = {
  poetic: "Prioritize a natural, lyrical, poetic rendering that sings well in the target language. Beauty and emotional force over strict literalism — but never sacrifice the meaning.",
  balanced: "Balance fidelity and fluency: stay close to the original meaning while keeping the translation natural and readable.",
  literal: "Translate each line closely and faithfully to the original wording and structure, keeping phrasing clear and accurate in the target language."
};

const ERR_FA = {
  "no-key": "کلید API تنظیم نشده — از تنظیمات افزونه واردش کن",
  "http-400": "درخواست پذیرفته نشد (۴۰۰) — مدل یا آدرس سرور را بررسی کن",
  "http-401": "کلید API نامعتبر یا منقضی است (۴۰۱)",
  "http-403": "دسترسی به این مدل با این کلید مجاز نیست (۴۰۳)",
  "http-404": "مدل یا مسیر API پیدا نشد (۴۰۴) — مدل دیگری انتخاب کن",
  "http-422": "درخواست قابل پردازش نیست (۴۲۲) — مدل یا متن را بررسی کن",
  "http-429": "سهمیه یا محدودیت درخواست پر شده (۴۲۹) — کمی صبر کن یا مدل سبک‌تری بزن",
  "http-402": "اعتبار این پرووایدر کافی نیست (۴۰۲)",
  "http-500": "خطای داخلی سرور (۵۰۰) — چند لحظه بعد دوباره تلاش کن",
  "http-502": "سرور در دسترس نیست (۵۰۲) — چند لحظه بعد دوباره تلاش کن",
  "http-503": "سرور شلوغ است (۵۰۳) — چند لحظه بعد دوباره تلاش کن",
  "http-504": "پاسخ سرور طولانی شد (۵۰۴) — دوباره تلاش کن",
  "request-timeout": "پاسخ مدل در ۳۰ ثانیه دریافت نشد — دوباره تلاش کن یا flash-lite بزن",
  "deadline-exceeded": "مهلت کلی ترجمهٔ این آهنگ (۱۲۰ ثانیه) تمام شد — برای تلاش دوباره کلیک کن",
  "timeout": "پاسخ مدل در زمان تعیین‌شده دریافت نشد — دوباره تلاش کن یا flash-lite بزن",
  "network": "اتصال به سرور برقرار نشد — اینترنت، فیلتر/تحریم یا سرور محلی را چک کن",
  "baseUrl-invalid": "آدرس سرور محلی نامعتبر است — فقط http://127.0.0.1 یا http://localhost مجاز است",
  "cover-url-blocked": "آدرس تصویر کاور مجاز نیست",
  "forbidden": "درخواست از منبع غیرمجاز رد شد",
  "storage-error": "خطا در ذخیره‌سازی اطلاعات در مرورگر",
  "canceled-by-user": "ترجمه توسط کاربر لغو شد",
  "song-changed": "ترجمهٔ آهنگ قبلی به‌خاطر تغییر آهنگ متوقف شد",
  "canceled": "ترجمهٔ این آهنگ لغو شد",
  "bad-response": "پاسخ مدل نامعتبر یا ناقص بود — مدل دیگری امتحان کن"
};

const CLEAN_ERROR_KEYS = new Set([
  "http-400", "http-401", "http-402", "http-403", "http-404", "http-422", "http-429",
  "http-500", "http-502", "http-503", "http-504",
  "request-timeout", "deadline-exceeded", "timeout",
  "network", "canceled-by-user", "song-changed", "canceled"
]);

function redactSecrets(input, extraSecrets) {
  let txt = String(input || "");
  if (!txt) return txt;
  const secrets = Array.isArray(extraSecrets) ? extraSecrets : [];
  for (const s of secrets) {
    if (typeof s === "string" && s.length >= 8) {
      txt = txt.split(s).join("[REDACTED]");
    }
  }
  // حذف الگوهای رایج کلید API اگر سرور در بدنهٔ خطا بازتاب دهد
  txt = txt.replace(/AIza[0-9A-Za-z_\-]{20,}/g, "[REDACTED]");
  txt = txt.replace(/gsk_[0-9A-Za-z_\-]{16,}/g, "[REDACTED]");
  txt = txt.replace(/sk-[0-9A-Za-z_\-]{16,}/g, "[REDACTED]");
  txt = txt.replace(/Bearer\s+[0-9A-Za-z_\-.]+/gi, "Bearer [REDACTED]");
  return txt;
}

function faError(e, extraSecrets) {
  const m = redactSecrets(String((e && e.message) || e), extraSecrets);
  if (/networkerror|failed to fetch|fetch failed|load failed|net::|connection|econnrefused|enotfound|etimedout/i.test(m)) {
    return ERR_FA["network"];
  }
  const key = m.split(":")[0].trim();
  if (ERR_FA[key]) {
    if (CLEAN_ERROR_KEYS.has(key)) {
      return ERR_FA[key];
    }
    const rest = m.slice(key.length + 1, key.length + 120).trim();
    return ERR_FA[key] + (rest ? " (" + rest + ")" : "");
  }
  if (/^http-5\d\d$/.test(key)) {
    return "سرور موقتاً در دسترس نیست (" + key.replace("http-", "") + ") — کمی بعد دوباره تلاش کن";
  }
  return m;
}

const VALID_ABORT_REASONS = new Set(["canceled-by-user", "song-changed", "deadline-exceeded"]);

function normalizeAbortReason(reason, fallback) {
  if (typeof reason === "string" && VALID_ABORT_REASONS.has(reason)) return reason;
  if (typeof fallback === "string" && VALID_ABORT_REASONS.has(fallback)) return fallback;
  return "canceled";
}

function getSignalAbortReason(signal, getReasonFn, deadlineAt) {
  if (typeof getReasonFn === "function") {
    const r = getReasonFn();
    if (r) return normalizeAbortReason(r);
  }
  if (signal && typeof signal.reason === "string" && VALID_ABORT_REASONS.has(signal.reason)) {
    return signal.reason;
  }
  if (typeof deadlineAt === "number" && deadlineAt > 0 && Date.now() >= deadlineAt) {
    return "deadline-exceeded";
  }
  return "canceled";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sleepAbortable(ms, signal, getReasonFn, deadlineAt) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(new Error(getSignalAbortReason(signal, getReasonFn, deadlineAt)));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      if (typeof deadlineAt === "number" && deadlineAt > 0 && Date.now() >= deadlineAt) {
        reject(new Error("deadline-exceeded"));
      } else {
        resolve();
      }
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(t);
      reject(new Error(getSignalAbortReason(signal, getReasonFn, deadlineAt)));
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/* ---------------- اعتبارسنجی آدرس‌ها ---------------- */

function validateCustomBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("baseUrl-invalid: آدرس خالی است");
  let parsed;
  try { parsed = new URL(trimmed); } catch (e) { throw new Error("baseUrl-invalid"); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("baseUrl-invalid: فقط http/https مجاز است");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("baseUrl-invalid: پارامتر یا نام کاربری در آدرس مجاز نیست");
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
    throw new Error("baseUrl-invalid: برای امنیت، فقط آدرس محلی 127.0.0.1 یا localhost مجاز است");
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

function isAllowedCoverUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  let parsed;
  try { parsed = new URL(rawUrl.trim()); } catch (e) { return false; }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return host === "i.scdn.co" || host.endsWith(".scdn.co") || host.endsWith(".spotifycdn.com");
}

/* ---------------- storage ( سازگار با Firefox و Chrome — با گزارش خطای واقعی ) ---------------- */

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(new Error("storage-error: " + (err.message || err)));
      else resolve(val || {});
    };
    try {
      const r = api.storage.local.get(keys, (res) => {
        if (api.runtime && api.runtime.lastError) finish(api.runtime.lastError);
        else finish(null, res);
      });
      if (r && typeof r.then === "function") {
        r.then((res) => finish(null, res), (err) => finish(err));
      }
    } catch (e) {
      finish(e);
    }
  });
}

function storageSet(obj) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (err) reject(new Error("storage-error: " + (err.message || err)));
      else resolve();
    };
    try {
      const r = api.storage.local.set(obj, () => {
        if (api.runtime && api.runtime.lastError) finish(api.runtime.lastError);
        else finish(null);
      });
      if (r && typeof r.then === "function") {
        r.then(() => finish(null), (err) => finish(err));
      }
    } catch (e) {
      finish(e);
    }
  });
}

function storageRemove(keys) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (err) reject(new Error("storage-error: " + (err.message || err)));
      else resolve();
    };
    try {
      const r = api.storage.local.remove(keys, () => {
        if (api.runtime && api.runtime.lastError) finish(api.runtime.lastError);
        else finish(null);
      });
      if (r && typeof r.then === "function") {
        r.then(() => finish(null), (err) => finish(err));
      }
    } catch (e) {
      finish(e);
    }
  });
}

let migratePromise = null;

function sanitizeApiKeysMap(rawKeys) {
  const out = {};
  if (rawKeys && typeof rawKeys === "object") {
    Object.keys(PROVIDERS).forEach((p) => {
      if (typeof rawKeys[p] === "string" && rawKeys[p].trim()) {
        out[p] = rawKeys[p].trim();
      }
    });
  }
  return out;
}

function sanitizePublicSettings(raw) {
  const s = Object.assign({}, DEFAULTS, raw || {});
  delete s.apiKey;
  delete s.apiKeys;

  s.enabled = s.enabled !== false;
  if (!PROVIDERS[s.provider]) {
    s.provider = "gemini";
  }

  const modelsByProv = {};
  if (s.modelsByProvider && typeof s.modelsByProvider === "object") {
    Object.keys(PROVIDERS).forEach((p) => {
      if (typeof s.modelsByProvider[p] === "string") {
        modelsByProv[p] = s.modelsByProvider[p].trim();
      }
    });
  }
  if (typeof s.model === "string" && s.model.trim() && modelsByProv[s.provider] === undefined) {
    modelsByProv[s.provider] = s.model.trim();
  }
  s.modelsByProvider = modelsByProv;
  s.model = modelsByProv[s.provider] !== undefined ? modelsByProv[s.provider] : (typeof s.model === "string" ? s.model.trim() : "");

  // مهاجرت مدل‌های بازنشستهٔ Google Gemini (سری ۱.x و ۲.x)
  if (s.provider === "gemini" && s.model && !isAllowedModel("gemini", s.model)) {
    s.model = PROVIDERS.gemini.models[0];
    s.modelsByProvider.gemini = s.model;
  }

  if (typeof s.baseUrl !== "string" || !s.baseUrl.trim()) {
    s.baseUrl = DEFAULTS.baseUrl;
  } else {
    s.baseUrl = s.baseUrl.trim();
  }
  if (!LANG_NAMES[s.targetLang]) s.targetLang = "fa";
  if (!STYLE_RULES[s.style]) s.style = "poetic";

  const allowedFonts = new Set(["spotify", "vazirmatn", "noto", "system", "custom"]);
  if (!allowedFonts.has(s.translationFont)) s.translationFont = "spotify";
  s.translationFontCustom = typeof s.translationFontCustom === "string" ? s.translationFontCustom.trim().slice(0, 120) : "";
  const pctRaw = Number(s.translationSizePercent);
  s.translationSizePercent = isNaN(pctRaw) ? DEFAULTS.translationSizePercent : Math.max(30, Math.min(150, Math.round(pctRaw)));
  const allowedColorModes = new Set(["custom", "auto", "contrast"]);
  s.translationColorMode = allowedColorModes.has(s.translationColorMode) ? s.translationColorMode : "custom";
  const satRaw = Number(s.translationContrastSaturation);
  s.translationContrastSaturation = (s.translationContrastSaturation === undefined || s.translationContrastSaturation === null || s.translationContrastSaturation === "" || isNaN(satRaw))
    ? DEFAULTS.translationContrastSaturation
    : Math.max(0, Math.min(150, Math.round(satRaw)));
  s.translationColor = (typeof s.translationColor === "string" && /^#[0-9a-f]{6}$/i.test(s.translationColor.trim()))
    ? s.translationColor.trim().toLowerCase()
    : DEFAULTS.translationColor;
  s.translationOpacity = isNaN(Number(s.translationOpacity)) ? 85 : Math.max(40, Math.min(100, Math.round(Number(s.translationOpacity))));

  s.cacheEnabled = s.cacheEnabled !== false;
  s.cacheMaxKB = Math.max(64, Math.min(512000, parseInt(s.cacheMaxKB, 10) || DEFAULTS.cacheMaxKB));
  s.lrclibEnabled = s.lrclibEnabled !== false;
  s.neteaseEnabled = s.neteaseEnabled !== false;
  s.kugouEnabled = s.kugouEnabled !== false;
  s.lyricsOvhEnabled = s.lyricsOvhEnabled !== false;

  s.minIntervalMs = (typeof s.minIntervalMs === "number" && s.minIntervalMs >= 0) ? s.minIntervalMs : DEFAULTS.minIntervalMs;
  s.backoffMs = (typeof s.backoffMs === "number" && s.backoffMs >= 0) ? s.backoffMs : DEFAULTS.backoffMs;
  s.retryAfterCapMs = (typeof s.retryAfterCapMs === "number" && s.retryAfterCapMs > 0) ? s.retryAfterCapMs : DEFAULTS.retryAfterCapMs;
  s.fetchTimeoutMs = (typeof s.fetchTimeoutMs === "number" && s.fetchTimeoutMs >= 5000) ? s.fetchTimeoutMs : DEFAULTS.fetchTimeoutMs;
  s.deadlineMs = (typeof s.deadlineMs === "number" && s.deadlineMs >= 10000) ? s.deadlineMs : DEFAULTS.deadlineMs;
  return s;
}

function pickOnlyPublicFields(s) {
  const out = {};
  PUBLIC_SETTING_KEYS.forEach((k) => {
    if (s[k] !== undefined) out[k] = s[k];
  });
  return out;
}

async function ensureSecretsMigrated() {
  if (migratePromise) return migratePromise;
  migratePromise = (async () => {
    const got = await storageGet(["settings", SECRETS_KEY]);
    const rawSettings = (got && got.settings) || null;
    const rawSecrets = (got && got[SECRETS_KEY]) || null;

    const legacyHasKeys = !!(rawSettings && (
      (typeof rawSettings.apiKey === "string" && rawSettings.apiKey.trim()) ||
      (rawSettings.apiKeys && typeof rawSettings.apiKeys === "object" && Object.keys(rawSettings.apiKeys).length)
    ));

    if (!legacyHasKeys) return;

    // ادغام ایمن کلیدهای قدیمی با کلیدهای فعلی (بدون ازدست‌دادن هیچ کلیدی)
    const mergedKeys = sanitizeApiKeysMap(rawSecrets && rawSecrets.apiKeys);
    if (rawSettings.apiKeys && typeof rawSettings.apiKeys === "object") {
      Object.keys(PROVIDERS).forEach((p) => {
        if (!mergedKeys[p] && typeof rawSettings.apiKeys[p] === "string" && rawSettings.apiKeys[p].trim()) {
          mergedKeys[p] = rawSettings.apiKeys[p].trim();
        }
      });
    }
    const legacyProv = PROVIDERS[rawSettings.provider] ? rawSettings.provider : "gemini";
    if (!mergedKeys[legacyProv] && typeof rawSettings.apiKey === "string" && rawSettings.apiKey.trim()) {
      mergedKeys[legacyProv] = rawSettings.apiKey.trim();
    }

    // ابتدا در فضای مجزای کلیدها ذخیره کن و فقط پس از موفقیت از settings حذف کن
    await storageSet({ [SECRETS_KEY]: { apiKeys: mergedKeys } });

    const cleanPublic = Object.assign({}, rawSettings);
    delete cleanPublic.apiKey;
    delete cleanPublic.apiKeys;
    if (!PROVIDERS[cleanPublic.provider]) {
      cleanPublic.provider = mergedKeys.gemini ? "gemini" : (mergedKeys.groq ? "groq" : (mergedKeys.custom ? "custom" : "gemini"));
    }
    await storageSet({ settings: sanitizePublicSettings(cleanPublic) });
  })().finally(() => {
    migratePromise = null;
  });
  return migratePromise;
}

async function getApiKeysMap() {
  await ensureSecretsMigrated();
  const got = await storageGet(SECRETS_KEY);
  return sanitizeApiKeysMap(got && got[SECRETS_KEY] && got[SECRETS_KEY].apiKeys);
}

async function getPublicSettings() {
  await ensureSecretsMigrated();
  const got = await storageGet(["settings", SECRETS_KEY]);
  const pub = sanitizePublicSettings((got && got.settings) || {});
  const keys = sanitizeApiKeysMap(got && got[SECRETS_KEY] && got[SECRETS_KEY].apiKeys);
  const hasApiKeys = {};
  Object.keys(PROVIDERS).forEach((p) => {
    hasApiKeys[p] = !!keys[p];
  });
  const provMeta = PROVIDERS[pub.provider] || PROVIDERS.gemini;
  const out = pickOnlyPublicFields(pub);
  out.hasApiKeys = hasApiKeys;
  out.hasApiKey = provMeta.requiresKey === false ? true : !!keys[pub.provider];
  return out;
}

async function getPrivateSettings() {
  await ensureSecretsMigrated();
  const got = await storageGet(["settings", SECRETS_KEY]);
  const pub = sanitizePublicSettings((got && got.settings) || {});
  const keys = sanitizeApiKeysMap(got && got[SECRETS_KEY] && got[SECRETS_KEY].apiKeys);
  pub.apiKeys = keys;
  pub.apiKey = keys[pub.provider] || "";
  return pub;
}

// سازگاری داخلی و تست‌ها
const normalizeSettings = (raw) => {
  const pub = sanitizePublicSettings(raw);
  const keys = sanitizeApiKeysMap(raw && raw.apiKeys);
  if (raw && typeof raw.apiKey === "string" && raw.apiKey.trim() && !keys[pub.provider]) {
    keys[pub.provider] = raw.apiKey.trim();
  }
  pub.apiKeys = keys;
  pub.apiKey = keys[pub.provider] || "";
  return pub;
};

async function getSettings() {
  return getPrivateSettings();
}

async function saveSettings(patch, opts) {
  const o = opts || {};
  const allowSecrets = o.allowSecrets !== false;
  const incoming = patch && typeof patch === "object" ? patch : {};

  await ensureSecretsMigrated();
  const got = await storageGet(["settings", SECRETS_KEY]);
  const curPub = sanitizePublicSettings((got && got.settings) || {});
  const curKeys = sanitizeApiKeysMap(got && got[SECRETS_KEY] && got[SECRETS_KEY].apiKeys);

  const mergedPubInput = Object.assign({}, curPub);
  PUBLIC_SETTING_KEYS.forEach((k) => {
    if (incoming[k] !== undefined) mergedPubInput[k] = incoming[k];
  });

  if (incoming.model !== undefined && incoming.modelsByProvider === undefined) {
    const nextProv = PROVIDERS[mergedPubInput.provider] ? mergedPubInput.provider : "gemini";
    mergedPubInput.modelsByProvider = Object.assign({}, curPub.modelsByProvider || {});
    mergedPubInput.modelsByProvider[nextProv] = String(incoming.model || "").trim();
  }

  // اگر کاربر آدرس سرور محلی custom را ذخیره می‌کند، اعتبارسنجی شود
  if (incoming.baseUrl !== undefined && mergedPubInput.provider === "custom") {
    mergedPubInput.baseUrl = validateCustomBaseUrl(incoming.baseUrl);
  }

  const nextPub = sanitizePublicSettings(mergedPubInput);
  const nextKeys = Object.assign({}, curKeys);

  if (allowSecrets) {
    if (incoming.apiKeys && typeof incoming.apiKeys === "object") {
      Object.keys(PROVIDERS).forEach((p) => {
        if (incoming.apiKeys[p] !== undefined) {
          const val = String(incoming.apiKeys[p] || "").trim();
          if (val) nextKeys[p] = val;
          else delete nextKeys[p];
        }
      });
    } else if (incoming.apiKey !== undefined) {
      const val = String(incoming.apiKey || "").trim();
      if (val) nextKeys[nextPub.provider] = val;
      else delete nextKeys[nextPub.provider];
    }
    await storageSet({
      settings: nextPub,
      [SECRETS_KEY]: { apiKeys: nextKeys }
    });
  } else {
    await storageSet({ settings: nextPub });
  }

  return allowSecrets ? getPrivateSettings() : getPublicSettings();
}

async function saveEnabledOnly(enabledVal) {
  if (typeof enabledVal !== "boolean") throw new Error("forbidden: مقدار enabled نامعتبر است");
  return saveSettings({ enabled: enabledVal }, { allowSecrets: false });
}

async function clearAllApiKeys() {
  await storageRemove(SECRETS_KEY);
  await storageRemove(MODEL_CACHE_KEY);
  return getPrivateSettings();
}

/* ---------------- کش LRU ---------------- */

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
    storageSet({ [CACHE_KEY]: all }).catch(() => {}); // خطای لمس LRU خواندن موفق را نمی‌شکند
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

function parseTranslation(raw, expected, inputLines) {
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
  if (lines.length !== expected) return { ok: false, reason: "count:" + lines.length };

  for (let i = 0; i < lines.length; i++) {
    if (typeof lines[i] !== "string") {
      return { ok: false, reason: "non-string:" + i };
    }
    if (Array.isArray(inputLines) && i < inputLines.length) {
      const src = String(inputLines[i] || "");
      const srcTrim = src.trim();
      const dst = lines[i];
      // خط خالی باید خالی بماند؛ خط دارای محتوا نباید کاملاً حذف شود
      if (!srcTrim && dst.trim().length > 0) {
        return { ok: false, reason: "empty-mismatch:" + i };
      }
      if (srcTrim && !dst.trim()) {
        return { ok: false, reason: "dropped-line:" + i };
      }
      // نشانه‌های صرفاً موسیقی/علائم مجاز باید دقیقاً با همان محتوای اصلی برگردانده شوند
      if (srcTrim && /^[♪♫♬♩♭♮♯🎵🎶~\-–—*.°•·…!?:;,/\\()[\]{}"'|\s]+$/.test(srcTrim) && dst !== src) {
        return { ok: false, reason: "marker-mismatch:" + i };
      }
    }
  }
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

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const secs = Number(String(headerVal).trim());
  if (!isNaN(secs) && secs > 0) return Math.round(secs * 1000);
  const dt = Date.parse(String(headerVal).trim());
  if (!isNaN(dt)) {
    const diff = dt - Date.now();
    return diff > 0 ? diff : 0;
  }
  return 0;
}

function parseDurationToMs(raw) {
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === "number") {
    return (!isNaN(raw) && raw > 0) ? Math.round(raw * 1000) : 0;
  }
  if (typeof raw === "object") {
    const sec = Number(raw.seconds || 0);
    const nanos = Number(raw.nanos || 0);
    const total = (isNaN(sec) ? 0 : sec * 1000) + (isNaN(nanos) ? 0 : nanos / 1e6);
    return total > 0 ? Math.round(total) : 0;
  }
  const s = String(raw).trim();
  if (!s) return 0;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    return Math.round(parseFloat(s) * 1000);
  }
  let total = 0;
  let matched = false;
  const re = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    matched = true;
    const val = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === "ms") total += val;
    else if (unit === "s") total += val * 1000;
    else if (unit === "m") total += val * 60000;
    else if (unit === "h") total += val * 3600000;
  }
  return matched && total > 0 ? Math.round(total) : 0;
}

function extractGeminiRetryDelayMs(errBodyText) {
  if (!errBodyText || typeof errBodyText !== "string") return 0;
  let parsed;
  try { parsed = JSON.parse(errBodyText); } catch (e) { return 0; }
  const rootList = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of rootList) {
    if (!item || typeof item !== "object") continue;
    const errObj = item.error && typeof item.error === "object" ? item.error : item;
    if (errObj.retryDelay !== undefined) {
      const ms = parseDurationToMs(errObj.retryDelay);
      if (ms > 0) return ms;
    }
    if (Array.isArray(errObj.details)) {
      for (const detail of errObj.details) {
        if (detail && typeof detail === "object" && detail.retryDelay !== undefined) {
          const ms = parseDurationToMs(detail.retryDelay);
          if (ms > 0) return ms;
        }
      }
    }
  }
  return 0;
}

function extractRetryDelayMs(resHeaders, errBodyText, providerId) {
  const headerVal = resHeaders && typeof resHeaders.get === "function" ? resHeaders.get("retry-after") : null;
  const headerMs = parseRetryAfterMs(headerVal);
  if (headerMs > 0) return headerMs;
  if (providerId === "gemini") {
    return extractGeminiRetryDelayMs(errBodyText);
  }
  return 0;
}

function computeBackoffWithJitter(baseMs, retryIndex, capMs) {
  const base = Math.max(0, typeof baseMs === "number" ? baseMs : DEFAULTS.backoffMs);
  const cap = Math.max(base, typeof capMs === "number" ? capMs : DEFAULTS.retryAfterCapMs);
  const exp = base * Math.pow(2, Math.max(0, retryIndex || 0));
  const jitter = 0.75 + Math.random() * 0.5; // ۰.۷۵ تا ۱.۲۵ برابر برای جلوگیری از هجوم هم‌زمان
  return Math.min(cap, Math.round(exp * jitter));
}

function isRetryableHttpError(status) {
  return status === 429 || RETRYABLE_5XX_HTTP.has(status) || (status >= 500 && status <= 599);
}

/* یک تلاش واقعی fetch با بودجهٔ مشترک (بدون حلقهٔ Retry تودرتو).
 * خطاهای قابل Retry با پرچم retryable برگردانده می‌شوند تا حلقه‌ٔ واحدِ ارکستراسیون
 * تصمیم بگیرد آیا سقف ۳ درخواست و Deadline اجازهٔ تکرار می‌دهند یا خیر. */
async function callProviderOnce(settings, messages, opts) {
  const o = opts || {};
  const prov = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  const base = settings.provider === "custom"
    ? validateCustomBaseUrl(settings.baseUrl)
    : (prov.base || "").replace(/\/+$/, "");
  if (!base) throw new Error("baseUrl-invalid");
  if (prov.requiresKey !== false && !settings.apiKey) throw new Error("no-key");

  if (o.signal && o.signal.aborted) {
    throw new Error(getSignalAbortReason(o.signal, o.getAbortReason, o.deadlineAt));
  }

  const fetchTimeout = (typeof settings.fetchTimeoutMs === "number" && settings.fetchTimeoutMs > 0) ? settings.fetchTimeoutMs : DEFAULTS.fetchTimeoutMs;
  const deadlineAt = (typeof o.deadlineAt === "number" && o.deadlineAt > 0)
    ? o.deadlineAt
    : (Date.now() + ((typeof settings.deadlineMs === "number" && settings.deadlineMs > 0) ? settings.deadlineMs : DEFAULTS.deadlineMs));

  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) throw new Error("deadline-exceeded");

  const url = base + "/chat/completions";
  const model = settings.model || (prov.models[0] || "");
  if (!model) throw new Error("http-404: مدل مشخص نشده");
  const body = {
    model,
    messages,
    temperature: 0.35,
    max_tokens: o.maxTokens || 3000
  };
  const headers = { "Content-Type": "application/json" };
  if (settings.apiKey) {
    headers["Authorization"] = "Bearer " + settings.apiKey;
  }

  const cappedByDeadline = remaining <= fetchTimeout;
  const attemptTimeout = Math.max(1, Math.min(fetchTimeout, remaining));
  const ctl = new AbortController();
  let reqTimedOut = false;
  const timer = setTimeout(() => { reqTimedOut = true; ctl.abort(); }, attemptTimeout);
  const onExtAbort = () => ctl.abort();
  if (o.signal) o.signal.addEventListener("abort", onExtAbort, { once: true });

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
      if (!content) {
        const err = new Error("bad-response: پاسخ خالی");
        err.retryKind = "invalid-response";
        err.retryable = true;
        throw err;
      }
      return { ok: true, content, model };
    }

    const errRaw = await res.text().catch(() => "");
    const safeDetail = redactSecrets(errRaw.slice(0, 220), [settings.apiKey]);
    const err = new Error("http-" + res.status + (safeDetail ? ": " + safeDetail : ""));
    err.httpStatus = res.status;

    if (NON_RETRYABLE_HTTP.has(res.status)) {
      err.retryable = false;
      throw err;
    }
    if (isRetryableHttpError(res.status)) {
      err.retryable = true;
      err.retryKind = res.status === 429 ? "rate-limit" : "transient-http";
      err.suggestedWaitMs = extractRetryDelayMs(res.headers, errRaw, settings.provider);
      throw err;
    }
    err.retryable = false;
    throw err;
  } catch (e) {
    if (e && e.name === "AbortError") {
      if (o.signal && o.signal.aborted) {
        throw new Error(getSignalAbortReason(o.signal, o.getAbortReason, deadlineAt));
      }
      if (reqTimedOut) {
        if (cappedByDeadline || Date.now() >= deadlineAt) {
          throw new Error("deadline-exceeded");
        }
        const err = new Error("request-timeout");
        err.retryable = true;
        err.retryKind = "request-timeout";
        throw err;
      }
      throw new Error(getSignalAbortReason(o.signal, o.getAbortReason, deadlineAt));
    }
    if (e && typeof e.retryable === "boolean") throw e;
    const em = String((e && e.message) || e);
    if (/^(canceled-by-user|song-changed|deadline-exceeded|canceled|baseUrl-invalid|no-key|http-)/.test(em)) {
      throw e;
    }
    const err = new Error(redactSecrets(em, [settings.apiKey]));
    err.retryable = true;
    err.retryKind = "network";
    throw err;
  } finally {
    if (o.signal) o.signal.removeEventListener("abort", onExtAbort);
    clearTimeout(timer);
  }
}

/* حلقهٔ واحد Retry با بودجهٔ مشترک (حداکثر ۳ درخواست شامل اولیه، حداکثر ۱ تلاش مجدد پس از timeout،
 * و پشتیبانی کامل از Retry-After / retryDelay در Gemini، Backoff+Jitter و لغو دقیق). */
async function callProvider(settings, messages, opts) {
  const o = opts || {};
  const backoff = (typeof settings.backoffMs === "number" && settings.backoffMs >= 0) ? settings.backoffMs : DEFAULTS.backoffMs;
  const raCap = (typeof settings.retryAfterCapMs === "number" && settings.retryAfterCapMs > 0) ? settings.retryAfterCapMs : DEFAULTS.retryAfterCapMs;
  const deadlineAt = (typeof o.deadlineAt === "number" && o.deadlineAt > 0)
    ? o.deadlineAt
    : (Date.now() + ((typeof settings.deadlineMs === "number" && settings.deadlineMs > 0) ? settings.deadlineMs : DEFAULTS.deadlineMs));
  const budget = o.budget || { used: 0, max: MAX_REQUESTS_PER_CHUNK, timeoutRetries: 0, retryIdx: 0 };

  let lastErr = null;
  while (budget.used < budget.max) {
    if (o.signal && o.signal.aborted) {
      throw new Error(getSignalAbortReason(o.signal, o.getAbortReason, deadlineAt));
    }
    if (Date.now() >= deadlineAt) {
      throw new Error("deadline-exceeded");
    }
    budget.used++;
    try {
      return await callProviderOnce(settings, messages, Object.assign({}, o, { deadlineAt }));
    } catch (e) {
      lastErr = e;
      const code = String((e && e.message) || e).split(":")[0].trim();
      if (code === "canceled-by-user" || code === "song-changed" || code === "deadline-exceeded" || code === "canceled") {
        throw e;
      }
      if (!e || !e.retryable || budget.used >= budget.max) {
        throw e;
      }
      if (e.retryKind === "request-timeout") {
        if (budget.timeoutRetries >= MAX_REQUEST_TIMEOUT_RETRIES) {
          throw e;
        }
        budget.timeoutRetries++;
      }
      const suggested = (typeof e.suggestedWaitMs === "number" && e.suggestedWaitMs > 0) ? e.suggestedWaitMs : 0;
      const curRetryIdx = budget.retryIdx || 0;
      let waitMs;
      if (e.httpStatus === 429) {
        // برای ۴۲۹ فقط اگر Retry-After/retryDelay معتبر، ≤ سقف ۱۵ ثانیه و داخل Deadline باقی‌مانده باشد Retry می‌شود
        if (suggested <= 0 || suggested > raCap) {
          throw e;
        }
        waitMs = suggested;
        if (Date.now() + waitMs >= deadlineAt) {
          throw e;
        }
      } else {
        // خطاهای موقت ۵xx، شبکه، Timeout و پاسخ نامعتبر (جدا از سیاست ۴۲۹)
        waitMs = suggested > 0 ? Math.min(suggested, raCap) : computeBackoffWithJitter(backoff, curRetryIdx, raCap);
        if (Date.now() + waitMs >= deadlineAt) {
          throw new Error("deadline-exceeded");
        }
      }
      budget.retryIdx = curRetryIdx + 1;
      await sleepAbortable(waitMs, o.signal, o.getAbortReason, deadlineAt);
    }
  }
  throw lastErr || new Error("bad-response");
}

/* ---------------- صف نرخ و درخواست‌های هم‌زمان ---------------- */

let rateChain = Promise.resolve();
let lastCallAt = 0;
async function rateGate(minIntervalMs, signal, getAbortReason, deadlineAt) {
  const gap = (typeof minIntervalMs === "number" && minIntervalMs >= 0) ? minIntervalMs : 900;
  if (signal && signal.aborted) {
    throw new Error(getSignalAbortReason(signal, getAbortReason, deadlineAt));
  }
  if (typeof deadlineAt === "number" && deadlineAt > 0 && Date.now() >= deadlineAt) {
    throw new Error("deadline-exceeded");
  }
  let releaseNext;
  const prev = rateChain;
  rateChain = new Promise((r) => { releaseNext = r; });
  try {
    await prev;
    if (signal && signal.aborted) {
      throw new Error(getSignalAbortReason(signal, getAbortReason, deadlineAt));
    }
    if (typeof deadlineAt === "number" && deadlineAt > 0 && Date.now() >= deadlineAt) {
      throw new Error("deadline-exceeded");
    }
    const wait = Math.max(0, lastCallAt + gap - Date.now());
    if (wait > 0) {
      await sleepAbortable(wait, signal, getAbortReason, deadlineAt);
    }
    if (signal && signal.aborted) {
      throw new Error(getSignalAbortReason(signal, getAbortReason, deadlineAt));
    }
    if (typeof deadlineAt === "number" && deadlineAt > 0 && Date.now() >= deadlineAt) {
      throw new Error("deadline-exceeded");
    }
    lastCallAt = Date.now();
  } finally {
    releaseNext();
  }
}

/* ---------------- ارکستراسیون ترجمهٔ یک آهنگ ---------------- */

const inflight = new Map(); // key -> { promise, ctl, song, abortReason, abortWith }

const CHUNK_SIZE = 40;

function songSig(song) {
  return (song.trackId || "") + "\u00a7" + (song.title || "") + "\u00a7" + (song.artist || "");
}

function buildCacheKey(song, settings, activeModel) {
  const provId = (settings && settings.provider) || "gemini";
  const style = (settings && settings.style) || "poetic";
  const lang = (settings && settings.targetLang) || "fa";
  return songKey(song) + ":pv=" + PROMPT_VERSION + ":" + provId + ":" + activeModel + ":" + style + ":" + lang;
}

/* لغو درخواست‌های در جریانِ یک آهنگ با علت صریح (song-changed یا canceled-by-user)
 * تا سهمیهٔ پرووایدر روی آهنگی که دیگر گوش نمی‌دهیم هدر نرود. */
function abortSong(song, reason) {
  const sig = songSig(song);
  const cleanReason = normalizeAbortReason(reason, "song-changed");
  let n = 0;
  inflight.forEach((entry) => {
    if (songSig(entry.song) === sig) {
      entry.abortWith(cleanReason);
      n++;
    }
  });
  return n;
}

async function translateTrack(song, lines, opts) {
  const force = !!(opts && opts.force);
  const settings = await getSettings();
  const prov = PROVIDERS[settings.provider] || PROVIDERS.gemini;
  const activeModel = settings.model || (prov.models[0] || "");
  const key = buildCacheKey(song, settings, activeModel);
  if (!force) {
    const cached = await cacheGet(key, settings);
    if (cached) return { fromCache: true, lines: cached };
  }
  const existing = inflight.get(key);
  if (existing) {
    if (!force) return existing.promise;
    existing.abortWith("canceled-by-user");
  }

  const ctl = new AbortController();
  let abortReason = null;
  const abortWith = (reason) => {
    if (!abortReason) abortReason = normalizeAbortReason(reason, "canceled");
    if (!ctl.signal.aborted) {
      try { ctl.abort(abortReason); } catch (e) { ctl.abort(); }
    }
  };
  const getAbortReason = () => abortReason;

  const deadlineMs = (typeof settings.deadlineMs === "number" && settings.deadlineMs > 0) ? settings.deadlineMs : DEFAULTS.deadlineMs;
  const backoff = (typeof settings.backoffMs === "number" && settings.backoffMs >= 0) ? settings.backoffMs : DEFAULTS.backoffMs;
  const raCap = (typeof settings.retryAfterCapMs === "number" && settings.retryAfterCapMs > 0) ? settings.retryAfterCapMs : DEFAULTS.retryAfterCapMs;
  const deadlineAt = Date.now() + deadlineMs;
  const deadlineTimer = setTimeout(() => abortWith("deadline-exceeded"), deadlineMs);

  const p = (async () => {
    const parts = [];
    for (let i = 0; i < lines.length; i += CHUNK_SIZE) parts.push(lines.slice(i, i + CHUNK_SIZE));
    const out = [];
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      const partSong = Object.assign({}, song, { part: parts.length > 1 ? (pi + 1) + "/" + parts.length : "1/1" });
      // بودجهٔ مشترک برای خطاهای شبکه/HTTP/Timeout و پاسخ نامعتبر مدل (حداکثر ۳ درخواست واقعی در هر بخش)
      const budget = { used: 0, max: MAX_REQUESTS_PER_CHUNK, timeoutRetries: 0, retryIdx: 0 };
      let parsed = null;
      let lastParseErr = null;

      while (budget.used < budget.max) {
        if (ctl.signal.aborted) throw new Error(getSignalAbortReason(ctl.signal, getAbortReason, deadlineAt));
        if (Date.now() >= deadlineAt) throw new Error("deadline-exceeded");

        const reminder = !lastParseErr ? null :
          "Your previous reply was invalid (" + (lastParseErr.reason || "parse error") + "). " +
          "Now reply with a raw JSON object only: {\"lines\":[...]} containing exactly " + part.length + " strings, one per input line, same order. No fences, no commentary.";

        await rateGate(settings.minIntervalMs, ctl.signal, getAbortReason, deadlineAt);
        const msgs = buildMessages(partSong, part, settings, { reminder });

        const r = await callProvider(settings, msgs, {
          maxTokens: Math.max(2500, part.length * 80),
          signal: ctl.signal,
          getAbortReason,
          deadlineAt,
          budget
        });

        parsed = parseTranslation(r.content, part.length, part);
        if (parsed.ok) break;
        lastParseErr = parsed;

        if (budget.used >= budget.max) break;
        const curRetryIdx = budget.retryIdx || 0;
        const waitMs = computeBackoffWithJitter(backoff, curRetryIdx, raCap);
        budget.retryIdx = curRetryIdx + 1;
        if (Date.now() + waitMs >= deadlineAt) {
          throw new Error("deadline-exceeded");
        }
        await sleepAbortable(waitMs, ctl.signal, getAbortReason, deadlineAt);
      }

      if (!parsed || !parsed.ok) {
        throw new Error("bad-response: " + (lastParseErr && lastParseErr.reason ? lastParseErr.reason : (parsed && parsed.reason ? parsed.reason : "unknown")));
      }
      out.push.apply(out, parsed.lines);
    }
    if (out.length !== lines.length || out.some((x) => typeof x !== "string")) {
      throw new Error("bad-response: final-count-mismatch");
    }
    await cacheSet(key, out, settings);
    return { fromCache: false, lines: out };
  })().finally(() => {
    clearTimeout(deadlineTimer);
    const cur = inflight.get(key);
    if (cur && cur.promise === p) inflight.delete(key);
  });

  inflight.set(key, { promise: p, ctl, song, get abortReason() { return abortReason; }, abortWith });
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

const EXCLUDED_MODEL_RE = /(tts|whisper|orpheus|audio|voice|speech|transcrib|imagen|image|-img\b|veo|video|sora|omni|embed|rerank|bge|guard|safeguard|moderation|safety|shield|robotics|computer-use|antigravity|deep-research|research|decision|codex|coding|\bcode-|codegemma|starcoder|aqa|text-bison|chat-bison|learnlm|nano-banana|lyria|music|native-audio|dialog|realtime|(?:^|-)live(?:-|$)|tuning|deprecated|customtools|compound)/i;
const EXCLUDED_GEMINI_DESC_RE = /(text-to-speech|speech generation|image generation|video generation|audio generation|embedding|robotics|computer use|deep research|decision model|live audio|bidi)/i;

function isAllowedModel(providerId, id, meta) {
  const clean = String(id || "").trim();
  if (!clean) return false;
  if (EXCLUDED_MODEL_RE.test(clean)) return false;
  const low = clean.toLowerCase();

  if (providerId === "gemini") {
    if (!low.startsWith("gemini-")) return false;
    // حذف نسل‌های قدیمی/بازنشسته (1.x و 2.x از جمله 2.5)
    if (/^gemini-(?:1|2)(?:\.|-|$)/.test(low)) return false;
    // حذف سری Pro (پولی)
    if (/(?:^|-)pro(?:-|$)/.test(low)) return false;
    // حذف کدنام‌های غیرمتنی/کدنویسی/ایجنتی (neon, hydrogen, carbon, helium, argon, silicon)
    if (/(?:^|-)(?:neon|hydrogen|carbon|helium|argon|silicon)(?:-|$)/.test(low)) return false;
    // حذف مدل‌های 3.6 / 3.7 / 3.8 که در تست واقعی در سقف ۳۰ ثانیه پاسخ ندادند
    if (/^gemini-3\.[678](?:-|$)/.test(low)) return false;
    // حذف مدل‌های تخصصی/تاریخ‌دار تکراری
    if (/(?:-\d{3}$|-\d{2}-\d{2}$|vision)/.test(low)) return false;
    // اگر متادیتای رسمی API گوگل موجود بود، از آن هم برای فیلتر دقیق استفاده کن
    if (meta && typeof meta === "object") {
      if (Array.isArray(meta.supportedGenerationMethods) && !meta.supportedGenerationMethods.includes("generateContent")) {
        return false;
      }
      if (typeof meta.description === "string" && EXCLUDED_GEMINI_DESC_RE.test(meta.description)) {
        return false;
      }
    }
    return true;
  }

  if (providerId === "groq") {
    if (/(vision|tool-use|allam|distil-|playai)/.test(low)) return false;
    return true;
  }

  if (providerId === "custom") {
    return true;
  }

  return false;
}

function modelRank(providerId, id) {
  const low = id.toLowerCase();
  if (providerId === "gemini") {
    if (low === "gemini-flash-lite-latest") return 0;
    if (low === "gemini-flash-latest") return 1;
    if (low === "gemini-3.5-flash-lite") return 2;
    if (low === "gemini-3.5-flash") return 3;
    if (low === "gemini-3-flash-preview") return 4;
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

function filterUsableModels(providerId, entries) {
  const seen = new Set();
  const out = [];
  (entries || []).forEach((item) => {
    const isObj = item && typeof item === "object";
    const rawId = isObj ? (item.id || item.name || "") : item;
    const clean = (providerId === "gemini" ? String(rawId || "").replace(/^models\//i, "") : String(rawId || "")).trim();
    if (!clean || seen.has(clean)) return;
    if (providerId !== "custom" && !isAllowedModel(providerId, clean, isObj ? item : null)) return;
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
  const settings = await getPrivateSettings();
  const providerId = o.provider && PROVIDERS[o.provider] ? o.provider : settings.provider;
  const prov = PROVIDERS[providerId] || PROVIDERS.gemini;
  const apiKey = (o.apiKey !== undefined ? String(o.apiKey) : ((settings.apiKeys && settings.apiKeys[providerId]) || "")).trim();
  const base = providerId === "custom"
    ? validateCustomBaseUrl(o.baseUrl !== undefined ? o.baseUrl : settings.baseUrl)
    : (prov.base || "").replace(/\/+$/, "");
  if (!base) throw new Error("baseUrl-invalid");
  if (prov.requiresKey !== false && !apiKey) {
    return { models: filterUsableModels(providerId, prov.models), fromCache: false, live: false };
  }

  const cacheId = providerId === "custom" ? (providerId + ":" + hashStr(base)) : providerId;
  const keyHash = hashStr(apiKey || "no-key");
  const gotCache = await storageGet(MODEL_CACHE_KEY);
  const cacheObj = (gotCache && gotCache[MODEL_CACHE_KEY]) || {};
  const cached = cacheObj[cacheId];
  if (!o.force && cached && cached.keyHash === keyHash && Array.isArray(cached.models) && (Date.now() - (cached.t || 0)) < MODEL_CACHE_TTL_MS) {
    return { models: filterUsableModels(providerId, cached.models), fromCache: true, live: true, fetchedAt: cached.t };
  }

  let rawEntries = null;
  if (providerId === "gemini") {
    // ابتدا از endpoint بومی Gemini برای دریافت supportedGenerationMethods و description استفاده می‌کنیم (کلید فقط در هدر)
    try {
      const nativeRes = await fetchWithTimeout("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", 12000, {
        headers: { "x-goog-api-key": apiKey }
      });
      if (nativeRes.ok) {
        const nativeData = await nativeRes.json();
        rawEntries = nativeData.models || nativeData.data || [];
      } else if (nativeRes.status === 401 || nativeRes.status === 403) {
        throw new Error("http-" + nativeRes.status);
      }
    } catch (e) {
      if (e && /^http-(401|403)$/.test(String(e.message || ""))) throw e;
      rawEntries = null;
    }
  }

  if (!rawEntries) {
    const headers = apiKey ? { "Authorization": "Bearer " + apiKey } : {};
    const res = await fetchWithTimeout(base + "/models", 12000, { headers });
    if (!res.ok) throw new Error("http-" + res.status);
    const data = await res.json();
    rawEntries = (data.data || data.models || []);
  }

  const filtered = filterUsableModels(providerId, rawEntries);
  const finalList = filtered.length ? filtered : filterUsableModels(providerId, prov.models);

  const fetchedAt = Date.now();
  cacheObj[cacheId] = { keyHash, models: finalList, t: fetchedAt };
  let cacheError = "";
  try {
    await storageSet({ [MODEL_CACHE_KEY]: cacheObj });
  } catch (e) {
    const safeErr = redactSecrets(String((e && e.message) || e), [apiKey]);
    cacheError = safeErr;
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn("[Lyrify] model cache save failed:", safeErr);
    }
  }
  const result = { models: finalList, fromCache: false, live: true, fetchedAt };
  if (cacheError) result.cacheError = cacheError;
  return result;
}

async function warmupModelsOnce() {
  try {
    const settings = await getPrivateSettings();
    const keys = settings.apiKeys || {};
    const providersToWarm = ["gemini", "groq"].filter((p) => !!(keys[p] && String(keys[p]).trim()));
    for (const p of providersToWarm) {
      try {
        await fetchModels({ provider: p, apiKey: keys[p], force: false });
      } catch (e) { /* بی‌صدا در پس‌زمینه */ }
    }
  } catch (e) {}
}
warmupModelsOnce();

async function runTest() {
  const settings = await getPrivateSettings();
  const song = { trackId: "", title: "The Sound of Silence", artist: "Simon & Garfunkel", part: "1/1" };
  const lines = ["Hello darkness, my old friend", "I've come to talk with you again"];
  const msgs = buildMessages(song, lines, settings);
  const r = await callProvider(settings, msgs, { maxTokens: 1200 });
  const parsed = parseTranslation(r.content, lines.length, lines);
  if (!parsed.ok) throw new Error("bad-response (" + parsed.reason + ")");
  return parsed.lines;
}

async function extractCoverColor(imageUrl) {
  if (!isAllowedCoverUrl(imageUrl)) {
    throw new Error("cover-url-blocked");
  }
  if (coverColorMemCache.has(imageUrl)) {
    return coverColorMemCache.get(imageUrl);
  }
  try {
    const res = await fetchWithTimeout(imageUrl, 6000, { redirect: "manual" });
    if (!res.ok) return null;
    if (res.url && !isAllowedCoverUrl(res.url)) return null;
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

/* ---------------- اعتبارسنجی فرستنده و مسیریاب پیام‌ها ---------------- */

function classifySender(sender) {
  if (!sender || typeof sender !== "object") return "unknown";
  if (api.runtime && api.runtime.id && sender.id && sender.id !== api.runtime.id) {
    return "unknown";
  }
  const url = typeof sender.url === "string" ? sender.url : "";
  const optPrefix = (api.runtime && api.runtime.getURL) ? api.runtime.getURL("options/options.html") : "";
  const popPrefix = (api.runtime && api.runtime.getURL) ? api.runtime.getURL("popup/popup.html") : "";

  if (optPrefix && url.startsWith(optPrefix) && !sender.tab?.url?.startsWith("http")) {
    return "options";
  }
  if (optPrefix && url.startsWith(optPrefix)) {
    // options_ui با open_in_tab=true دارای tab است که آدرسش خود صفحهٔ داخلی افزونه است
    if (sender.tab && typeof sender.tab.url === "string" && sender.tab.url.startsWith(optPrefix)) {
      return "options";
    }
    if (!sender.tab) return "options";
  }
  if (popPrefix && url.startsWith(popPrefix)) {
    return "popup";
  }
  const tabUrl = (sender.tab && typeof sender.tab.url === "string") ? sender.tab.url : "";
  if (sender.tab && (url.startsWith("https://open.spotify.com/") || (!url && tabUrl.startsWith("https://open.spotify.com/")))) {
    return "content";
  }
  return "unknown";
}

const CONTENT_ALLOWED_SETTING_KEYS = new Set([
  "enabled", "model", "translationSizePercent", "translationColorMode"
]);

function validateContentSettingsPatch(patch) {
  const keys = Object.keys(patch || {});
  if (!keys.length) return { ok: false };
  const clean = {};
  for (const k of keys) {
    if (!CONTENT_ALLOWED_SETTING_KEYS.has(k)) return { ok: false };
    const v = patch[k];
    if (k === "enabled") {
      if (typeof v !== "boolean") return { ok: false };
      clean.enabled = v;
    } else if (k === "model") {
      if (typeof v !== "string") return { ok: false };
      const trimmed = v.trim();
      if (!trimmed || trimmed.length > 140 || !/^[a-zA-Z0-9._:/-]+$/.test(trimmed)) return { ok: false };
      clean.model = trimmed;
    } else if (k === "translationSizePercent") {
      const n = Number(v);
      if (!Number.isFinite(n)) return { ok: false };
      clean.translationSizePercent = Math.max(30, Math.min(150, Math.round(n)));
    } else if (k === "translationColorMode") {
      if (v !== "custom" && v !== "auto" && v !== "contrast") return { ok: false };
      clean.translationColorMode = v;
    }
  }
  return { ok: true, patch: clean };
}

const MESSAGE_PERMISSIONS = {
  translate: ["content"],
  abort: ["content"],
  extractCoverColor: ["content"],
  fetchExternalLyrics: ["content"],
  contentListModels: ["content"],
  openOptions: ["content"],
  getPublicSettings: ["content", "popup", "options"],
  settings: ["content", "popup", "options"],
  optionsGetSettings: ["options"],
  saveSettings: ["options", "popup", "content"],
  clearApiKeys: ["options"],
  providers: ["content", "popup", "options"],
  models: ["options"],
  test: ["options"],
  clearCache: ["options", "popup"],
  cacheStats: ["options", "popup"]
};

function validateTranslatePayload(msg) {
  if (!msg || typeof msg.song !== "object" || !msg.song) return false;
  if (!Array.isArray(msg.lines) || msg.lines.length < 1 || msg.lines.length > 400) return false;
  return msg.lines.every((l) => typeof l === "string" && l.length <= 1000);
}

async function handleRuntimeMessage(msg, sender) {
  if (!msg || typeof msg.type !== "string") {
    return { ok: false, error: ERR_FA["forbidden"], code: "invalid-message" };
  }
  const allowed = MESSAGE_PERMISSIONS[msg.type];
  if (!allowed) {
    return { ok: false, error: "درخواست ناشناخته", code: "unknown-message" };
  }
  const role = classifySender(sender);
  if (!allowed.includes(role)) {
    return { ok: false, error: ERR_FA["forbidden"], code: "forbidden" };
  }

  let knownSecrets = [];
  try {
    const kmap = await getApiKeysMap();
    knownSecrets = Object.values(kmap);
  } catch (e) {}

  try {
    switch (msg.type) {
      case "translate": {
        if (!validateTranslatePayload(msg)) {
          return { ok: false, error: "دادهٔ ترجمه نامعتبر است", code: "invalid-payload" };
        }
        const r = await translateTrack(msg.song, msg.lines, { force: !!msg.force });
        return { ok: true, fromCache: r.fromCache, lines: r.lines };
      }
      case "abort": {
        if (!msg.song || typeof msg.song !== "object") {
          return { ok: false, error: "دادهٔ لغو نامعتبر است", code: "invalid-payload" };
        }
        return { ok: true, aborted: abortSong(msg.song, msg.reason) };
      }
      case "extractCoverColor": {
        if (!isAllowedCoverUrl(msg.imageUrl)) {
          return { ok: false, error: ERR_FA["cover-url-blocked"], code: "cover-url-blocked" };
        }
        const res = await extractCoverColor(msg.imageUrl);
        return { ok: true, result: res };
      }
      case "getPublicSettings":
      case "settings":
        return { ok: true, settings: await getPublicSettings() };
      case "optionsGetSettings":
        return { ok: true, settings: await getPrivateSettings() };
      case "saveSettings": {
        const patch = msg.patch;
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
          return { ok: false, error: "تنظیمات نامعتبر است", code: "invalid-payload" };
        }
        if (role === "popup") {
          const keys = Object.keys(patch);
          if (keys.length !== 1 || keys[0] !== "enabled" || typeof patch.enabled !== "boolean") {
            return { ok: false, error: ERR_FA["forbidden"], code: "forbidden" };
          }
          return { ok: true, settings: await saveEnabledOnly(patch.enabled) };
        }
        if (role === "content") {
          const validated = validateContentSettingsPatch(patch);
          if (!validated.ok) {
            return { ok: false, error: ERR_FA["forbidden"], code: "forbidden" };
          }
          return { ok: true, settings: await saveSettings(validated.patch, { allowSecrets: false }) };
        }
        return { ok: true, settings: await saveSettings(patch, { allowSecrets: true }) };
      }
      case "clearApiKeys":
        return { ok: true, settings: await clearAllApiKeys() };
      case "providers":
        return { ok: true, providers: PROVIDERS };
      case "contentListModels": {
        const s = await getPrivateSettings();
        const prov = PROVIDERS[s.provider] || PROVIDERS.gemini;
        const activeModel = s.model || (prov.models[0] || "");
        let models = filterUsableModels(s.provider, prov.models);
        try {
          const mr = await fetchModels({
            provider: s.provider,
            apiKey: (s.apiKeys && s.apiKeys[s.provider]) || "",
            baseUrl: s.baseUrl,
            force: false
          });
          if (mr && Array.isArray(mr.models) && mr.models.length) {
            models = mr.models;
          }
        } catch (e) {
          // اگر دریافت زنده/کش ناموفق بود، فهرست امن پیش‌فرض همان پرووایدر برگردانده می‌شود
        }
        if (activeModel && !models.includes(activeModel)) {
          models = [activeModel].concat(models);
        }
        return { ok: true, provider: s.provider, activeModel, models };
      }
      case "openOptions": {
        if (api.runtime && typeof api.runtime.openOptionsPage === "function") {
          await Promise.resolve(api.runtime.openOptionsPage());
          return { ok: true };
        }
        return { ok: false, error: "باز کردن تنظیمات پشتیبانی نشد", code: "unsupported" };
      }
      case "models": {
        const mr = await fetchModels({ provider: msg.provider, apiKey: msg.apiKey, baseUrl: msg.baseUrl, force: !!msg.force });
        const resp = { ok: true, models: mr.models, fromCache: mr.fromCache, live: mr.live, fetchedAt: mr.fetchedAt };
        if (mr.cacheError) resp.cacheError = mr.cacheError;
        return resp;
      }
      case "fetchExternalLyrics": {
        if (!msg.song || typeof msg.song !== "object" || typeof msg.song.title !== "string") {
          return { ok: false, error: "اطلاعات آهنگ نامعتبر است", code: "invalid-payload" };
        }
        const settings = await getPublicSettings();
        const out = await fetchLyricsFromProviders(msg.song, settings);
        if (out && out.error) {
          return { ok: false, error: out.error };
        }
        return {
          ok: true,
          result: out ? out.result : null,
          notFound: !!(out && out.notFound),
          disabled: !!(out && out.disabled)
        };
      }
      case "test":
        return { ok: true, lines: await runTest() };
      case "clearCache":
        await storageRemove(CACHE_KEY);
        return { ok: true };
      case "cacheStats":
        return { ok: true, stats: await cacheStats() };
      default:
        return { ok: false, error: "درخواست ناشناخته", code: "unknown-message" };
    }
  } catch (e) {
    const safeMsg = faError(e, knownSecrets);
    const code = redactSecrets(String((e && e.message) || e), knownSecrets).split(":")[0].trim();
    return { ok: false, error: safeMsg, code };
  }
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleRuntimeMessage(msg, sender).then(sendResponse);
  return true; // پاسخ async
});

/* ---------------- خروجی برای تست‌ها (در مرورگر بی‌اثر است) ---------------- */

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    __test: {
      DEFAULTS, PROVIDERS, SECRETS_KEY, CACHE_KEY, MESSAGE_PERMISSIONS,
      PROMPT_VERSION, MAX_REQUESTS_PER_CHUNK, MAX_REQUEST_TIMEOUT_RETRIES,
      getSettings, getPublicSettings, getPrivateSettings, saveSettings, saveEnabledOnly, clearAllApiKeys,
      ensureSecretsMigrated, normalizeSettings, sanitizePublicSettings,
      faError, redactSecrets, isAllowedCoverUrl, validateCustomBaseUrl,
      classifySender, handleRuntimeMessage,
      cacheGet, cacheSet, cacheStats, cacheAll: () => storageGet(CACHE_KEY),
      songKey, buildCacheKey, hashStr, buildMessages, parseTranslation,
      callProvider, callProviderOnce, parseRetryAfterMs, parseDurationToMs,
      extractGeminiRetryDelayMs, extractRetryDelayMs, computeBackoffWithJitter,
      translateTrack, fetchModels, filterUsableModels, isAllowedModel,
      runTest, rateGate, abortSong, songSig, extractCoverColor
    }
  };
}
