/* Lyrify — منطق صفحهٔ تنظیمات */
"use strict";

const api = (typeof browser !== "undefined") ? browser : chrome;
const $ = (id) => document.getElementById(id);

const KEY_HINTS = {
  gemini: "کلید رایگان از aistudio.google.com/apikey",
  groq: "کلید رایگان از console.groq.com/keys (پلن رایگان کافی است)",
  custom: "برای سرور محلی/آفلاین معمولاً خالی است (در صورت نیاز سرور، توکن آن را وارد کن)"
};

const KEY_PLACEHOLDERS = {
  gemini: "مثلاً AIza...",
  groq: "مثلاً gsk_...",
  custom: "اختیاری (معمولاً خالی)"
};

const FONT_STACKS = {
  spotify: 'SpotifyMixUI, SpotifyMixUI-Arab, SpotifyMixUITitle, SpotifyMixUITitle-Arab, CircularSp-Arab, CircularSp, "Segoe UI", Tahoma, sans-serif',
  vazirmatn: '"Vazirmatn", "Segoe UI", Tahoma, sans-serif',
  noto: '"Noto Sans Arabic", "Segoe UI", Tahoma, sans-serif',
  system: '"Segoe UI", Tahoma, Arial, sans-serif'
};

let PROVIDERS = {};
let settings = {};
let saveTimer = 0;
let saveBarTimer = 0;
let autoFetchTimer = 0;
let currentProvider = "";
let selectedModel = "";
let currentModels = [];     // [{ id, desc, recommended }]
let filterText = "";
let isDropdownOpen = false;
let focusedIdx = -1;
let prevCacheUnit = "MB";
let lastAutoFetchKey = {};  // provider -> signature برای جلوگیری از درخواست تکراری

function sendMessage(msg) {
  try {
    const r = api.runtime.sendMessage(msg);
    return (r && typeof r.then === "function") ? r : Promise.resolve(r);
  } catch (e) { return Promise.reject(e); }
}

function showSaveBar(text, isError) {
  const bar = $("saveBar");
  if (!bar) return;
  clearTimeout(saveBarTimer);
  bar.textContent = text;
  bar.classList.toggle("error", !!isError);
  bar.classList.add("show");
  saveBarTimer = setTimeout(() => {
    bar.classList.remove("show");
  }, isError ? 3800 : 1400);
}

function isLoopbackUrlClient(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password || u.search || u.hash) return false;
    const h = u.hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
  } catch (e) {
    return false;
  }
}

function debounceSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const patch = readForm();
    try {
      const r = await sendMessage({ type: "saveSettings", patch });
      if (!r || !r.ok) {
        showSaveBar("ذخیره نشد: " + ((r && r.error) || "خطای نامشخص"), true);
        return;
      }
      settings = r.settings || settings;
      showSaveBar("ذخیره شد", false);
      refreshCacheStats();
    } catch (e) {
      showSaveBar("ذخیره نشد: " + String((e && e.message) || e), true);
    }
  }, 400);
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

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function readForm() {
  const styleEl = document.querySelector("input[name='style']:checked");
  const p = $("provider").value;
  const apiKey = $("apiKey").value.trim();
  const model = selectedModel.trim();
  const apiKeys = Object.assign({}, (settings && settings.apiKeys) || {});
  if (apiKey) apiKeys[p] = apiKey;
  else delete apiKeys[p];
  const modelsByProvider = Object.assign({}, (settings && settings.modelsByProvider) || {});
  modelsByProvider[p] = model;
  const patch = {
    provider: p,
    apiKey,
    apiKeys,
    model,
    modelsByProvider,
    targetLang: $("targetLang").value,
    style: styleEl && (styleEl.value === "poetic" || styleEl.value === "balanced") ? styleEl.value : "poetic",
    translationFont: $("translationFont").value,
    translationFontCustom: $("translationFontCustom").value.trim(),
    translationSizeMode: $("translationSizeMode").value === "fixed" ? "fixed" : "relative",
    translationSizeOffset: clampNum($("translationSizeOffset").value, -10, 4, -2),
    translationSizeFixed: clampNum($("translationSizeFixed").value, 10, 36, 16),
    translationColorMode: $("translationColorMode").value === "custom" ? "custom" : "auto",
    translationColor: $("translationColor").value || "#ffffff",
    translationOpacity: clampNum($("translationOpacity").value, 40, 100, 85),
    cacheEnabled: $("cacheEnabled").checked,
    cacheMaxKB: readCacheMaxKB(),
    lrclibEnabled: $("lrclibEnabled").checked,
    neteaseEnabled: $("neteaseEnabled").checked,
    kugouEnabled: $("kugouEnabled").checked,
    lyricsOvhEnabled: $("lyricsOvhEnabled").checked
  };
  if (p === "custom") {
    patch.baseUrl = $("baseUrl").value.trim();
  }
  return patch;
}

