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

const ALL_LANGS = (typeof globalThis !== "undefined" && globalThis.LyrifyLangs && Array.isArray(globalThis.LyrifyLangs.LANGUAGES))
  ? globalThis.LyrifyLangs.LANGUAGES
  : [
      { code: "fa", nameEn: "Persian (Farsi)", nameFa: "فارسی", native: "فارسی" },
      { code: "en", nameEn: "English", nameFa: "انگلیسی", native: "English" }
    ];

let PROVIDERS = {};
let settings = {};
let saveTimer = 0;
let saveBarTimer = 0;
let autoFetchTimer = 0;
let currentProvider = "";
let selectedModel = "";
let selectedLang = "fa";
let currentModels = [];     // [{ id, desc, recommended }]
let filterText = "";
let isDropdownOpen = false;
let focusedIdx = -1;
let langFilterText = "";
let isLangDropdownOpen = false;
let langFocusedIdx = -1;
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
  const styleVal = styleEl && (styleEl.value === "poetic" || styleEl.value === "balanced" || styleEl.value === "literal")
    ? styleEl.value
    : "poetic";
  const patch = {
    provider: p,
    apiKey,
    apiKeys,
    model,
    modelsByProvider,
    targetLang: selectedLang || "fa",
    style: styleVal,
    translationFont: $("translationFont").value,
    translationFontCustom: $("translationFontCustom").value.trim(),
    translationSizePercent: clampNum($("translationSizePercent").value, 30, 150, 75),
    translationColorMode: (["custom", "auto", "contrast"].includes($("translationColorMode").value)) ? $("translationColorMode").value : "custom",
    translationContrastSaturation: clampNum($("translationContrastSaturation").value, 0, 150, 100),
    translationColor: ($("translationColor").value || "#ffffaa").toLowerCase(),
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
  if (low === "gemini-flash-lite-latest") return "پیشنهادی ★ — سریع‌ترین و پایدارترین گزینه برای ترجمهٔ زنده";
  if (low === "gemini-flash-latest") return "آخرین نسخهٔ استاندارد Flash Google با تعادل خوب سرعت و کیفیت";
  if (low === "gemini-3-flash-preview") return "کیفیت ادبی خوب — نسخهٔ Preview است؛ سهمیه محدود دارد و زود تمام می‌شود";
  if (low.includes("3.5") && low.includes("flash-lite")) return "سبک و سریع نسل ۳.۵ — سهمیهٔ رایگان محدود است و زود تمام می‌شود";
  if (low.includes("3.5") && low.includes("flash")) return "کیفیت خوب نسل ۳.۵ — سهمیهٔ رایگان محدود است و زود تمام می‌شود";
  if (low.includes("preview")) return "نسخهٔ آزمایشی (Preview) — سهمیه محدود دارد و زود تمام می‌شود";
  if (low.includes("3.5")) return "نسل ۳.۵ — سهمیهٔ رایگان محدود است و زود تمام می‌شود";
  if (low.includes("flash-lite")) return "سریع و کم‌تأخیر — تعادل عالی سرعت و دقت برای ترجمهٔ روان";
  if (low.includes("flash")) return "مدل عمومی Flash — سریع و متعادل در کیفیت ترجمه";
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
  closeLangDropdown();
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

/* ---------------- لیست کشویی جستجوپذیر زبان مقصد ---------------- */

function findLang(code) {
  return ALL_LANGS.find((l) => l.code === code) || ALL_LANGS[0];
}

function updateLangTrigger() {
  const l = findLang(selectedLang);
  $("langTriggerLabel").textContent = l.nameFa;
  $("langTriggerSub").textContent = l.nameEn + " · " + l.code;
}

function getFilteredLangs() {
  const q = langFilterText.trim().toLowerCase();
  if (!q) return ALL_LANGS;
  return ALL_LANGS.filter((l) =>
    l.nameFa.toLowerCase().includes(q) ||
    l.nameEn.toLowerCase().includes(q) ||
    l.native.toLowerCase().includes(q) ||
    l.code.toLowerCase().includes(q)
  );
}

function renderLangList() {
  const listEl = $("langList");
  listEl.innerHTML = "";
  const items = getFilteredLangs();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "combo-empty";
    empty.textContent = "زبانی با این عبارت پیدا نشد";
    listEl.appendChild(empty);
    return;
  }
  if (langFocusedIdx >= items.length) langFocusedIdx = items.length - 1;
  items.forEach((l, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "combo-item" + (l.code === selectedLang ? " active" : "") + (idx === langFocusedIdx ? " focused" : "");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", l.code === selectedLang ? "true" : "false");

    const top = document.createElement("div");
    top.className = "combo-item-top";

    const faSpan = document.createElement("span");
    faSpan.textContent = l.nameFa + (l.native !== l.nameFa ? " — " + l.native : "");
    faSpan.style.fontWeight = "600";
    faSpan.style.color = "#fff";
    top.appendChild(faSpan);

    const codeSpan = document.createElement("span");
    codeSpan.className = "combo-item-id";
    codeSpan.style.fontSize = "0.78em";
    codeSpan.style.color = "#9e9e9e";
    codeSpan.textContent = l.nameEn + " (" + l.code + ")";
    top.appendChild(codeSpan);

    btn.appendChild(top);
    btn.addEventListener("click", () => selectLang(l.code));
    listEl.appendChild(btn);
  });
}

