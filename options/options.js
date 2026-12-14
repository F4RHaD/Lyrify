/* Lyrify — منطق صفحهٔ تنظیمات */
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
let currentProvider = "";
let currentModels = [];     // آرایهٔ مدل‌های فعلی: [{ id, desc, recommended }]
let filterText = "";
let isDropdownOpen = false;
let prevCacheUnit = "MB";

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
    refreshCacheStats();
  }, 500);
}

function readCacheMaxKB() {
  const unit = $("cacheMaxUnit").value === "KB" ? "KB" : "MB";
  const val = parseFloat($("cacheMaxValue").value);
  if (isNaN(val) || val <= 0) return 2048;
  const kb = unit === "MB" ? Math.round(val * 1024) : Math.round(val);
  return Math.max(64, Math.min(512000, kb));
}

function writeCacheMaxKB(kb) {
  const cleanKB = Math.max(64, Math.min(512000, parseInt(kb, 10) || 2048));
  if (cleanKB >= 1024 && cleanKB % 1024 === 0) {
    $("cacheMaxUnit").value = "MB";
    $("cacheMaxValue").value = String(cleanKB / 1024);
    prevCacheUnit = "MB";
  } else {
    $("cacheMaxUnit").value = "KB";
    $("cacheMaxValue").value = String(cleanKB);
    prevCacheUnit = "KB";
  }
}

function readForm() {
  const styleEl = document.querySelector("input[name='style']:checked");
  const p = $("provider").value;
  const apiKey = $("apiKey").value.trim();
  const model = $("model").value.trim();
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
    cacheMaxKB: readCacheMaxKB(),
    lrclibEnabled: $("lrclibEnabled").checked,
    neteaseEnabled: $("neteaseEnabled").checked,
    kugouEnabled: $("kugouEnabled").checked,
    lyricsOvhEnabled: $("lyricsOvhEnabled").checked
  };
}

function autoDescribeModel(id) {
  const low = (id || "").toLowerCase();
  const isFree = low.endsWith(":free");
  let desc = "مدل آماده برای ترجمهٔ لایریک";
  if (low.includes("flash-lite")) desc = "سریع‌ترین و کم‌تأخیرترین مدل — عالی برای ترجمهٔ روان و فوری";
  else if (low.includes("flash")) desc = "سریع و متعادل در سرعت و کیفیت ادبی";
  else if (low.includes("instant") || low.includes("8b") || low.includes("mini") || low.includes("nano") || low.includes("20b")) {
    desc = "مدل سبک با پاسخ‌گویی سریع و مصرف سهمیهٔ پایین";
  } else if (low.includes("70b") || low.includes("120b") || low.includes("235b") || low.includes("large") || low.includes("pro") || low.includes("deepseek")) {
    desc = "مدل قدرتمند با دقت ادبی و درک استعارهٔ بالا";
  } else if (low.includes("chat") || low.includes("small") || low.includes("32b") || low.includes("27b")) {
    desc = "متعادل و روان در ترجمهٔ چندزبانه";
  }
  return isFree ? desc + " (رایگان)" : desc;
}

function buildModelCatalog(providerId, extraIds) {
  const prov = PROVIDERS[providerId] || {};
  const builtin = prov.models || [];
  const metaMap = prov.modelMeta || {};
  const seen = new Set();
  const out = [];

  function addItem(id, idxHint) {
    const clean = (id || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    const meta = metaMap[clean] || {};
    out.push({
      id: clean,
      desc: meta.desc || autoDescribeModel(clean),
      recommended: !!(meta.recommended || (idxHint === 0 && !Object.keys(metaMap).length))
    });
  }

  builtin.forEach((m, i) => addItem(m, i));
  (extraIds || []).forEach((m) => addItem(m, -1));
  return out;
}

function findRecommendedModel() {
  return currentModels.find((m) => m.recommended) || currentModels[0] || null;
}

function updateModelMeta() {
  const box = $("modelMeta");
  box.innerHTML = "";
  const val = $("model").value.trim();
  const rec = findRecommendedModel();
  const matched = currentModels.find((m) => m.id === (val || (rec && rec.id)));

  const infoSpan = document.createElement("span");
  if (val && matched) {
    infoSpan.textContent = (matched.recommended ? "پیشنهادی ★ — " : "") + matched.desc;
  } else if (val) {
    infoSpan.textContent = autoDescribeModel(val);
  } else if (rec) {
    infoSpan.textContent = "پیش‌فرض فعال: " + rec.id + " — " + rec.desc;
  } else {
    infoSpan.textContent = "شناسهٔ مدل را وارد کن یا «بارگیری مدل‌ها» را بزن.";
  }
  box.appendChild(infoSpan);

  if (rec && val !== rec.id) {
    const recBtn = document.createElement("button");
    recBtn.type = "button";
    recBtn.className = "model-rec-pick";
    recBtn.textContent = "انتخاب مدل پیشنهادی: " + rec.id;
    recBtn.addEventListener("click", () => {
      selectModel(rec.id);
    });
    box.appendChild(recBtn);
  }
}

function renderModelDropdown() {
  const listEl = $("modelDropdown");
  listEl.innerHTML = "";
  const q = filterText.trim().toLowerCase();
  const activeVal = $("model").value.trim();

  const items = q
    ? currentModels.filter((m) => m.id.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q))
    : currentModels;

  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "combo-empty";
    empty.textContent = currentModels.length
      ? "مدلی با این عبارت پیدا نشد — می‌توانی شناسهٔ دلخواه را مستقیماً استفاده کنی"
      : "فهرست پیش‌فرض خالی است؛ «بارگیری مدل‌ها» را بزن یا شناسه را تایپ کن";
    listEl.appendChild(empty);
    return;
  }

  items.forEach((m) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "combo-item" + (m.id === activeVal ? " active" : "");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", m.id === activeVal ? "true" : "false");

    const top = document.createElement("div");
    top.className = "combo-item-top";

    const idSpan = document.createElement("span");
    idSpan.className = "combo-item-id";
    idSpan.textContent = m.id;
    top.appendChild(idSpan);

    if (m.recommended) {
      const badge = document.createElement("span");
      badge.className = "rec-badge";
      badge.textContent = "پیشنهادی";
      top.appendChild(badge);
    }

    const descDiv = document.createElement("div");
    descDiv.className = "combo-item-desc";
    descDiv.textContent = m.desc;

    btn.appendChild(top);
    btn.appendChild(descDiv);

    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      selectModel(m.id);
    });
    listEl.appendChild(btn);
  });
}