function autoDescribeModel(id) {
  const low = (id || "").toLowerCase();
  if (low === "gemini-3-flash-preview") return "پیشنهادی ★ — بهترین کیفیت ترجمه و درک استعاره (تایم‌اوت ۳۰ ثانیه)";
  if (low.includes("flash-lite")) return "سریع‌ترین گزینه — تعادل عالی سرعت و دقت برای ترجمهٔ روان";
  if (low.includes("flash")) return "سریع و متعادل در سرعت و کیفیت ادبی";
  if (low.includes("20b") || low.includes("mini") || low.includes("nano") || low.includes("8b")) {
    return "مدل سبک با پاسخ‌گویی سریع و مصرف سهمیهٔ پایین";
  }
  if (low.includes("120b") || low.includes("70b") || low.includes("qwen")) {
    return "مدل قدرتمند با دقت ادبی و فارسی روان";
  }
  if (currentProvider === "custom") return "مدل محلی/آفلاین روی سرور خودت";
  return "مدل عمومی آماده برای ترجمهٔ لایریک";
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
      recommended: !!(meta.recommended || (idxHint === 0 && !Object.keys(metaMap).length && providerId !== "custom"))
    });
  }

  if (Array.isArray(extraIds) && extraIds.length) {
    extraIds.forEach((m, i) => addItem(m, i));
  } else {
    builtin.forEach((m, i) => addItem(m, i));
  }
  return out;
}

function findRecommendedModel() {
  return currentModels.find((m) => m.recommended) || currentModels[0] || null;
}

function updateTriggerAndMeta() {
  const rec = findRecommendedModel();
  const activeId = selectedModel || (rec ? rec.id : "");
  const matched = currentModels.find((m) => m.id === activeId);

  $("modelTriggerId").textContent = activeId || (currentProvider === "custom" ? "برای واردکردن مدل محلی کلیک کن" : "مدلی انتخاب نشده");
  $("modelTriggerBadge").classList.toggle("hidden", !(matched && matched.recommended));

  const box = $("modelMeta");
  box.innerHTML = "";
  const infoSpan = document.createElement("span");
  if (matched) {
    const needsPrefix = matched.recommended && !String(matched.desc || "").startsWith("پیشنهادی");
    infoSpan.textContent = (needsPrefix ? "پیشنهادی ★ — " : "") + matched.desc;
  } else if (selectedModel) {
    infoSpan.textContent = autoDescribeModel(selectedModel);
  } else if (currentProvider === "custom") {
    infoSpan.textContent = "شناسهٔ مدل را از فهرست سرور محلی انتخاب کن یا در کادر جستجو تایپ و Enter بزن.";
  } else {
    infoSpan.textContent = "مدل مناسب را از فهرست بالا انتخاب کن.";
  }
  box.appendChild(infoSpan);

  if (rec && selectedModel !== rec.id) {
    const recBtn = document.createElement("button");
    recBtn.type = "button";
    recBtn.className = "model-rec-pick";
    recBtn.textContent = "انتخاب مدل پیشنهادی: " + rec.id;
    recBtn.addEventListener("click", () => selectModel(rec.id));
    box.appendChild(recBtn);
  }
}

function getFilteredModels() {
  const q = filterText.trim().toLowerCase();
  return q
    ? currentModels.filter((m) => m.id.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q))
    : currentModels;
}

