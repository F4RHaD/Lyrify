/* ترانه‌یاب — منطق صفحهٔ تنظیمات */
"use strict";

const api = (typeof browser !== "undefined") ? browser : chrome;
const $ = (id) => document.getElementById(id);

const KEY_HINTS = {
  groq: "کلید رایگان از console.groq.com/keys (پلن رایگان کافی است)",
  openrouter: "کلید رایگان از openrouter.ai/settings/keys — مدل‌های پسوند :free رایگان‌اند",
  cerebras: "کلید رایگان از cloud.cerebras.ai (سهمیهٔ روزانهٔ رایگان)",
  gemini: "کلید رایگان از aistudio.google.com/apikey",
  deepseek: "کلید از platform.deepseek.com (ارزان، پلن رایگان ندارد)",
  mistral: "کلید از console.mistral.ai (پلن رایگان آزمایشی دارد)",
  together: "کلید از api.together.xyz (اعتبار اولیهٔ رایگان)",
  custom: "اگر سرورِ OpenAI-سازگار خودت کلید می‌خواهد، همین‌جا واردش کن"
};

/* نمونهٔ شکل کلید هر پرووایدر (برای placeholder) — فقط پیشوندهای شناخته‌شده */
const KEY_PLACEHOLDERS = {
  groq: "مثلاً gsk_...",
  openrouter: "مثلاً sk-or-v1-...",
  gemini: "مثلاً AIza...",
  deepseek: "مثلاً sk-..."
};

let PROVIDERS = {};
let settings = {};
let saveTimer = 0;
let currentProvider = ""; // برای ذخیرهٔ مقدار کادرها به نام پرووایدرِ قبل از تعویض

function sendMessage(msg) {
  try {
    const r = api.runtime.sendMessage(msg);
    return (r && typeof r.then === "function") ? r : Promise.resolve(r);
  } catch (e) { return Promise.reject(e); }
}

function debounceSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const patch = readForm();
    try {
      const r = await sendMessage({ type: "saveSettings", patch });
      if (r && r.ok) settings = r.settings;
    } catch (e) { /* ignore */ }
    const bar = $("saveBar");
    bar.classList.add("show");
    setTimeout(() => bar.classList.remove("show"), 1200);
  }, 600);
}

function readForm() {
  const styleEl = document.querySelector("input[name='style']:checked");
  const p = $("provider").value;
  const apiKey = $("apiKey").value.trim();
  const model = $("model").value.trim();
  /* قرارداد ذخیره: apiKeys و modelsByProvider نقشهٔ جداگانهٔ هر پرووایدرند
   * و apiKey/model همیشه آینهٔ پرووایدرِ انتخاب‌شده‌اند (background همان دو
   * فیلد آینه را می‌خواند، پس نیازی به تغییر آن نیست). */
  const apiKeys = Object.assign({}, (settings && settings.apiKeys) || {});
  apiKeys[p] = apiKey;
  const modelsByProvider = Object.assign({}, (settings && settings.modelsByProvider) || {});
  modelsByProvider[p] = model;
  return {
    provider: p,
    apiKey,
    apiKeys,
    model,
    modelsByProvider,
    baseUrl: $("baseUrl").value.trim(),
    targetLang: $("targetLang").value,
    style: styleEl ? styleEl.value : "poetic",
    cacheEnabled: $("cacheEnabled").checked,
    cacheMax: Math.max(20, Math.min(5000, parseInt($("cacheMax").value, 10) || 400)),
    lrclibEnabled: $("lrclibEnabled").checked,
    appleMusicEnabled: $("appleMusicEnabled").checked,
    youtubeMusicEnabled: $("youtubeMusicEnabled").checked
  };
}

function fillModelList(models) {
  const dl = $("modelList");
  dl.innerHTML = "";
  (models || []).forEach((m) => {
    const o = document.createElement("option");
    o.value = m;
    dl.appendChild(o);
  });
}

function applySettingsToForm() {
  if (!settings || !Object.keys(settings).length) return;
  /* مهاجرت از نسخهٔ قبل (کلید/مدل واحد سراسری): به پرووایدر فعلی منتسب شود */
  if (!settings.apiKeys) {
    settings.apiKeys = {};
    if (settings.apiKey) settings.apiKeys[settings.provider || "groq"] = settings.apiKey;
  }
  if (!settings.modelsByProvider) {
    settings.modelsByProvider = {};
    if (settings.model) settings.modelsByProvider[settings.provider || "groq"] = settings.model;
  }
  $("provider").value = settings.provider || "groq";
  $("baseUrl").value = settings.baseUrl || "";
  $("targetLang").value = settings.targetLang || "fa";
  const styleEl = document.querySelector("input[name='style'][value='" + (settings.style || "poetic") + "']");
  if (styleEl) styleEl.checked = true;
  $("cacheEnabled").checked = settings.cacheEnabled !== false;
  $("cacheMax").value = settings.cacheMax || 400;
  $("lrclibEnabled").checked = settings.lrclibEnabled !== false;
  $("appleMusicEnabled").checked = settings.appleMusicEnabled !== false;
  $("youtubeMusicEnabled").checked = settings.youtubeMusicEnabled !== false;
  onProviderChange(); // کلید و مدل را از نقشهٔ همین پرووایدر پر می‌کند
}