function openDropdown(showAll) {
  if (showAll) filterText = "";
  isDropdownOpen = true;
  renderModelDropdown();
  $("modelDropdown").classList.remove("hidden");
  $("model").setAttribute("aria-expanded", "true");
}

function closeDropdown() {
  isDropdownOpen = false;
  $("modelDropdown").classList.add("hidden");
  $("model").setAttribute("aria-expanded", "false");
}

function selectModel(modelId) {
  $("model").value = modelId;
  filterText = "";
  closeDropdown();
  updateModelMeta();
  debounceSave();
}

function applySettingsToForm() {
  if (!settings || !Object.keys(settings).length) return;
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
  writeCacheMaxKB(settings.cacheMaxKB || 2048);
  $("lrclibEnabled").checked = settings.lrclibEnabled !== false;
  $("neteaseEnabled").checked = settings.neteaseEnabled !== false;
  $("kugouEnabled").checked = settings.kugouEnabled !== false;
  $("lyricsOvhEnabled").checked = settings.lyricsOvhEnabled !== false;
  onProviderChange();
}

function onProviderChange() {
  const p = $("provider").value;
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

  currentModels = buildModelCatalog(p);
  $("apiKey").value = (settings.apiKeys || {})[p] || "";
  $("model").value = (settings.modelsByProvider || {})[p] || "";
  filterText = "";
  closeDropdown();
  updateModelMeta();
}

function formatBytesFa(bytes) {
  if (!bytes || bytes <= 0) return "۰ بایت";
  if (bytes < 1024) return bytes + " بایت";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " کیلوبایت";
  return (bytes / (1024 * 1024)).toFixed(2) + " مگابایت";
}

function formatKBAsLimitFa(kb) {
  if (kb >= 1024 && kb % 1024 === 0) return (kb / 1024) + " مگابایت";
  return kb + " کیلوبایت";
}

async function refreshCacheStats() {
  try {
    const r = await sendMessage({ type: "cacheStats" });
    if (r && r.ok && r.stats) {
      const limitKB = readCacheMaxKB();
      $("cacheStatsOut").textContent =
        "در کش: " + formatBytesFa(r.stats.bytes || 0) +
        " از " + formatKBAsLimitFa(limitKB) +
        " (" + r.stats.count + " ترجمه)";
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

  ["provider", "apiKey", "baseUrl", "targetLang", "cacheEnabled", "cacheMaxValue", "lrclibEnabled", "neteaseEnabled", "kugouEnabled", "lyricsOvhEnabled"].forEach((id) => {
    $(id).addEventListener("input", () => { if (id === "provider") onProviderChange(); debounceSave(); });
    $(id).addEventListener("change", () => { if (id === "provider") onProviderChange(); debounceSave(); });
  });

  $("cacheMaxUnit").addEventListener("change", () => {
    const newUnit = $("cacheMaxUnit").value;
    const raw = parseFloat($("cacheMaxValue").value);
    if (!isNaN(raw) && raw > 0 && newUnit !== prevCacheUnit) {
      if (newUnit === "MB") $("cacheMaxValue").value = String(Math.max(1, Math.round((raw / 1024) * 10) / 10));
      else $("cacheMaxValue").value = String(Math.round(raw * 1024));
    }
    prevCacheUnit = newUnit;
    debounceSave();
  });

  document.querySelectorAll("input[name='style']").forEach((el) => {
    el.addEventListener("change", debounceSave);
  });

  /* کومبوباکس جستجوپذیر مدل */
  const modelInp = $("model");
  modelInp.addEventListener("focus", () => openDropdown(true));
  modelInp.addEventListener("click", () => { if (!isDropdownOpen) openDropdown(true); });
  modelInp.addEventListener("input", () => {
    filterText = modelInp.value;
    isDropdownOpen = true;
    renderModelDropdown();
    $("modelDropdown").classList.remove("hidden");
    $("model").setAttribute("aria-expanded", "true");
    updateModelMeta();
    debounceSave();
  });
  modelInp.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDropdown();
  });

  $("modelToggle").addEventListener("click", (e) => {
    e.preventDefault();
    if (isDropdownOpen) closeDropdown();
    else {
      openDropdown(true);
      modelInp.focus();
    }
  });

  document.addEventListener("click", (e) => {
    const combo = $("modelCombo");
    if (combo && !combo.contains(e.target) && e.target !== $("fetchModels")) {
      closeDropdown();
    }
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
        currentModels = buildModelCatalog($("provider").value, r.models);
        openDropdown(true);
        modelInp.focus();
      } else {
        const meta = $("modelMeta");
        meta.textContent = "خطا در دریافت مدل‌ها: " + ((r && r.error) || "نامشخص");
      }
    } catch (e) {
      $("modelMeta").textContent = "خطا در دریافت مدل‌ها: " + String((e && e.message) || e);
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