function renderModelList() {
  const listEl = $("modelList");
  listEl.innerHTML = "";
  const items = getFilteredModels();
  const q = filterText.trim();

  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "combo-empty";
    empty.textContent = q
      ? "مدلی با این عبارت در فهرست پیدا نشد"
      : (currentProvider === "custom" ? "هنوز مدلی از سرور محلی دریافت نشده — نام مدل را بالا تایپ کن." : "فهرست مدل‌ها خالی است");
    listEl.appendChild(empty);

    if (q) {
      const customBtn = document.createElement("button");
      customBtn.type = "button";
      customBtn.className = "combo-item combo-custom-use";
      customBtn.textContent = "استفاده از شناسهٔ دلخواه: " + q;
      customBtn.addEventListener("click", () => selectModel(q));
      listEl.appendChild(customBtn);
    }
    return;
  }

  if (focusedIdx >= items.length) focusedIdx = items.length - 1;

  items.forEach((m, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "combo-item" + (m.id === selectedModel ? " active" : "") + (idx === focusedIdx ? " focused" : "");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", m.id === selectedModel ? "true" : "false");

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

    btn.addEventListener("click", () => selectModel(m.id));
    listEl.appendChild(btn);
  });

  if (q && !items.some((m) => m.id.toLowerCase() === q.toLowerCase())) {
    const customBtn = document.createElement("button");
    customBtn.type = "button";
    customBtn.className = "combo-item combo-custom-use";
    customBtn.textContent = "استفاده از شناسهٔ دلخواه: " + q;
    customBtn.addEventListener("click", () => selectModel(q));
    listEl.appendChild(customBtn);
  }
}

function openDropdown() {
  filterText = "";
  focusedIdx = -1;
  $("modelSearch").value = "";
  isDropdownOpen = true;
  renderModelList();
  $("modelDropdown").classList.remove("hidden");
  $("modelTrigger").setAttribute("aria-expanded", "true");
  setTimeout(() => $("modelSearch").focus(), 10);
}

function closeDropdown() {
  isDropdownOpen = false;
  focusedIdx = -1;
  $("modelDropdown").classList.add("hidden");
  $("modelTrigger").setAttribute("aria-expanded", "false");
}

function selectModel(modelId) {
  selectedModel = (modelId || "").trim();
  const models = Object.assign({}, settings.modelsByProvider || {});
  models[currentProvider] = selectedModel;
  settings.modelsByProvider = models;
  closeDropdown();
  updateTriggerAndMeta();
  debounceSave();
}