function openLangDropdown() {
  closeDropdown();
  langFilterText = "";
  langFocusedIdx = -1;
  $("langSearch").value = "";
  isLangDropdownOpen = true;
  renderLangList();
  $("langDropdown").classList.remove("hidden");
  $("langTrigger").setAttribute("aria-expanded", "true");
  setTimeout(() => $("langSearch").focus(), 10);
}

function closeLangDropdown() {
  isLangDropdownOpen = false;
  langFocusedIdx = -1;
  $("langDropdown").classList.add("hidden");
  $("langTrigger").setAttribute("aria-expanded", "false");
}

function selectLang(code) {
  selectedLang = code || "fa";
  closeLangDropdown();
  updateLangTrigger();
  debounceSave();
}

/* ---------------- ظاهر و پیش‌نمایش زنده ---------------- */

function syncAppearanceUI() {
  const fontVal = $("translationFont").value;
  $("translationFontCustomField").classList.toggle("hidden", fontVal !== "custom");
  $("spotifyFontHint").classList.toggle("hidden", fontVal !== "spotify");

  const pct = clampNum($("translationSizePercent").value, 30, 150, 75);
  $("sizePercentVal").textContent = pct + "%";

  const colorMode = (["custom", "auto", "contrast"].includes($("translationColorMode").value)) ? $("translationColorMode").value : "custom";
  $("customColorField").classList.toggle("hidden", colorMode !== "custom");
  $("contrastSaturationField").classList.toggle("hidden", colorMode !== "contrast");
  const contrastSat = clampNum($("translationContrastSaturation").value, 0, 150, 100);
  $("contrastSatVal").textContent = contrastSat + "%";
  const colorHex = ($("translationColor").value || "#ffffaa").toUpperCase();
  $("translationColorHex").textContent = colorHex;

  const opacity = clampNum($("translationOpacity").value, 40, 100, 85);
  $("opacityVal").textContent = opacity + "%";

  let fontStack = FONT_STACKS[fontVal] || FONT_STACKS.spotify;
  if (fontVal === "custom") {
    const customName = $("translationFontCustom").value.trim().replace(/["';{}]/g, "");
    fontStack = customName ? `"${customName}", ${FONT_STACKS.spotify}` : FONT_STACKS.spotify;
  }

  let color = ($("translationColor").value || "#ffffaa");
  let colorLabel = colorHex;
  if (colorMode === "auto") {
    color = "#ffffff";
    colorLabel = "auto (#FFFFFF)";
  } else if (colorMode === "contrast") {
    const cu = (typeof globalThis !== "undefined" && globalThis.LyrifyColors) ? globalThis.LyrifyColors : null;
    color = cu ? cu.computeComplementaryColor([255, 255, 255], [33, 47, 60], contrastSat) : "#ffd166";
    colorLabel = "contrast (" + color.toUpperCase() + ", sat " + contrastSat + "%)";
  }
  [$("previewTrCard"), $("previewTrFull")].forEach((el) => {
    if (!el) return;
    el.style.setProperty("font-family", fontStack, "important");
    el.style.setProperty("font-size", pct + "%", "important");
    el.style.setProperty("color", color, "important");
    el.style.setProperty("opacity", String(opacity / 100), "important");
  });

  const cardPx = Math.round(24 * pct) / 100;
  const fullPx = Math.round(36 * pct) / 100;
  $("previewMeta").textContent = `Card: 24px → ${cardPx}px (${pct}%)  |  Fullscreen: 36px → ${fullPx}px (${pct}%)  |  Color: ${colorLabel}`;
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
    $("modelStatusHint").textContent = "پس از واردکردن کلید API، فهرست مدل‌های فعال به‌صورت خودکار بارگیری می‌شود.";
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
      const cacheWarn = r.cacheError ? " (هشدار: ذخیرهٔ کش مدل‌ها ناموفق بود)" : "";
      $("modelStatusHint").textContent =
        (r.fromCache ? "فهرست آماده از کش — " : "فهرست مدل‌ها خودکار به‌روز شد — ") +
        currentModels.length + (providerId === "custom" ? " مدل محلی" : " مدل عمومی") + cacheWarn;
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

  selectedLang = ALL_LANGS.some((l) => l.code === settings.targetLang) ? settings.targetLang : "fa";
  updateLangTrigger();

  const safeStyle = (settings.style === "balanced" || settings.style === "literal") ? settings.style : "poetic";
  const styleEl = document.querySelector("input[name='style'][value='" + safeStyle + "']");
  if (styleEl) styleEl.checked = true;

  $("translationFont").value = settings.translationFont || "spotify";
  $("translationFontCustom").value = settings.translationFontCustom || "";
  const pct = clampNum(settings.translationSizePercent, 30, 150, 75);
  $("translationSizePercent").value = String(pct);
  $("translationSizePercentRange").value = String(pct);
  $("translationColorMode").value = (["custom", "auto", "contrast"].includes(settings.translationColorMode)) ? settings.translationColorMode : "custom";
  $("translationContrastSaturation").value = String(clampNum(settings.translationContrastSaturation, 0, 150, 100));
  $("translationColor").value = (settings.translationColor || "#ffffaa").toLowerCase();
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

  ["cacheEnabled", "cacheMaxValue", "lrclibEnabled", "neteaseEnabled", "kugouEnabled", "lyricsOvhEnabled"].forEach((id) => {
    $(id).addEventListener("input", debounceSave);
    $(id).addEventListener("change", debounceSave);
  });

  // همگام‌سازی اسلایدر و کادر عدد درصد اندازه
  $("translationSizePercentRange").addEventListener("input", () => {
    $("translationSizePercent").value = $("translationSizePercentRange").value;
    syncAppearanceUI();
    debounceSave();
  });
  $("translationSizePercent").addEventListener("input", () => {
    const val = clampNum($("translationSizePercent").value, 30, 150, 75);
    $("translationSizePercentRange").value = String(val);
    syncAppearanceUI();
    debounceSave();
  });
  $("translationSizePercent").addEventListener("change", () => {
    const val = clampNum($("translationSizePercent").value, 30, 150, 75);
    $("translationSizePercent").value = String(val);
    $("translationSizePercentRange").value = String(val);
    syncAppearanceUI();
    debounceSave();
  });

  ["translationFont", "translationFontCustom", "translationColorMode", "translationContrastSaturation", "translationColor", "translationOpacity"].forEach((id) => {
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

  /* لیست کشویی مدل */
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

  /* لیست کشویی زبان مقصد */
  $("langTrigger").addEventListener("click", (e) => {
    e.preventDefault();
    if (isLangDropdownOpen) closeLangDropdown();
    else openLangDropdown();
  });

  $("langSearch").addEventListener("input", () => {
    langFilterText = $("langSearch").value;
    langFocusedIdx = 0;
    renderLangList();
  });

  $("langSearch").addEventListener("keydown", (e) => {
    const items = getFilteredLangs();
    if (e.key === "Escape") {
      e.preventDefault();
      closeLangDropdown();
      $("langTrigger").focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length) {
        langFocusedIdx = (langFocusedIdx + 1) % items.length;
        renderLangList();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length) {
        langFocusedIdx = langFocusedIdx <= 0 ? items.length - 1 : langFocusedIdx - 1;
        renderLangList();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (items.length && langFocusedIdx >= 0 && items[langFocusedIdx]) {
        selectLang(items[langFocusedIdx].code);
      } else if (items.length === 1) {
        selectLang(items[0].code);
      }
    }
  });

  document.addEventListener("click", (e) => {
    const combo = $("modelCombo");
    if (combo && !combo.contains(e.target)) closeDropdown();
    const lcombo = $("langCombo");
    if (lcombo && !lcombo.contains(e.target)) closeLangDropdown();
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