function onProviderChange() {
  const p = $("provider").value;
  /* قبل از تعویض، مقدار فعلی کادرها به نام پرووایدر قبلی ذخیره شود تا
   * چیزی که تازه تایپ شده (قبل از ذخیرهٔ با تأخیر) از بین نرود */
  if (currentProvider && currentProvider !== p) {
    const keys = Object.assign({}, settings.apiKeys || {});
    keys[currentProvider] = $("apiKey").value.trim();
    settings.apiKeys = keys;
    const models = Object.assign({}, settings.modelsByProvider || {});
    models[currentProvider] = $("model").value.trim();
    settings.modelsByProvider = models;
    debounceSave();
  }
  currentProvider = p;
  $("keyHint").textContent = KEY_HINTS[p] || "";
  $("apiKey").placeholder = KEY_PLACEHOLDERS[p] || "کلید همین پرووایدر";
  $("baseUrlField").classList.toggle("hidden", p !== "custom");
  fillModelList(((PROVIDERS[p] || {}).models) || []);
  /* رفع باگ ۱٫۰: کلید و مدل هر پرووایدر جدا است؛ با تعویض پرووایدر،
   * تکس‌باکس کلید/مدلِ همان پرووایدر نشان داده می‌شود (قبلاً کلید groq
   * در همهٔ پرووایدرها می‌ماند و درخواست‌ها 401/404 می‌خوردند) */
  $("apiKey").value = (settings.apiKeys || {})[p] || "";
  $("model").value = (settings.modelsByProvider || {})[p] || "";
}

async function refreshCacheStats() {
  try {
    const r = await sendMessage({ type: "cacheStats" });
    if (r && r.ok && r.stats) {
      $("cacheStatsOut").textContent =
        "در کش: " + r.stats.count + " ترجمه (" + r.stats.songs + " آهنگ)";
    }
  } catch (e) { /* ignore */ }
}

async function init() {
  const provRes = await sendMessage({ type: "providers" });
  if (provRes && provRes.ok) PROVIDERS = provRes.providers || {};
  const sel = $("provider");
  Object.keys(PROVIDERS).forEach((k) => {
    const o = document.createElement("option");
    o.value = k;
    o.textContent = PROVIDERS[k].label;
    sel.appendChild(o);
  });
  const setRes = await sendMessage({ type: "settings" });
  if (setRes && setRes.ok) settings = setRes.settings || {};
  applySettingsToForm();
  refreshCacheStats();

  ["provider", "apiKey", "model", "baseUrl", "targetLang", "cacheEnabled", "cacheMax", "lrclibEnabled", "appleMusicEnabled", "youtubeMusicEnabled"].forEach((id) => {
    $(id).addEventListener("input", () => { if (id === "provider") onProviderChange(); debounceSave(); });
    $(id).addEventListener("change", () => { if (id === "provider") onProviderChange(); debounceSave(); });
  });
  document.querySelectorAll("input[name='style']").forEach((el) => {
    el.addEventListener("change", debounceSave);
  });

  $("toggleKey").addEventListener("click", () => {
    const inp = $("apiKey");
    const isPwd = inp.type === "password";
    inp.type = isPwd ? "text" : "password";
    $("toggleKey").textContent = isPwd ? "پنهان" : "نمایش";
  });

  $("fetchModels").addEventListener("click", async () => {
    const btn = $("fetchModels");
    btn.disabled = true;
    btn.textContent = "...";
    try {
      await sendMessage({ type: "saveSettings", patch: readForm() });
      const r = await sendMessage({ type: "models" });
      if (r && r.ok) {
        fillModelList(r.models);
        $("model").focus();
      } else {
        alert((r && r.error) || "خطا در دریافت فهرست مدل‌ها");
      }
    } catch (e) {
      alert(String((e && e.message) || e));
    } finally {
      btn.disabled = false;
      btn.textContent = "بارگیری مدل‌ها";
    }
  });

  $("testBtn").addEventListener("click", async () => {
    const btn = $("testBtn");
    const out = $("testOut");
    btn.disabled = true;
    btn.textContent = "در حال تست...";
    out.classList.remove("hidden", "ok", "bad");
    out.textContent = "در حال تماس با پرووایدر...";
    try {
      await sendMessage({ type: "saveSettings", patch: readForm() });
      const r = await sendMessage({ type: "test" });
      if (r && r.ok) {
        out.classList.add("ok");
        out.textContent = "اتصال برقرار است. نمونهٔ ترجمه:\n" +
          "Hello darkness, my old friend ← " + r.lines[0] + "\n" +
          "I've come to talk with you again ← " + r.lines[1];
      } else {
        out.classList.add("bad");
        out.textContent = "خطا: " + ((r && r.error) || "نامشخص");
      }
    } catch (e) {
      out.classList.add("bad");
      out.textContent = "خطا: " + String((e && e.message) || e);
    } finally {
      btn.disabled = false;
      btn.textContent = "تست اتصال و ترجمه";
    }
  });

  $("clearCache").addEventListener("click", async () => {
    try {
      await sendMessage({ type: "clearCache" });
      refreshCacheStats();
    } catch (e) { /* ignore */ }
  });
}

init();