function syncAppearanceUI() {
  const fontVal = $("translationFont").value;
  $("translationFontCustomField").classList.toggle("hidden", fontVal !== "custom");

  const sizeMode = $("translationSizeMode").value;
  $("sizeOffsetField").classList.toggle("hidden", sizeMode !== "relative");
  $("sizeFixedField").classList.toggle("hidden", sizeMode !== "fixed");

  const colorMode = $("translationColorMode").value;
  $("customColorField").classList.toggle("hidden", colorMode !== "custom");
  $("translationColorHex").textContent = ($("translationColor").value || "#ffffff").toUpperCase();

  const opacity = clampNum($("translationOpacity").value, 40, 100, 85);
  $("opacityVal").textContent = opacity + "%";

  let fontStack = FONT_STACKS[fontVal] || FONT_STACKS.spotify;
  if (fontVal === "custom") {
    const customName = $("translationFontCustom").value.trim().replace(/["';{}]/g, "");
    fontStack = customName ? `"${customName}", ${FONT_STACKS.spotify}` : FONT_STACKS.spotify;
  }

  let fontSize = "calc(1em - 2pt)";
  if (sizeMode === "fixed") {
    fontSize = clampNum($("translationSizeFixed").value, 10, 36, 16) + "px";
  } else {
    const off = clampNum($("translationSizeOffset").value, -10, 4, -2);
    fontSize = off === 0 ? "1em" : (off > 0 ? `calc(1em + ${off}pt)` : `max(11px, calc(1em - ${Math.abs(off)}pt))`);
  }

  const color = colorMode === "custom" ? ($("translationColor").value || "#ffffff") : "inherit";
  [$("previewTrActive"), $("previewTrInactive")].forEach((el) => {
    el.style.fontFamily = fontStack;
    el.style.fontSize = fontSize;
    el.style.color = color;
    el.style.opacity = String(opacity / 100);
  });
}

async function autoLoadModelsOnce(providerId, apiKey, baseUrl) {
  const key = (apiKey || "").trim();
  const cleanUrl = (baseUrl || "").trim();
  if (providerId === "custom") {
    if (!cleanUrl || !isLoopbackUrlClient(cleanUrl)) {
      $("modelStatusHint").textContent = "آدرس معتبر محلی (127.0.0.1 یا localhost) وارد کن تا مدل‌ها بررسی شوند.";
      return;
    }
  } else if (!key) {
    $("modelStatusHint").textContent = "پس از واردکردن کلید API، فهرست مدل‌های فیلترشده به‌صورت خودکار بارگیری می‌شود.";
    return;
  }

  const cacheSig = providerId + ":" + cleanUrl + ":" + key.slice(-8) + ":" + key.length;
  if (lastAutoFetchKey[providerId] === cacheSig) return;
  lastAutoFetchKey[providerId] = cacheSig;

  $("modelStatusHint").textContent = providerId === "custom"
    ? "در حال بررسی مدل‌های سرور محلی…"
    : "در حال بررسی فهرست مدل‌های سازگار…";
  try {
    const payload = { type: "models", provider: providerId, apiKey: key, force: false };
    if (providerId === "custom") payload.baseUrl = cleanUrl;
    const r = await sendMessage(payload);
    if (providerId !== currentProvider) return;
    if (r && r.ok && Array.isArray(r.models) && r.models.length) {
      currentModels = buildModelCatalog(providerId, r.models);
      if (providerId !== "custom" && selectedModel && !currentModels.some((m) => m.id === selectedModel)) {
        const rec = findRecommendedModel();
        if (rec) {
          selectedModel = rec.id;
          debounceSave();
        }
      } else if (providerId === "custom" && !selectedModel && currentModels[0]) {
        selectedModel = currentModels[0].id;
        debounceSave();
      }
      updateTriggerAndMeta();
      if (isDropdownOpen) renderModelList();
      $("modelStatusHint").textContent =
        (r.fromCache ? "فهرست آماده از کش — " : "فهرست مدل‌ها خودکار به‌روز شد — ") +
        currentModels.length + (providerId === "custom" ? " مدل محلی" : " مدل عمومی سازگار");
    } else if (r && !r.ok) {
      delete lastAutoFetchKey[providerId];
      $("modelStatusHint").textContent = providerId === "custom"
        ? "امکان دریافت مدل از سرور محلی نبود (" + (r.error || "سرور خاموش؟") + ") — می‌توانی شناسهٔ مدل را دستی وارد کنی."
        : "فهرست پیش‌فرض نمایش داده می‌شود (" + (r.error || "خطای ارتباط") + ")";
    } else if (providerId === "custom") {
      $("modelStatusHint").textContent = "مدلی روی سرور محلی پیدا نشد — می‌توانی نام مدل را در کادر جستجو تایپ کنی.";
    }
  } catch (e) {
    delete lastAutoFetchKey[providerId];
    $("modelStatusHint").textContent = providerId === "custom"
      ? "سرور محلی پاسخ نداد — می‌توانی شناسهٔ مدل را دستی وارد کنی."
      : "فهرست پیش‌فرض نمایش داده می‌شود.";
  }
}

function scheduleAutoLoadModels(providerId, apiKey, baseUrl) {
  clearTimeout(autoFetchTimer);
  autoFetchTimer = setTimeout(() => autoLoadModelsOnce(providerId, apiKey, baseUrl), 700);
}

function applySettingsToForm() {
  if (!settings || !Object.keys(settings).length) return;
  if (!settings.apiKeys) {
    settings.apiKeys = {};
    if (settings.apiKey) settings.apiKeys[settings.provider || "gemini"] = settings.apiKey;
  }
  if (!settings.modelsByProvider) {
    settings.modelsByProvider = {};
    if (settings.model) settings.modelsByProvider[settings.provider || "gemini"] = settings.model;
  }
  const safeProv = PROVIDERS[settings.provider] ? settings.provider : "gemini";
  $("provider").value = safeProv;
  $("baseUrl").value = settings.baseUrl || "http://127.0.0.1:8080/v1";
  $("targetLang").value = settings.targetLang || "fa";

  const safeStyle = settings.style === "balanced" ? "balanced" : "poetic";
  const styleEl = document.querySelector("input[name='style'][value='" + safeStyle + "']");
  if (styleEl) styleEl.checked = true;

  $("translationFont").value = settings.translationFont || "spotify";
  $("translationFontCustom").value = settings.translationFontCustom || "";
  $("translationSizeMode").value = settings.translationSizeMode === "fixed" ? "fixed" : "relative";
  $("translationSizeOffset").value = String(clampNum(settings.translationSizeOffset, -10, 4, -2));
  $("translationSizeFixed").value = String(clampNum(settings.translationSizeFixed, 10, 36, 16));
  $("translationColorMode").value = settings.translationColorMode === "custom" ? "custom" : "auto";
  $("translationColor").value = settings.translationColor || "#ffffff";
  $("translationOpacity").value = String(clampNum(settings.translationOpacity, 40, 100, 85));

  $("cacheEnabled").checked = settings.cacheEnabled !== false;
  writeCacheMaxKB(settings.cacheMaxKB || 2048);
  $("lrclibEnabled").checked = settings.lrclibEnabled !== false;
  $("neteaseEnabled").checked = settings.neteaseEnabled !== false;
  $("kugouEnabled").checked = settings.kugouEnabled !== false;
  $("lyricsOvhEnabled").checked = settings.lyricsOvhEnabled !== false;

  syncAppearanceUI();
  onProviderChange(false);
}

function onProviderChange(shouldSave) {
  const p = $("provider").value;
  if (currentProvider && currentProvider !== p) {
    const keys = Object.assign({}, settings.apiKeys || {});
    const curVal = $("apiKey").value.trim();
    if (curVal) keys[currentProvider] = curVal;
    else delete keys[currentProvider];
    settings.apiKeys = keys;
    const models = Object.assign({}, settings.modelsByProvider || {});
    models[currentProvider] = selectedModel;
    settings.modelsByProvider = models;
    if (shouldSave !== false) debounceSave();
  }
  currentProvider = p;
  $("baseUrlField").classList.toggle("hidden", p !== "custom");
  $("keyHint").textContent = KEY_HINTS[p] || "";
  $("apiKey").placeholder = KEY_PLACEHOLDERS[p] || "کلید همین پرووایدر";

  currentModels = buildModelCatalog(p);
  const savedKey = (settings.apiKeys || {})[p] || "";
  $("apiKey").value = savedKey;

  const savedModel = (settings.modelsByProvider || {})[p] || "";
  const rec = findRecommendedModel();
  selectedModel = savedModel || (rec ? rec.id : "");

  closeDropdown();
  updateTriggerAndMeta();
  autoLoadModelsOnce(p, savedKey, $("baseUrl").value);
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
  sel.innerHTML = "";
  Object.keys(PROVIDERS).forEach((k) => {
    const o = document.createElement("option");
    o.value = k;
    o.textContent = PROVIDERS[k].label;
    sel.appendChild(o);
  });
  const setRes = await sendMessage({ type: "optionsGetSettings" });
  if (setRes && setRes.ok) {
    settings = setRes.settings || {};
  } else {
    showSaveBar("بارگیری تنظیمات ناموفق بود: " + ((setRes && setRes.error) || "خطا"), true);
  }
  applySettingsToForm();
  refreshCacheStats();

  $("provider").addEventListener("change", () => {
    onProviderChange(true);
    debounceSave();
  });

  $("apiKey").addEventListener("input", () => {
    debounceSave();
    scheduleAutoLoadModels($("provider").value, $("apiKey").value, $("baseUrl").value);
  });

  $("baseUrl").addEventListener("input", () => {
    debounceSave();
    if ($("provider").value === "custom") {
      scheduleAutoLoadModels("custom", $("apiKey").value, $("baseUrl").value);
    }
  });

  ["targetLang", "cacheEnabled", "cacheMaxValue", "lrclibEnabled", "neteaseEnabled", "kugouEnabled", "lyricsOvhEnabled"].forEach((id) => {
    $(id).addEventListener("input", debounceSave);
    $(id).addEventListener("change", debounceSave);
  });

  ["translationFont", "translationFontCustom", "translationSizeMode", "translationSizeOffset", "translationSizeFixed", "translationColorMode", "translationColor", "translationOpacity"].forEach((id) => {
    $(id).addEventListener("input", () => { syncAppearanceUI(); debounceSave(); });
    $(id).addEventListener("change", () => { syncAppearanceUI(); debounceSave(); });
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

  $("modelTrigger").addEventListener("click", (e) => {
    e.preventDefault();
    if (isDropdownOpen) closeDropdown();
    else openDropdown();
  });

  $("modelSearch").addEventListener("input", () => {
    filterText = $("modelSearch").value;
    focusedIdx = 0;
    renderModelList();
  });

  $("modelSearch").addEventListener("keydown", (e) => {
    const items = getFilteredModels();
    if (e.key === "Escape") {
      e.preventDefault();
      closeDropdown();
      $("modelTrigger").focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length) {
        focusedIdx = (focusedIdx + 1) % items.length;
        renderModelList();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) {
        focusedIdx = focusedIdx <= 0 ? items.length - 1 : focusedIdx - 1;
        renderModelList();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (items.length && focusedIdx >= 0 && items[focusedIdx]) {
        selectModel(items[focusedIdx].id);
      } else if (items.length === 1) {
        selectModel(items[0].id);
      } else if (filterText.trim()) {
        selectModel(filterText.trim());
      }
    }
  });

  document.addEventListener("click", (e) => {
    const combo = $("modelCombo");
    if (combo && !combo.contains(e.target)) closeDropdown();
  });

  $("toggleKey").addEventListener("click", () => {
    const inp = $("apiKey");
    const isPwd = inp.type === "password";
    inp.type = isPwd ? "text" : "password";
    $("toggleKey").textContent = isPwd ? "پنهان" : "نمایش";
  });

  /* حذف همهٔ کلیدهای API با تأیید درون‌صفحه‌ای (بدون window.confirm) */
  $("clearKeysBtn").addEventListener("click", () => {
    $("clearKeysStatus").textContent = "";
    $("clearKeysConfirm").classList.remove("hidden");
    $("clearKeysBtn").classList.add("hidden");
  });

  $("clearKeysNo").addEventListener("click", () => {
    $("clearKeysConfirm").classList.add("hidden");
    $("clearKeysBtn").classList.remove("hidden");
  });

  $("clearKeysYes").addEventListener("click", async () => {
    $("clearKeysYes").disabled = true;
    try {
      const r = await sendMessage({ type: "clearApiKeys" });
      if (!r || !r.ok) {
        showSaveBar("حذف کلیدها ناموفق بود: " + ((r && r.error) || "خطا"), true);
        return;
      }
      settings = r.settings || settings;
      settings.apiKeys = {};
      settings.apiKey = "";
      $("apiKey").value = "";
      lastAutoFetchKey = {};
      $("clearKeysStatus").textContent = "همهٔ کلیدهای ذخیره‌شده حذف شدند.";
      showSaveBar("همهٔ کلیدهای API حذف شدند", false);
    } catch (e) {
      showSaveBar("حذف کلیدها ناموفق بود: " + String((e && e.message) || e), true);
    } finally {
      $("clearKeysYes").disabled = false;
      $("clearKeysConfirm").classList.add("hidden");
      $("clearKeysBtn").classList.remove("hidden");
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
      const sr = await sendMessage({ type: "saveSettings", patch: readForm() });
      if (!sr || !sr.ok) {
        out.classList.add("bad");
        out.textContent = "ذخیره نشد: " + ((sr && sr.error) || "خطای نامشخص");
        showSaveBar("ذخیره نشد: " + ((sr && sr.error) || "خطای نامشخص"), true);
        return;
      }
      settings = sr.settings || settings;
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
      const r = await sendMessage({ type: "clearCache" });
      if (!r || !r.ok) {
        showSaveBar("پاک‌کردن کش ناموفق بود: " + ((r && r.error) || "خطا"), true);
        return;
      }
      refreshCacheStats();
      showSaveBar("کش پاک شد", false);
    } catch (e) {
      showSaveBar("پاک‌کردن کش ناموفق بود: " + String((e && e.message) || e), true);
    }
  });
}

init();
