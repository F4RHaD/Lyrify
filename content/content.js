/* Lyrify
 * content.js: هوک پنل لایریک وب‌پلیر Spotify و تزریق ترجمهٔ فارسی
 * دقیقاً زیر خط اصلی. منطق ترجمه و کش در background.js است.
 *
 * نکتهٔ نگهداری: اگر Spotify ساختار DOM را عوض کرد، فقط ثابت‌های
 * سلکتور همین فایل را به‌روز کن (منبع الگو: پروژه‌های متن‌باز translatify/moegi).
 */
"use strict";

(() => {
  const api = (typeof browser !== "undefined") ? browser : chrome;

  /* ---------------- سلکتورها و استخراج اطلاعات آهنگ ---------------- */

  const LINE_SEL = "[data-testid='lyrics-line'], [data-testid='fullscreen-lyric']";
  const WIDGET_SELS = [
    "[data-testid='now-playing-widget-v2']",
    "[data-testid^='now-playing-widget']",
    "aside[aria-label='Now playing bar']",
    "footer[data-testid='now-playing-bar']",
    "[data-testid='now-playing-bar']",
    ".Root__now-playing-bar"
  ];
  const WIDGET_TITLE_SELS = [
    "[data-testid='context-item-info-title']",
    "a[data-testid='now-playing-track-link']",
    "[data-testid='track-info-name'] a",
    "[data-testid='track-info-name']",
    "a[href*='/track/']",
    ".encore-text-title-small"
  ];
  const WIDGET_ARTIST_SELS = [
    "[data-testid='context-item-info-artist']",
    "[data-testid='context-item-info-subtitles']",
    "[data-testid='context-item-info-subtitle']",
    "[data-testid='track-info-artists']",
    "[data-testid$='-byline']",
    "a[href*='/artist/']",
    ".encore-text-body-small"
  ];
  const WIDGET_TRACKLINK_SELS = [
    "a[data-testid='now-playing-track-link']",
    "a[data-testid='context-item-info-title'][href*='/track/']",
    "[data-testid='context-item-info-title'] a[href*='/track/']",
    "[data-testid='track-info-name'] a[href*='/track/']",
    "a[href*='/track/']"
  ];

  function queryFirst(sels, root) {
    const scope = root || document;
    for (const sel of sels) {
      const el = scope.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function readCleanText(el) {
    if (!el) return "";
    // اگر اسپاتیفای برای انیمیشن اسکرول متن را در aria-hidden="true" تکرار کرده باشد، فقط نسخهٔ اصلی را بخوان
    const hidden = el.querySelectorAll("[aria-hidden='true'], #fal-btn, #fal-popover, #fal-error-chip, .fal-translation");
    if (hidden.length > 0 && el.cloneNode) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll("[aria-hidden='true'], #fal-btn, #fal-popover, #fal-error-chip, .fal-translation").forEach((n) => n.remove());
      const cleaned = normText(clone.textContent);
      if (cleaned) return cleaned;
    }
    return normText(el.textContent);
  }

  function isInsideQueueOrCards(el) {
    if (!el || !el.closest) return false;
    return !!el.closest("#lyrify-native-card, #lyrify-full-view, #fal-btn, #fal-popover, #fal-error-chip, #fal-toast, [data-testid='lyrics-npv-section'], [data-testid='queue-panel'], .YobB51jI5MqFtV09iBY1");
  }

  function queryFirstVisible(sels, root) {
    const scope = root || document;
    for (const sel of sels) {
      const list = scope.querySelectorAll(sel);
      for (const el of list) {
        if (!isInsideQueueOrCards(el)) return el;
      }
    }
    return null;
  }

  function parseNowPlayingAria(aria, artistHint) {
    const raw = normText(aria);
    if (!raw) return null;
    const prefixMatch = raw.match(/^(?:Now playing:|در حال پخش:)\s*(.+)$/i);
    if (!prefixMatch) return null;
    const body = normText(prefixMatch[1]);
    if (!body) return null;

    if (artistHint) {
      const ah = normText(artistHint);
      const lowBody = body.toLowerCase();
      for (const sep of [" by ", " اثر "]) {
        const needle = sep + ah.toLowerCase();
        if (lowBody.endsWith(needle) && body.length > needle.length) {
          return {
            title: normText(body.slice(0, body.length - needle.length)),
            artist: ah
          };
        }
      }
    }

    const split = body.match(/^(.+)\s+(?:by|اثر)\s+(.+)$/i);
    if (split) {
      return {
        title: normText(split[1]),
        artist: normText(split[2])
      };
    }
    return null;
  }

  function readSidebarTrackInfo() {
    const rs = findRightSidebar();
    if (!rs) return { trackId: "", title: "", artist: "" };
    const viewport = rs.querySelector("[data-overlayscrollbars-viewport]") || rs.querySelector(".os-viewport") || rs;
    const cardsBox = viewport.querySelector(".YobB51jI5MqFtV09iBY1");

    function inHeaderScope(el) {
      if (!el || isInsideQueueOrCards(el)) return false;
      if (cardsBox && cardsBox.contains(el)) return false;
      const href = el.getAttribute && (el.getAttribute("href") || "");
      if (href && /^\/(playlist|album|collection|user|show|genre)\b/i.test(href)) return false;
      return true;
    }

    let trackId = "";
    let title = "";
    let artist = "";

    const headerScope = viewport.querySelector(".D7OEPKy5xCQIi_jeGX1p") || viewport;
    const tSelectors = [
      "[data-testid='context-item-info-title']",
      "a[href*='/track/']",
      ".encore-text-title-small"
    ];
    for (const sel of tSelectors) {
      const list = headerScope.querySelectorAll(sel);
      for (const el of list) {
        if (!inHeaderScope(el)) continue;
        const txt = readCleanText(el);
        if (!txt) continue;
        // اگر عنصر .encore-text-title-small درون لینک پلی‌لیست/آلبوم است رد کن
        const parentAnchor = el.closest && el.closest("a[href]");
        const href = (el.getAttribute && el.getAttribute("href")) || (parentAnchor && parentAnchor.getAttribute("href")) || "";
        if (href && /^\/(playlist|album|collection|user|show|genre)\b/i.test(href)) continue;
        if (href) {
          const m = href.match(/\/track\/([A-Za-z0-9]+)/);
          if (m) trackId = m[1];
        }
        title = txt;
        break;
      }
      if (title) break;
    }

    const aSelectors = [
      "[data-testid='context-item-info-artist']",
      "[data-testid='context-item-info-subtitles']",
      "a[href*='/artist/']",
      ".encore-text-body-small"
    ];
    for (const sel of aSelectors) {
      const list = headerScope.querySelectorAll(sel);
      for (const el of list) {
        if (!inHeaderScope(el)) continue;
        const txt = readCleanText(el);
        if (txt && txt !== title) {
          artist = txt;
          break;
        }
      }
      if (artist) break;
    }

    return { trackId, title, artist };
  }

  function readSongInfo() {
    let trackId = "";
    let title = "";
    let artist = "";

    // ۱. اولویت اول: ویجت اصلی نوار پخش پایین (now-playing-widget-v2 / now-playing-bar)
    const widget = queryFirst(WIDGET_SELS);
    if (widget) {
      const linkEl = queryFirst(WIDGET_TRACKLINK_SELS, widget);
      if (linkEl) {
        const m = (linkEl.getAttribute("href") || "").match(/\/track\/([A-Za-z0-9]+)/);
        if (m) trackId = m[1];
      }

      const tEl = queryFirst(WIDGET_TITLE_SELS, widget);
      const domTitle = tEl ? readCleanText(tEl) : "";
      const aEl = queryFirst(WIDGET_ARTIST_SELS, widget);
      const domArtist = aEl ? readCleanText(aEl) : "";

      let ariaRaw = widget.getAttribute("aria-label") || "";
      let parsed = parseNowPlayingAria(ariaRaw, domArtist);
      if (!parsed) {
        const innerAriaEl = widget.querySelector("[aria-label*='Now playing:'], [aria-label*='در حال پخش:']");
        if (innerAriaEl) {
          ariaRaw = innerAriaEl.getAttribute("aria-label") || "";
          parsed = parseNowPlayingAria(ariaRaw, domArtist);
        }
      }

      if (parsed) {
        title = parsed.title || domTitle;
        artist = parsed.artist || domArtist;
      } else {
        title = domTitle;
        artist = domArtist;
      }
    }

    // ۲. اولویت دوم: ناحیهٔ اعلام زندهٔ اسپاتیفای (live-region-*) — دقیقاً آهنگ در حال پخش را گزارش می‌دهد
    if (!title || !artist) {
      const liveEls = document.querySelectorAll("[id^='live-region'][aria-live], [role='status'][aria-live], [aria-live='polite'][role='status']");
      for (const el of liveEls) {
        const parsed = parseNowPlayingAria(el.textContent || "", artist);
        if (parsed && parsed.title) {
          if (!title) title = parsed.title;
          if (!artist) artist = parsed.artist;
          break;
        }
      }
    }

    // ۳. اولویت سوم: هدر آهنگ در سایدبار راست (بالای کارت لایریک — هرگز اسم پلی‌لیست/رادیو یا صف را برندار)
    if (!trackId || !title || !artist) {
      const sbInfo = readSidebarTrackInfo();
      if (!trackId && sbInfo.trackId) trackId = sbInfo.trackId;
      if (!title && sbInfo.title) title = sbInfo.title;
      if (!artist && sbInfo.artist) artist = sbInfo.artist;
    }

    return { trackId, title, artist };
  }

  /* ---------------- وضعیت ---------------- */

  const state = {
    settings: { enabled: true },
    trackId: "", title: "", artist: "", nowSig: "",
    songGen: 0,            // شمارندهٔ نسل آهنگ برای لغو ایمن پاسخ‌های قدیمی
    map: new Map(),        // متن خط اصلی -> ترجمهٔ فارسی
    lastReqKey: "",
    busy: false,
    status: "idle",        // idle | busy | searching | notfound | done | persian | error | off
    errorText: "",
    errorCode: "",
    errorSeverity: "red",
    errorUntil: 0,
    noLyricsTicks: 0,
    forceOnce: false,      // ترجمهٔ اجباری: پرچم «ترجمهٔ مجدد» از پاپ‌آپ (عبور از تشخیص فارسی)
    forceRetranslate: false, // عبور از کشِ background هنگام «ترجمهٔ مجدد»
    inflightSong: null,    // آهنگی که درخواستش در جریان است (برای لغو)
    gatherTimer: 0, sweepTimer: 0,
    fallbackCheckedSig: "",
    fallbackSource: "LRCLIB",
    fallbackItems: [], fallbackLines: [],
    lastActiveIdx: -1,
    extractedCardColor: null,
    extractedInactiveColor: null,
    extractedGradient: null
  };

  /* ---------------- ابزار ---------------- */

  const shared = (typeof globalThis !== "undefined" && globalThis.TYshared)
    || (typeof window !== "undefined" && window.TYshared) || null;

  /* آیا متن از پیش فارسی است؟ (منطق در shared/detect.js — با حروف مختص هر
   * زبان، نه کل بلوک عربیِ یونی‌کد که عربی/اردو/کردی را هم می‌گیرد) */
  function looksPersian(text) {
    return shared ? shared.looksPersian(text) : false;
  }

  function normText(s) { return (s || "").replace(/\s+/g, " ").trim(); }

  function hashStr(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(16).padStart(8, "0");
  }

  function isTranslatable(t) {
    return t.length > 0 && /[\p{L}\p{N}]/u.test(t) && !/^[♪♫~\-–—*.° ]+$/.test(t);
  }

  function readFirstText(sels) {
    for (const sel of sels) {
      const el = document.querySelector(sel);
      const t = el && el.textContent;
      if (t && normText(t)) return normText(t);
    }
    return "";
  }

  function isUiChromeText(t) {
    const low = normText(t).toLowerCase();
    if (!low) return true;
    return /^(?:lyrics|ترجمه|show more|show less|more|less|full screen|fullscreen|expand|close|synced|unsynced|lyrics provided by.*)$/i.test(low);
  }

  function looksLikeNoLyricsError(text) {
    const low = normText(text).toLowerCase();
    if (!low) return false;
    return /(?:couldn['’]t load the lyrics|don['’]t have the lyrics|looks like we don['’]t have|sign in to see|monthly.*limit|you['’]ve reached|not available for this song|lyrics aren['’]t available|لایریک.*(?:پیدا نشد|موجود نیست|خطا))/i.test(low);
  }

  function findNativeNpvLines(root) {
    const scope = root || document;
    const secs = Array.from(scope.querySelectorAll("[data-testid='lyrics-npv-section']")).filter(
      (s) => !s.closest("#lyrify-native-card, #lyrify-full-view") && isElementVisible(s, 80, 40)
    );
    if (!secs.length) return [];

    const out = [];
    for (const sec of secs) {
      const explicit = Array.from(sec.querySelectorAll(LINE_SEL)).filter(isVisibleRealLyricLine);
      if (explicit.length) {
        explicit.forEach((el) => out.push(el));
        continue;
      }

      const rawText = getOriginalText(sec);
      if (looksLikeNoLyricsError(rawText)) continue;

      // اگر خطوط کارت آبیِ اسپاتیفای بدون data-testid رندر شده‌اند، فقط بلوک‌های برگی خط متن را پیدا کن
      const headerHeading = findNativeLyricsHeading(sec);
      const candidates = Array.from(sec.querySelectorAll("div, p, button, li"));
      for (const el of candidates) {
        if (el.closest("#lyrify-native-card, #lyrify-full-view, #fal-btn, #fal-popover, #fal-error-chip, #fal-toast, header, h1, h2, h3, .fal-translation, .fal-npv-header-row")) continue;
        if (headerHeading && (el === headerHeading || el.contains(headerHeading))) continue;
        if (el.querySelector(".fal-npv-header-row, h1, h2, h3, h4")) continue;
        if (el.getAttribute("aria-hidden") === "true") continue;
        if (!isLayoutVisible(el, 16, 8)) continue;

        const hasNestedBlockWithText = Array.from(el.querySelectorAll("div, p, button, li, h1, h2, h3, h4, h5, h6")).some((sub) => {
          if (sub.id === "fal-btn" || sub.id === "fal-popover" || sub.id === "fal-error-chip" || (sub.closest && sub.closest("#fal-btn, #fal-popover, #fal-error-chip"))) return false;
          if (sub.classList && sub.classList.contains("fal-translation")) return false;
          if (sub.getAttribute("aria-hidden") === "true") return false;
          return isTranslatable(getOriginalText(sub));
        });
        if (hasNestedBlockWithText) continue;

        const t = getOriginalText(el);
        if (!isTranslatable(t) || t.length > 220 || isUiChromeText(t) || looksLikeNoLyricsError(t)) continue;
        out.push(el);
      }
    }
    return out;
  }

  function lyricEls() {
    const seen = new Set();
    const out = [];
    document.querySelectorAll(LINE_SEL).forEach((el) => {
      if (!seen.has(el)) { seen.add(el); out.push(el); }
    });
    findNativeNpvLines(document).forEach((el) => {
      if (!seen.has(el)) { seen.add(el); out.push(el); }
    });
    return out;
  }

  function gatherSourceEls() {
    const all = lyricEls();
    const native = all.filter((el) => isVisibleRealLyricLine(el));
    if (native.length) return native;
    const cardLines = all.filter((el) => el.closest("#lyrify-native-card"));
    if (cardLines.length) return cardLines;
    return all.filter((el) => el.closest("#lyrify-full-view"));
  }

  /* پیام خطای خوانا — اولویت نمایش مستقیماً زیر دکمهٔ ترجمه (و کلیک روی خود پیام = تلاش مجدد) */
  let toastTimer = 0;
  function showToast(text) {
    if (text) state.errorText = text;
    const b = document.getElementById("fal-btn") || toggleBtnEl;
    if (b && b.isConnected && state.status === "error") {
      updateErrorChip();
      if (popoverOpen) renderPopoverState();
      return;
    }
    let t = document.getElementById("fal-toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "fal-toast";
      t.title = "برای تلاش مجدد کلیک کن";
      t.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        t.classList.remove("show");
        retryTranslationNow();
      });
      getOverlayRoot().appendChild(t);
    }
    t.textContent = text;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 10000);
  }

  function sendMessage(msg) {
    try {
      const r = api.runtime.sendMessage(msg);
      return (r && typeof r.then === "function") ? r : Promise.resolve(r);
    } catch (e) { return Promise.reject(e); }
  }

  const TR_FONT_STACKS = {
    vazirmatn: '"Vazirmatn", "Segoe UI", Tahoma, sans-serif',
    noto: '"Noto Sans Arabic", "Segoe UI", Tahoma, sans-serif',
    system: '"Segoe UI", Tahoma, Arial, sans-serif'
  };

  function getColorMode(cfg) {
    const m = (cfg || state.settings || {}).translationColorMode;
    return (m === "auto" || m === "contrast") ? m : "custom";
  }

  function colorApi() {
    return (typeof globalThis !== "undefined" && globalThis.LyrifyColors) ? globalThis.LyrifyColors : null;
  }

  function resolveLineColorRgb(el) {
    const cu = colorApi();
    if (!cu || !el) return null;
    try {
      const cs = window.getComputedStyle(el);
      const direct = cu.parseColorRgb(cs.color);
      if (direct) return direct;
      const children = el.querySelectorAll("span, p, div");
      for (const ch of children) {
        if (ch.classList && ch.classList.contains("fal-translation")) continue;
        const txt = (ch.textContent || "").trim();
        if (!txt) continue;
        const cRgb = cu.parseColorRgb(window.getComputedStyle(ch).color);
        if (cRgb) return cRgb;
      }
      const cssAct = cu.parseColorRgb(cs.getPropertyValue("--lyrics-color-active"));
      if (cssAct) return cssAct;
    } catch (e) {}
    return null;
  }

  function resolveBgColorRgb(el) {
    const cu = colorApi();
    if (!cu) return [24, 24, 24];
    let node = el;
    for (let i = 0; i < 10 && node && node !== document.documentElement; i++) {
      try {
        const cs = window.getComputedStyle(node);
        const bg = cu.parseColorRgb(cs.backgroundColor);
        if (bg) return bg;
        const cssBg = cu.parseColorRgb(cs.getPropertyValue("--lyrics-color-background"));
        if (cssBg) return cssBg;
      } catch (e) {}
      node = node.parentElement;
    }
    if (state.extractedCardColor) {
      const ext = cu.parseColorRgb(state.extractedCardColor);
      if (ext) return ext;
    }
    return [24, 24, 24];
  }

  function applyLineColorMode(el, div) {
    if (!el || !div) return;
    const mode = getColorMode();
    if (mode === "custom") {
      div.style.removeProperty("--lyrify-line-color");
      return;
    }
    const cu = colorApi();
    const lineRgb = resolveLineColorRgb(el);
    if (mode === "auto") {
      if (cu && lineRgb) {
        div.style.setProperty("--lyrify-line-color", cu.rgbToHex(lineRgb));
      } else {
        div.style.removeProperty("--lyrify-line-color");
      }
      return;
    }
    // contrast: رنگ متضاد / مکمل خوانا نسبت به رنگ متن اصلی و پس‌زمینهٔ کارت
    if (cu) {
      const bgRgb = resolveBgColorRgb(el);
      const satRaw = Number((state.settings || {}).translationContrastSaturation);
      const satPct = (state.settings && state.settings.translationContrastSaturation !== undefined && !isNaN(satRaw))
        ? Math.max(0, Math.min(150, Math.round(satRaw)))
        : 100;
      const compHex = cu.computeComplementaryColor(lineRgb || [255, 255, 255], bgRgb, satPct);
      div.style.setProperty("--lyrify-line-color", compHex);
    } else {
      div.style.setProperty("--lyrify-line-color", "#ffd166");
    }
  }

  function syncAllLineColors() {
    document.querySelectorAll(".fal-translation").forEach((div) => {
      if (div.parentElement) applyLineColorMode(div.parentElement, div);
    });
  }

  function applyTranslationAppearance(s) {
    const cfg = s || state.settings || {};
    const root = document.documentElement;
    if (!root || !root.style) return;

    const fontMode = cfg.translationFont || "spotify";
    let fontVal = "inherit";
    if (fontMode === "custom") {
      const clean = String(cfg.translationFontCustom || "").trim().replace(/["';{}]/g, "");
      if (clean) fontVal = `"${clean}", SpotifyMixUI, SpotifyMixUI-Arab, "Segoe UI", Tahoma, sans-serif`;
    } else if (TR_FONT_STACKS[fontMode]) {
      fontVal = TR_FONT_STACKS[fontMode];
    }

    const pctRaw = Number(cfg.translationSizePercent);
    const pct = (cfg.translationSizePercent === undefined || cfg.translationSizePercent === null || cfg.translationSizePercent === "" || isNaN(pctRaw))
      ? 75
      : Math.max(30, Math.min(150, Math.round(pctRaw)));
    const sizeVal = pct + "%";

    const colorMode = getColorMode(cfg);
    root.dataset.lyrifyColorMode = colorMode;
    const customHex = String(cfg.translationColor || "#ffffaa").trim() || "#ffffaa";

    const opRaw = Number(cfg.translationOpacity);
    const op = isNaN(opRaw) ? 85 : Math.max(40, Math.min(100, Math.round(opRaw)));

    root.style.setProperty("--lyrify-tr-font", fontVal);
    root.style.setProperty("--lyrify-tr-size", sizeVal);
    root.style.setProperty("--lyrify-tr-color", customHex);
    root.style.setProperty("--lyrify-tr-opacity", String(op / 100));
    syncAllLineColors();
  }

  async function loadSettings() {
    try {
      const r = await sendMessage({ type: "getPublicSettings" });
      if (r && r.ok && r.settings) {
        state.settings = r.settings;
        applyTranslationAppearance(state.settings);
      }
    } catch (e) { /* background در دسترس نیست */ }
  }

  function getOriginalText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".fal-translation, #fal-btn, #fal-popover, #fal-error-chip").forEach((n) => n.remove());
    return normText(clone.textContent);
  }

  /* ---------------- تزریق ترجمه زیر خط اصلی ---------------- */

  function injectOne(el) {
    if (!el) return;
    const text = getOriginalText(el);
    const h = text ? hashStr(text) : "";
    const existing = el.querySelector(":scope > .fal-translation");
    const fa = text ? state.map.get(text) : undefined;
    if (fa === undefined) {
      if (existing) existing.remove();
      delete el.dataset.faText;
      return;
    }
    if (el.dataset.faText === h && existing) {
      if (existing.textContent !== fa) existing.textContent = fa;
      applyLineColorMode(el, existing);
      return; // همان خط با ترجمهٔ به‌روز قبلاً تزریق شده
    }

    if (existing) existing.remove();
    el.dataset.faText = h;

    const div = document.createElement("div");
    div.className = "fal-translation";
    div.dir = "rtl";
    div.textContent = fa;
    try {
      const cs = window.getComputedStyle(el);
      if (cs.direction === "rtl") div.classList.add("fal-rtl-line");
      if (el.closest && el.closest("[data-testid='lyrics-npv-section']")) {
        if (cs.display && cs.display.includes("flex") && cs.flexDirection && cs.flexDirection.startsWith("row")) {
          el.style.setProperty("flex-direction", "column", "important");
          el.style.setProperty("align-items", "flex-start", "important");
        }
      }
    } catch (e) {}
    el.appendChild(div);
    applyLineColorMode(el, div);
  }

  let isSweeping = false;
  let sweepQueued = false;

  function sweep() {
    if (!state.settings.enabled || isSweeping) return;
    isSweeping = true;
    try {
      lyricEls().forEach(injectOne);
    } finally {
      isSweeping = false;
    }
  }

  function queueInstantSweep() {
    if (!state.settings.enabled || !state.map.size || sweepQueued) return;
    sweepQueued = true;
    const run = () => {
      sweepQueued = false;
      sweep();
    };
    if (typeof queueMicrotask === "function") queueMicrotask(run);
    else Promise.resolve().then(run);
  }

  function isLyrifyOnlyMutation(m) {
    const rawTarget = m.target;
    const target = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (target && target.closest && target.closest("#lyrify-native-card, #lyrify-full-view, #fal-btn, #fal-popover, #fal-error-chip, #fal-toast, [data-testid='playback-position'], [data-testid='playback-progressbar']")) {
      return true;
    }
    if (target && target.classList && target.classList.contains("fal-translation")) return true;
    const isLyrifyNode = (n) => n && n.nodeType === 1 && (
      n.id === "fal-btn" || n.id === "fal-popover" || n.id === "fal-error-chip" || n.id === "fal-toast" || n.id === "lyrify-native-card" || n.id === "lyrify-full-view" ||
      (n.classList && n.classList.contains("fal-translation"))
    );
    if (m.addedNodes && m.addedNodes.length) {
      let allLyrify = true;
      for (let i = 0; i < m.addedNodes.length; i++) {
        if (!isLyrifyNode(m.addedNodes[i])) { allLyrify = false; break; }
      }
      if (allLyrify && (!m.removedNodes || !m.removedNodes.length)) return true;
    }
    return false;
  }

  /* Spotify گاهی خط‌ها را از نو می‌سازد (اسکرول مجازی/تمام‌صفحه)؛
   * با کشِ در حافظه، در همان فریمِ پیش از رندر (microtask) بازنویسی می‌کنیم تا انگلیسیِ بدون ترجمه چشمک نزند. */
  const restoreObserver = new MutationObserver((mutations) => {
    if (isSweeping) return;
    let hasRelevant = false;
    for (let i = 0; i < mutations.length; i++) {
      if (!isLyrifyOnlyMutation(mutations[i])) {
        hasRelevant = true;
        break;
      }
    }
    if (!hasRelevant) return;

    const btnNow = document.getElementById("fal-btn") || toggleBtnEl;
    if (
      (wasDockedInSpotifyToolbar || (btnNow && btnNow.classList.contains("fal-idle-hidden"))) &&
      (!btnNow || !btnNow.isConnected || btnNow.parentElement === document.documentElement || btnNow.parentElement === document.body)
    ) {
      scheduleWakePlace();
    }

    if (state.settings.enabled && state.map.size > 0) {
      queueInstantSweep();
    }

    if (state.sweepTimer) return;
    state.sweepTimer = setTimeout(() => {
      state.sweepTimer = 0;
      sweep();
      if (!state.busy &&
          state.status !== "persian" &&
          state.status !== "off" &&
          Date.now() > state.errorUntil) {
        const els = gatherSourceEls();
        const real = els.map(getOriginalText).filter(isTranslatable);
        if (real.length >= 2 && (state.status === "notfound" || !state.map.size || real.some((t) => !state.map.has(t)))) {
          if (state.status === "notfound") state.status = "idle";
          scheduleGather(250);
        }
      }
    }, 280);
  });

  function clearInjected() {
    document.querySelectorAll(".fal-translation").forEach((n) => n.remove());
    lyricEls().forEach((el) => { delete el.dataset.faText; });
  }

  /* ---------------- چرخهٔ ترک: تشخیص تغییر آهنگ ---------------- */

  function isLayoutVisible(el, minW, minH) {
    if (!el || !el.isConnected) return false;
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width >= (minW || 1) && r.height >= (minH || 1);
    } catch (e) {
      return false;
    }
  }

  function isElementVisible(el, minW, minH) {
    if (!el || !el.isConnected) return false;
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width >= (minW || 1) && r.height >= (minH || 1);
    } catch (e) {
      return false;
    }
  }

  function isCardVisiblyRendered(card) {
    if (!card || !card.isConnected) return false;
    return isElementVisible(card, 140, 40);
  }

  function findRightSidebar() {
    const candidates = [
      ...document.querySelectorAll("[data-testid='NPV_Panel_OpenDiv']"),
      ...document.querySelectorAll("aside[aria-label='Now playing view']"),
      ...document.querySelectorAll("aside[aria-label*='Now playing' i]"),
      ...document.querySelectorAll("[data-testid='right-sidebar']"),
      ...document.querySelectorAll(".Root__right-sidebar")
    ];
    for (const el of candidates) {
      if (el.querySelector("nav, [data-testid='rootlist-container']")) continue;
      if (isElementVisible(el, 160, 160)) return el;
    }

    const asides = Array.from(document.querySelectorAll("aside, [role='complementary']"));
    for (let i = asides.length - 1; i >= 0; i--) {
      const el = asides[i];
      if (el.closest("[data-testid='now-playing-bar'], footer[data-testid='now-playing-bar']")) continue;
      if (el.querySelector("nav, [data-testid='rootlist-container'], [aria-label*='Your Library'], [aria-label*='کتابخانه']")) {
        continue;
      }
      if (
        el.querySelector("[data-testid='context-item-info-title'], [data-testid='cover-art-image'], [data-testid*='lyrics'], .YobB51jI5MqFtV09iBY1, .hBu1dzpHunsLI149874p, [data-overlayscrollbars-viewport]") &&
        isElementVisible(el, 160, 160)
      ) {
        return el;
      }
    }
    for (const el of candidates) {
      if (el && el.isConnected) return el;
    }
    return null;
  }

  function isVisibleRealLyricLine(el) {
    if (!el || el.closest("#lyrify-native-card, #lyrify-full-view, #fal-btn, #fal-popover, #fal-error-chip, #fal-toast")) return false;
    if (!isElementVisible(el, 10, 6)) return false;
    const t = normText(el.textContent || "");
    return t.length > 0;
  }

  function hasRealNativeLyrics(root) {
    const scope = root || document;
    const explicitLines = Array.from(scope.querySelectorAll(LINE_SEL)).filter(isVisibleRealLyricLine);
    if (explicitLines.length >= 2) return true;
    const npvLines = findNativeNpvLines(scope);
    if (npvLines.length >= 2) return true;
    return false;
  }

  function pollNowPlaying() {
    const rs = findRightSidebar();
    const existingCard = document.getElementById("lyrify-native-card");
    const hasNative = hasRealNativeLyrics(rs || document);

    // اگر کارت رسمی اسپاتیفای ظاهر شد، کارت جایگزین تکراری را فوراً جمع کن و ترجمه را به همان کارت رسمی منتقل کن
    if (hasNative && (existingCard || (state.fallbackLines && state.fallbackLines.length))) {
      dismissFallbackUI();
      sweep();
      if (!state.busy && gatherSourceEls().length) scheduleGather(120);
    } else if (!hasNative && state.fallbackLines && state.fallbackLines.length) {
      // اگر سایدبار راست بعداً باز شد یا کارت به‌خاطر رندر مجدد اسپاتیفای جدا/مخفی شد، فوراً بازگردانی کن
      if (rs && (!existingCard || !existingCard.isConnected || !rs.contains(existingCard) || !isCardVisiblyRendered(existingCard))) {
        renderFallbackLyrics(state.fallbackItems, state.fallbackLines);
      }
    }
    placeToggleButton();

    const info = readSongInfo();
    const trackId = info.trackId;
    const title = info.title;
    const artist = info.artist;
    const sig = trackId + "\u00a7" + title + "\u00a7" + artist;
    if (sig === state.nowSig) return;
    if (!title && !trackId) return; // در حال گذر بین صفحه‌ها

    // اگر همان ترک و عنوان است و فقط نام خواننده با تأخیر پر شد، در صورت موفق‌بودن وضعیت فعلی کارت را خراب نکن
    if (trackId && trackId === state.trackId && title && title === state.title && (state.status !== "notfound" || !artist)) {
      state.artist = artist;
      state.nowSig = sig;
      return;
    }

    state.nowSig = sig;
    state.trackId = trackId;
    state.title = title;
    state.artist = artist;
    onSongChange();
  }

  let syncInterval = null;

  function stopSync() {
    if (syncInterval) {
      clearInterval(syncInterval);
      syncInterval = null;
    }
  }

  function parseMmSs(str) {
    if (!str) return NaN;
    const parts = String(str).trim().split(":").map(Number);
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      return parts[0] * 60 + parts[1];
    }
    if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    return NaN;
  }

  function getTotalDurationSeconds() {
    const durEl = document.querySelector("[data-testid='playback-duration']");
    if (durEl) {
      const s = parseMmSs(durEl.textContent);
      if (!isNaN(s) && s > 0) return s;
    }
    const slider = document.querySelector("[data-testid='playback-progressbar'] [role='slider'], [data-testid='playback-progressbar'] input[type='range']");
    if (slider) {
      const rawMax = parseFloat(slider.getAttribute("aria-valuemax") || slider.max || "");
      if (!isNaN(rawMax) && rawMax > 0) {
        return rawMax > 10800 ? rawMax / 1000 : rawMax;
      }
    }
    return NaN;
  }

  function seekSpotifyToSeconds(targetSec) {
    if (typeof targetSec !== "number" || isNaN(targetSec) || targetSec < 0) return false;
    const totalSec = getTotalDurationSeconds();
    if (isNaN(totalSec) || totalSec <= 0) return false;

    const ratio = Math.max(0, Math.min(0.995, targetSec / totalSec));
    const bar = document.querySelector("[data-testid='progress-bar']")
      || document.querySelector("[data-testid='progress-bar-background']")
      || document.querySelector("[data-testid='playback-progressbar']");
    if (!bar) return false;

    const rect = bar.getBoundingClientRect();
    if (!rect || rect.width < 20) return false;

    const clientX = rect.left + rect.width * ratio;
    const clientY = rect.top + rect.height / 2;
    const baseOpts = { bubbles: true, cancelable: true, view: window, clientX, clientY, button: 0 };

    try {
      if (typeof PointerEvent === "function") {
        bar.dispatchEvent(new PointerEvent("pointerdown", { ...baseOpts, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      }
      bar.dispatchEvent(new MouseEvent("mousedown", { ...baseOpts, buttons: 1 }));
      if (typeof PointerEvent === "function") {
        bar.dispatchEvent(new PointerEvent("pointerup", { ...baseOpts, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      }
      bar.dispatchEvent(new MouseEvent("mouseup", { ...baseOpts, buttons: 0 }));
      bar.dispatchEvent(new MouseEvent("click", { ...baseOpts, buttons: 0 }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function bindLineSeek(lineEl, item, idx) {
    if (!lineEl || !item || typeof item.time !== "number" || item.time < 0) return;
    lineEl.dataset.time = String(item.time);
    lineEl.classList.add("fal-clickable");
    lineEl.addEventListener("click", () => {
      const sel = window.getSelection && window.getSelection();
      if (sel && String(sel).trim().length > 0) return;
      const t = parseFloat(lineEl.dataset.time);
      if (!isNaN(t) && t >= 0 && seekSpotifyToSeconds(t)) {
        state.lastActiveIdx = idx;
        updateActiveLines(idx);
      }
    });
  }

  function startSync(items) {
    stopSync();
    if (!items || !items.length) return;
    syncInterval = setInterval(() => {
      const posEl = document.querySelector("[data-testid='playback-position']");
      if (!posEl) return;
      const curSec = parseMmSs(posEl.textContent);
      if (isNaN(curSec)) return;

      let activeIdx = -1;
      for (let i = 0; i < items.length; i++) {
        if (items[i].time !== -1 && items[i].time <= curSec + 0.3) {
          activeIdx = i;
        } else if (items[i].time > curSec + 0.3) {
          break;
        }
      }

      if (activeIdx !== state.lastActiveIdx) {
        state.lastActiveIdx = activeIdx;
        updateActiveLines(activeIdx);
      }
    }, 250);
  }

  function smoothScrollTo(container, targetTop, durationMs) {
    if (!container) return;
    const maxTop = Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
    const goal = Math.max(0, Math.min(maxTop, targetTop));
    if (container._falScrollRaf) {
      cancelAnimationFrame(container._falScrollRaf);
      container._falScrollRaf = 0;
    }
    const start = container.scrollTop || 0;
    const diff = goal - start;
    if (Math.abs(diff) < 2 || !durationMs || typeof requestAnimationFrame !== "function") {
      container.scrollTop = goal;
      return;
    }
    const t0 = performance.now();
    function step(now) {
      const elapsed = now - t0;
      const p = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - p, 3);
      container.scrollTop = start + diff * eased;
      if (p < 1) {
        container._falScrollRaf = requestAnimationFrame(step);
      } else {
        container._falScrollRaf = 0;
      }
    }
    container._falScrollRaf = requestAnimationFrame(step);
  }

  function updateActiveLines(activeIdx, instant) {
    const card = document.getElementById("lyrify-native-card");
    const linesContainer = card ? card.querySelector(".lyrify-lines-container") : null;
    const cardLines = card ? card.querySelectorAll(".lyrify-line-item") : [];
    cardLines.forEach((el, idx) => {
      el.classList.remove("fal-active", "fal-passed", "fal-inactive");
      if (idx === activeIdx) {
        el.classList.add("fal-active");
        if (linesContainer) {
          const prevEl = idx > 0 ? cardLines[idx - 1] : null;
          const targetTop = idx <= 1 ? 0 : (prevEl ? prevEl.offsetTop : el.offsetTop);
          if (instant) linesContainer.scrollTop = targetTop;
          else smoothScrollTo(linesContainer, targetTop, 380);
        }
      } else if (activeIdx >= 0 && idx < activeIdx) {
        el.classList.add("fal-passed");
      } else {
        el.classList.add("fal-inactive");
      }
    });

    const full = document.getElementById("lyrify-full-view");
    const fullLines = full ? full.querySelectorAll(".lyrify-full-line") : [];
    fullLines.forEach((el, idx) => {
      el.classList.remove("fal-active", "fal-passed", "fal-inactive");
      if (idx === activeIdx) {
        el.classList.add("fal-active");
        const targetTop = Math.max(0, el.offsetTop + (el.offsetHeight * 0.5) - Math.round(full.clientHeight * 0.33));
        if (instant) full.scrollTop = targetTop;
        else smoothScrollTo(full, targetTop, 450);
      } else if (activeIdx >= 0 && idx < activeIdx) {
        el.classList.add("fal-passed");
      } else {
        el.classList.add("fal-inactive");
      }
    });
    if (getColorMode() !== "custom") {
      syncAllLineColors();
    }
  }

  let sidebarObserver = null;
  let sidebarPlaceTimer = 0;
  let isPlacingCard = false;

  function stopSidebarObserver() {
    if (sidebarPlaceTimer) {
      clearTimeout(sidebarPlaceTimer);
      sidebarPlaceTimer = 0;
    }
    if (sidebarObserver) {
      sidebarObserver.disconnect();
      sidebarObserver = null;
    }
  }

  function isVerticalContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === "flex" && cs.flexDirection && cs.flexDirection.startsWith("row")) {
        return false;
      }
      if (cs.display === "inline-flex" || cs.display === "inline") {
        return false;
      }
    } catch (e) {}
    return true;
  }

  function isUsableTargetContainer(el, minW) {
    if (!el || el.nodeType !== 1 || el.id === "lyrify-native-card") return false;
    if (!isVerticalContainer(el)) return false;
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const w = el.getBoundingClientRect().width || el.clientWidth || 0;
      if (w > 0 && w < (minW || 160)) return false;
    } catch (e) {}
    return true;
  }

  function nextNonCardSibling(el) {
    let cur = el ? el.nextElementSibling : null;
    while (cur && cur.id === "lyrify-native-card") cur = cur.nextElementSibling;
    return cur;
  }

  function firstNonCardChild(el) {
    let cur = el ? el.firstElementChild : null;
    while (cur && cur.id === "lyrify-native-card") cur = cur.nextElementSibling;
    return cur;
  }

  function findCardsTarget(rightSidebar) {
    if (!rightSidebar) return null;

    const viewport = rightSidebar.querySelector("[data-overlayscrollbars-viewport]")
      || rightSidebar.querySelector(".os-viewport")
      || rightSidebar;

    const minContainerW = Math.max(160, ((viewport.getBoundingClientRect && viewport.getBoundingClientRect().width) || 260) * 0.65);

    // اگر خود اسپاتیفای واقعاً خطوط لایریک رسمی را در بخش NPV نمایش می‌دهد، کارت جایگزین لازم نیست
    if (hasRealNativeLyrics(viewport)) {
      return { hasNativeLyrics: true };
    }

    // ۱. هدف دقیق کلاس کانتینر کارت‌های پایین در DOM فعلی اسپاتیفای
    const cardsBox = viewport.querySelector(".YobB51jI5MqFtV09iBY1");
    if (isUsableTargetContainer(cardsBox, minContainerW)) {
      return {
        container: cardsBox,
        beforeEl: firstNonCardChild(cardsBox)
      };
    }

    // ۲. والد مشترک ساختار عنوان (.D7OEPKy5xCQIi_jeGX1p) و کارت‌ها (.YobB51jI5MqFtV09iBY1)
    const mainWrap = viewport.querySelector(".hBu1dzpHunsLI149874p");
    if (mainWrap) {
      const headerBlock = mainWrap.querySelector(".D7OEPKy5xCQIi_jeGX1p");
      const nextFromHeader = nextNonCardSibling(headerBlock);
      if (isUsableTargetContainer(nextFromHeader, minContainerW)) {
        return {
          container: nextFromHeader,
          beforeEl: firstNonCardChild(nextFromHeader)
        };
      }
      const secondChild = mainWrap.children[1] && mainWrap.children[1].id === "lyrify-native-card"
        ? mainWrap.children[2]
        : mainWrap.children[1];
      if (isUsableTargetContainer(secondChild, minContainerW)) {
        return {
          container: secondChild,
          beforeEl: firstNonCardChild(secondChild)
        };
      }
      if (headerBlock && isUsableTargetContainer(mainWrap, minContainerW)) {
        return {
          container: mainWrap,
          beforeEl: nextFromHeader
        };
      }
    }

    // ۳. روش پشتیبان ساختاری: جستجوی کارت‌های پایین (بدون اشتباه گرفتن لینک‌های «Next in queue» با هدر آهنگ)
    const anchor = Array.from(viewport.querySelectorAll("h2, h3, [data-testid]")).find(el => {
      if (el.closest("#lyrify-native-card")) return false;
      const tid = el.getAttribute("data-testid") || "";
      if (tid.includes("about-the-artist") || tid.includes("credits") || tid.includes("merch") || tid.includes("related")) return true;
      const t = (el.textContent || "").trim();
      return t.startsWith("Related") || t.startsWith("About the artist") || t.startsWith("Credits")
        || t.startsWith("Next in queue") || t.startsWith("On tour") || t.startsWith("Merch")
        || t.startsWith("درباره") || t.startsWith("ویدیو") || t.startsWith("دست‌اندرکاران") || t.startsWith("بعدی در صف");
    });

    if (anchor) {
      let curr = anchor;
      while (curr && curr.parentElement && curr.parentElement !== viewport && curr.parentElement !== rightSidebar) {
        const parent = curr.parentElement;
        const hasTrackHeader = !!parent.querySelector("[data-testid='context-item-info-title'], [data-testid='cover-art-image']");
        if (!hasTrackHeader && parent.children.length >= 1 && isUsableTargetContainer(parent, minContainerW)) {
          let topCardsContainer = parent;
          while (topCardsContainer.parentElement &&
                 topCardsContainer.parentElement !== viewport &&
                 topCardsContainer.parentElement !== rightSidebar &&
                 !topCardsContainer.parentElement.querySelector("[data-testid='context-item-info-title'], [data-testid='cover-art-image']") &&
                 isUsableTargetContainer(topCardsContainer.parentElement, minContainerW)) {
            topCardsContainer = topCardsContainer.parentElement;
          }
          if (isUsableTargetContainer(topCardsContainer, minContainerW) && topCardsContainer !== viewport) {
            return {
              container: topCardsContainer,
              beforeEl: firstNonCardChild(topCardsContainer)
            };
          }
        }
        if (hasTrackHeader && parent.children.length >= 2 && isUsableTargetContainer(parent, minContainerW)) {
          return {
            container: parent,
            beforeEl: curr
          };
        }
        curr = parent;
      }
    }

    // ۴. روش پشتیبان ساختاری بدون وابستگی به نام کلاس‌های تصادفی
    let contentRoot = Array.from(viewport.children).find(ch =>
      ch.tagName === "DIV" && ch.id !== "lyrify-native-card" && !(ch.className || "").includes("os-scrollbar") && isUsableTargetContainer(ch, minContainerW)
    );
    while (contentRoot && contentRoot.children.length === 1 && contentRoot.firstElementChild.tagName === "DIV" && contentRoot.firstElementChild.id !== "lyrify-native-card" && isUsableTargetContainer(contentRoot.firstElementChild, minContainerW)) {
      contentRoot = contentRoot.firstElementChild;
    }
    if (contentRoot) {
      const headerEl = contentRoot.querySelector("[data-testid='context-item-info-title'], [data-testid='cover-art-image']");
      if (headerEl) {
        let headerBlock = headerEl;
        while (headerBlock && headerBlock.parentElement !== contentRoot) {
          headerBlock = headerBlock.parentElement;
        }
        if (headerBlock && headerBlock.parentElement === contentRoot) {
          const nextSibling = nextNonCardSibling(headerBlock);
          if (isUsableTargetContainer(nextSibling, minContainerW) && !nextSibling.querySelector("[data-testid='context-item-info-title']")) {
            return {
              container: nextSibling,
              beforeEl: firstNonCardChild(nextSibling)
            };
          }
          return {
            container: contentRoot,
            beforeEl: nextSibling
          };
        }
      }
    }

    // ۵. پشتیبان نهایی: یافتن نزدیک‌ترین کانتینر تمام‌عرض عمودی داخل سایدبار (نه کادر کوچک عنوان یا کاور)
    const anyHeaderAnchor = viewport.querySelector("[data-testid='context-item-info-title'], [data-testid='cover-art-image'], img[src*='scdn.co']");
    if (anyHeaderAnchor) {
      let block = anyHeaderAnchor;
      while (block.parentElement && block.parentElement !== viewport && block.parentElement !== rightSidebar) {
        const p = block.parentElement;
        if (isUsableTargetContainer(p, minContainerW) && p.querySelector("[data-testid='context-item-info-title']") && p.children.length >= 2) {
          return {
            container: p,
            beforeEl: nextNonCardSibling(block)
          };
        }
        block = p;
      }
      if (isUsableTargetContainer(viewport, minContainerW)) {
        return {
          container: viewport,
          beforeEl: nextNonCardSibling(block)
        };
      }
    }

    return null;
  }

  function placeCardAfterArtwork(card, rightSidebar) {
    if (!card || !rightSidebar || isPlacingCard) return;
    if (!rightSidebar.isConnected) {
      const freshRs = findRightSidebar();
      if (!freshRs) return;
      rightSidebar = freshRs;
    }

    const target = findCardsTarget(rightSidebar);
    if (!target) return;

    if (target.hasNativeLyrics) {
      if (card.parentElement) card.remove();
      return;
    }

    const { container, beforeEl } = target;
    if (!container) return;

    // اگر کارت همین الان دقیقاً در جای درستش است، هیچ تغییری در DOM نده
    if (card.parentElement === container) {
      if (!beforeEl || beforeEl === card || card.nextElementSibling === beforeEl) {
        return;
      }
    }

    const wasDetached = !card.isConnected;
    isPlacingCard = true;
    try {
      if (beforeEl && beforeEl.parentElement === container && beforeEl !== card) {
        container.insertBefore(card, beforeEl);
      } else if (!container.contains(card)) {
        container.prepend(card);
      }

      const comp = window.getComputedStyle(container);
      const gapVal = parseFloat(comp.rowGap || comp.gap || "0");
      card.style.setProperty("margin", gapVal > 0 ? "0" : "0 0 16px 0", "important");
      card.style.setProperty("width", "100%", "important");
      card.style.setProperty("flex-shrink", "0", "important");
      card.style.setProperty("box-sizing", "border-box", "important");
      card.style.setProperty("border-radius", "8px", "important");
      card.style.setProperty("padding", "16px", "important");
    } catch (e) {
    } finally {
      isPlacingCard = false;
    }

    if (wasDetached && card.isConnected) {
      if (state.map.size) sweep();
      else if (!state.busy && state.status === "idle" && card.querySelector(".lyrify-line-item")) {
        scheduleGather(200);
      }
    }
  }

  function observeSidebar(card, rightSidebar) {
    stopSidebarObserver();
    sidebarObserver = new MutationObserver((mutations) => {
      if (isPlacingCard) return;
      // تغییرات داخل خود کارت لایریک را نادیده بگیر
      let outsideChange = false;
      for (let i = 0; i < mutations.length; i++) {
        if (!card.contains(mutations[i].target)) {
          outsideChange = true;
          break;
        }
      }
      if (!outsideChange) return;

      // اگر سایدبار قبلی از DOM جدا شده، به سایدبار جدید وصل شو
      if (!rightSidebar.isConnected) {
        const freshRs = findRightSidebar();
        if (freshRs) {
          placeCardAfterArtwork(card, freshRs);
          observeSidebar(card, freshRs);
        } else {
          stopSidebarObserver();
        }
        return;
      }

      // اگر کارت رسمی لایریک اسپاتیفای هم‌زمان رندر شد، کارت جایگزین باید برداشته شود
      if (hasRealNativeLyrics(rightSidebar)) {
        dismissFallbackUI();
        sweep();
        if (!state.busy && gatherSourceEls().length) scheduleGather(120);
        return;
      }

      // فقط اگر کارت متصل، قابل مشاهده و داخل کانتینر قطعی کارت‌ها در صدر قرار دارد نیازی به جابجایی نیست
      if (card.isConnected && isCardVisiblyRendered(card) && card.parentElement) {
        const p = card.parentElement;
        if (p.classList.contains("YobB51jI5MqFtV09iBY1") && p.firstElementChild === card) {
          return;
        }
      }

      clearTimeout(sidebarPlaceTimer);
      sidebarPlaceTimer = setTimeout(() => {
        sidebarPlaceTimer = 0;
        const activeRs = rightSidebar.isConnected ? rightSidebar : findRightSidebar();
        if (activeRs) placeCardAfterArtwork(card, activeRs);
      }, 150);
    });
    sidebarObserver.observe(rightSidebar, { childList: true, subtree: true });
  }

  function removeFallbackUI() {
    stopSidebarObserver();
    const card = document.getElementById("lyrify-native-card");
    const full = document.getElementById("lyrify-full-view");
    const btn = document.getElementById("fal-btn") || toggleBtnEl;
    const rootFallback = document.documentElement || document.body;
    if (btn && ((card && card.contains(btn)) || (full && full.contains(btn)))) {
      rootFallback.appendChild(btn);
    }
    if (popoverEl && ((card && card.contains(popoverEl)) || (full && full.contains(popoverEl)))) {
      rootFallback.appendChild(popoverEl);
    }
    if (errorChipEl && ((card && card.contains(errorChipEl)) || (full && full.contains(errorChipEl)))) {
      rootFallback.appendChild(errorChipEl);
    }
    if (card) card.remove();
    if (full) full.remove();
    placeToggleButton(btn);
  }

  function dismissFallbackUI() {
    stopSync();
    state.fallbackItems = [];
    state.fallbackLines = [];
    if (state.status === "notfound") state.status = "idle";
    removeFallbackUI();
    placeToggleButton();
  }

  function readSpotifyNativeColors() {
    const styled = document.querySelector("[style*='--lyrics-color-background']");
    if (!styled) return null;
    try {
      const cs = window.getComputedStyle(styled);
      const bg = cs.getPropertyValue("--lyrics-color-background").trim();
      const inact = cs.getPropertyValue("--lyrics-color-inactive").trim();
      const act = cs.getPropertyValue("--lyrics-color-active").trim();
      const passed = cs.getPropertyValue("--lyrics-color-passed").trim();
      if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
        return { cardColor: bg, inactiveColor: inact || "rgba(215,215,215,0.75)", activeColor: act || "#ffffff", passedColor: passed || "#ffffff" };
      }
    } catch (e) {}
    return null;
  }

  function applyColorsToElements(card, fullView, colors) {
    if (!colors) return;
    if (card) {
      card.style.setProperty("--lyrics-color-background", colors.cardColor);
      card.style.setProperty("background", colors.cardColor, "important");
      if (colors.inactiveColor) card.style.setProperty("--lyrics-color-inactive", colors.inactiveColor);
      if (colors.activeColor) card.style.setProperty("--lyrics-color-active", colors.activeColor);
      if (colors.passedColor) card.style.setProperty("--lyrics-color-passed", colors.passedColor);
    }
    if (fullView) {
      if (colors.gradient) {
        fullView.style.setProperty("background", colors.gradient, "important");
      } else if (colors.cardColor) {
        fullView.style.setProperty("background", colors.cardColor, "important");
      }
      if (colors.inactiveColor) fullView.style.setProperty("--lyrics-color-inactive", colors.inactiveColor);
      if (colors.activeColor) fullView.style.setProperty("--lyrics-color-active", colors.activeColor);
      if (colors.passedColor) fullView.style.setProperty("--lyrics-color-passed", colors.passedColor);
    }
    if (getColorMode() !== "custom") {
      syncAllLineColors();
    }
    placeToggleButton();
  }

  function findCoverImageEl() {
    return document.querySelector("[data-testid='cover-art-image']")
      || document.querySelector("[data-testid='now-playing-widget-v2'] img[src*='scdn.co']")
      || document.querySelector("[data-testid^='now-playing-widget'] img[src*='scdn.co']")
      || document.querySelector("aside[aria-label='Now playing bar'] img[src*='scdn.co']")
      || document.querySelector("aside img[src*='i.scdn.co/image/']")
      || document.querySelector("aside img[src*='scdn.co']")
      || document.querySelector("[data-testid^='now-playing-widget'] img");
  }

  function preloadCoverColor() {
    const nativeColors = readSpotifyNativeColors();
    if (nativeColors) {
      state.extractedCardColor = nativeColors.cardColor;
      state.extractedInactiveColor = nativeColors.inactiveColor;
      return;
    }
    const imgEl = findCoverImageEl();
    if (imgEl && imgEl.src) {
      sendMessage({ type: "extractCoverColor", imageUrl: imgEl.src }).then(res => {
        if (res && res.ok && res.result) {
          state.extractedCardColor = res.result.cardColor;
          state.extractedInactiveColor = res.result.inactiveColor;
          state.extractedGradient = res.result.gradient;
          const card = document.getElementById("lyrify-native-card");
          const full = document.getElementById("lyrify-full-view");
          applyColorsToElements(card, full, {
            cardColor: state.extractedCardColor,
            inactiveColor: state.extractedInactiveColor,
            gradient: state.extractedGradient
          });
        }
      }).catch(() => {});
    }
  }

  async function applyCardDynamicColor(card, fullView) {
    const nativeColors = readSpotifyNativeColors();
    if (nativeColors) {
      state.extractedCardColor = nativeColors.cardColor;
      state.extractedInactiveColor = nativeColors.inactiveColor;
    }

    if (state.extractedCardColor) {
      applyColorsToElements(card, fullView, {
        cardColor: state.extractedCardColor,
        inactiveColor: state.extractedInactiveColor,
        gradient: state.extractedGradient
      });
      return;
    }

    const imgEl = findCoverImageEl();
    if (imgEl && imgEl.src) {
      try {
        const res = await sendMessage({ type: "extractCoverColor", imageUrl: imgEl.src });
        if (res && res.ok && res.result) {
          state.extractedCardColor = res.result.cardColor;
          state.extractedInactiveColor = res.result.inactiveColor;
          state.extractedGradient = res.result.gradient;
          applyColorsToElements(card, fullView, res.result);
          return;
        }
      } catch (e) {}
    }

    applyColorsToElements(card, fullView, {
      cardColor: "rgba(55, 54, 31, 1)",
      inactiveColor: "rgba(207, 207, 179, 1)",
      gradient: "linear-gradient(180deg, rgb(66, 65, 37) 0%, rgb(30, 29, 17) 100%)"
    });
  }

  function applySpotifyTypography(card, fullView) {
    try {
      const nativeLyricSample = document.querySelector("[data-testid='lyrics-line']:not(.lyrify-line-item):not(.lyrify-full-line), [data-testid='fullscreen-lyric']");
      const nativeLyricFont = nativeLyricSample ? (window.getComputedStyle(nativeLyricSample).fontFamily || "").trim() : "";
      const rootStyle = window.getComputedStyle(document.documentElement);
      const bodyStyle = window.getComputedStyle(document.body);
      const titleStack = rootStyle.getPropertyValue("--encore-title-font-stack").trim()
        || bodyStyle.getPropertyValue("--encore-title-font-stack").trim();
      const displayEl = document.querySelector("main h1, [class*='encore-text-display'], [class*='encore-text-title'], aside h1, aside h2");
      const displayFont = displayEl ? (window.getComputedStyle(displayEl).fontFamily || "").trim() : "";
      const trackSample = document.querySelector("[data-testid='context-item-info-title']");
      const trackFont = trackSample ? (window.getComputedStyle(trackSample).fontFamily || "").trim() : "";
      const bodyStack = rootStyle.getPropertyValue("--encore-body-font-stack").trim()
        || bodyStyle.getPropertyValue("--encore-body-font-stack").trim();
      const bodyFont = (bodyStyle.fontFamily || "").trim();
      const fontStack = nativeLyricFont || titleStack || displayFont || bodyStack || trackFont || bodyFont || "";
      if (fontStack) {
        if (card) card.style.setProperty("--lyrify-font-family", fontStack);
        if (fullView) fullView.style.setProperty("--lyrify-font-family", fontStack);
      }
    } catch (e) {}
  }

  function formatSourceLabel(src) {
    const s = String(src || "lrclib").toLowerCase();
    if (s === "lrclib") return "LRCLIB";
    if (s === "netease") return "NetEase";
    if (s === "kugou") return "KuGou";
    if (s === "lyrics.ovh" || s === "lyricsovh") return "Lyrics.ovh";
    return s.toUpperCase();
  }

  function renderFallbackLyrics(items, lines, source) {
    state.fallbackItems = items;
    state.fallbackLines = lines;
    if (source) state.fallbackSource = formatSourceLabel(source);
    const sourceText = "(" + (state.fallbackSource || "LRCLIB") + ")";

    const rightSidebar = findRightSidebar();

    if (rightSidebar) {
      const targetCheck = findCardsTarget(rightSidebar);
      if (targetCheck && targetCheck.hasNativeLyrics) {
        dismissFallbackUI();
        return;
      }

      let card = document.getElementById("lyrify-native-card");
      if (!card) {
        card = document.createElement("div");
        card.id = "lyrify-native-card";

        const header = document.createElement("div");
        header.className = "lyrify-card-header";
        header.innerHTML = `
          <div class="lyrify-card-title-wrap">
            <span class="lyrify-card-title">Lyrics</span>
            <span class="lyrify-source-tag"></span>
          </div>
          <div class="lyrify-header-actions">
            <button class="lyrify-expand-btn" title="بزرگ‌نمایی" type="button">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                <path d="M1.5 2A1.5 1.5 0 0 0 0 3.5v9A1.5 1.5 0 0 0 1.5 14h13a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 14.5 2h-13zm0 1.5h13v9h-13v-9z"/>
              </svg>
            </button>
            <button class="lyrify-card-fs-btn" title="تمام‌صفحه" type="button">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>
              </svg>
            </button>
          </div>
        `;
        header.querySelector(".lyrify-expand-btn").addEventListener("click", () => {
          openFullView(state.fallbackItems, state.fallbackLines, false);
        });
        header.querySelector(".lyrify-card-fs-btn").addEventListener("click", () => {
          openFullView(state.fallbackItems, state.fallbackLines, true);
        });
        card.appendChild(header);

        const linesContainer = document.createElement("div");
        linesContainer.className = "lyrify-lines-container";
        card.appendChild(linesContainer);

        const showMoreBtn = document.createElement("button");
        showMoreBtn.className = "lyrify-show-more-btn";
        showMoreBtn.type = "button";
        showMoreBtn.textContent = "Show more";
        showMoreBtn.addEventListener("click", () => {
          const isExp = card.classList.toggle("expanded");
          showMoreBtn.textContent = isExp ? "Show less" : "Show more";
        });
        card.appendChild(showMoreBtn);

        placeCardAfterArtwork(card, rightSidebar);
        observeSidebar(card, rightSidebar);
      } else {
        placeCardAfterArtwork(card, rightSidebar);
      }

      const tagEl = card.querySelector(".lyrify-source-tag");
      if (tagEl) tagEl.textContent = sourceText;

      applySpotifyTypography(card, null);
      applyCardDynamicColor(card, null);

      const linesContainer = card.querySelector(".lyrify-lines-container");
      linesContainer.innerHTML = "";
      lines.forEach((txt, idx) => {
        const lineEl = document.createElement("div");
        lineEl.className = "lyrify-line-item";
        lineEl.setAttribute("data-testid", "lyrics-line");
        lineEl.dataset.lineIdx = idx;
        lineEl.textContent = txt;
        if (items && items[idx]) bindLineSeek(lineEl, items[idx], idx);
        linesContainer.appendChild(lineEl);
      });
    }

    startSync(items);
    sweep();
    updateActiveLines(state.lastActiveIdx, true);
    placeToggleButton();
  }

  function updateFullViewBounds(full) {
    if (!full) return;
    const isNativeFs = document.fullscreenElement === full || document.mozFullScreenElement === full || document.webkitFullscreenElement === full;
    full.classList.toggle("is-browser-fullscreen", !!isNativeFs);
    if (isNativeFs) {
      full.style.setProperty("--lyrify-full-top", "0px");
      full.style.setProperty("--lyrify-full-bottom", "0px");
      return;
    }
    let topPx = 0;
    let bottomPx = 0;
    const topNav = document.querySelector("[data-testid='global-nav-bar'], .Root__globalNav, header");
    if (topNav) {
      const r = topNav.getBoundingClientRect();
      if (r.height > 10 && r.bottom > 0 && r.bottom < 140) {
        topPx = Math.max(0, Math.floor(r.bottom));
      }
    }
    const bar = queryFirst(["aside[aria-label='Now playing bar']", "footer[data-testid='now-playing-bar']", "[data-testid='now-playing-bar']", ".Root__now-playing-bar"]);
    if (bar) {
      const r = bar.getBoundingClientRect();
      if (r.height > 20 && r.top > window.innerHeight * 0.5 && r.top <= window.innerHeight) {
        bottomPx = Math.max(0, Math.floor(window.innerHeight - r.top));
      }
    }
    full.style.setProperty("--lyrify-full-top", topPx + "px");
    full.style.setProperty("--lyrify-full-bottom", bottomPx + "px");
  }

  function toggleFullElement(full) {
    if (!full) return;
    const active = document.fullscreenElement || document.mozFullScreenElement || document.webkitFullscreenElement;
    if (active) {
      const exitFn = document.exitFullscreen || document.mozCancelFullScreen || document.webkitExitFullscreen;
      if (exitFn) exitFn.call(document).catch(() => {});
    } else {
      const reqFn = full.requestFullscreen || full.mozRequestFullScreen || full.webkitRequestFullscreen;
      if (reqFn) {
        Promise.resolve(reqFn.call(full)).catch(() => {});
      }
    }
  }

  function closeFullView() {
    const full = document.getElementById("lyrify-full-view");
    if (!full) return;
    const active = document.fullscreenElement || document.mozFullScreenElement || document.webkitFullscreenElement;
    if (active === full) {
      const exitFn = document.exitFullscreen || document.mozCancelFullScreen || document.webkitExitFullscreen;
      if (exitFn) exitFn.call(document).catch(() => {});
    }
    if (full._onResize) window.removeEventListener("resize", full._onResize);
    if (full._onFsChange) {
      document.removeEventListener("fullscreenchange", full._onFsChange);
      document.removeEventListener("webkitfullscreenchange", full._onFsChange);
      document.removeEventListener("mozfullscreenchange", full._onFsChange);
    }
    const btn = document.getElementById("fal-btn") || toggleBtnEl;
    const rootFallback = document.documentElement || document.body;
    if (btn && full.contains(btn)) {
      rootFallback.appendChild(btn);
    }
    if (popoverEl && full.contains(popoverEl)) {
      rootFallback.appendChild(popoverEl);
    }
    if (errorChipEl && full.contains(errorChipEl)) {
      rootFallback.appendChild(errorChipEl);
    }
    full.remove();
    placeToggleButton(btn);
  }

  function openFullView(items, lines, enterBrowserFullscreen) {
    let full = document.getElementById("lyrify-full-view");
    if (full) {
      if (enterBrowserFullscreen) {
        toggleFullElement(full);
      } else {
        closeFullView();
      }
      return;
    }
    const useLines = (lines && lines.length) ? lines : state.fallbackLines;
    if (!useLines || !useLines.length) return;

    full = document.createElement("div");
    full.id = "lyrify-full-view";
    full.innerHTML = `
      <div class="lyrify-full-topbar">
        <div class="lyrify-full-source">Lyrics<span></span></div>
        <div class="lyrify-full-controls">
          <button class="lyrify-fullscreen-btn" type="button" title="تمام‌صفحه">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>
            </svg>
          </button>
          <button class="lyrify-close-btn" type="button" title="بستن">✕</button>
        </div>
      </div>
      <div class="lyrify-full-inner"></div>
    `;
    const srcSpan = full.querySelector(".lyrify-full-source span");
    if (srcSpan) srcSpan.textContent = "(" + (state.fallbackSource || "LRCLIB") + ")";
    document.body.appendChild(full);

    updateFullViewBounds(full);
    full._onResize = () => updateFullViewBounds(full);
    full._onFsChange = () => updateFullViewBounds(full);
    window.addEventListener("resize", full._onResize);
    document.addEventListener("fullscreenchange", full._onFsChange);
    document.addEventListener("webkitfullscreenchange", full._onFsChange);
    document.addEventListener("mozfullscreenchange", full._onFsChange);

    full.querySelector(".lyrify-fullscreen-btn").addEventListener("click", () => toggleFullElement(full));
    full.querySelector(".lyrify-close-btn").addEventListener("click", () => closeFullView());

    applySpotifyTypography(null, full);
    applyCardDynamicColor(null, full);

    const useItems = (items && items.length) ? items : state.fallbackItems;
    const inner = full.querySelector(".lyrify-full-inner");
    useLines.forEach((txt, idx) => {
      const lineEl = document.createElement("div");
      lineEl.className = "lyrify-full-line";
      lineEl.setAttribute("data-testid", "lyrics-line");
      lineEl.dataset.lineIdx = idx;
      lineEl.textContent = txt;
      if (useItems && useItems[idx]) bindLineSeek(lineEl, useItems[idx], idx);
      inner.appendChild(lineEl);
    });

    sweep();
    updateActiveLines(state.lastActiveIdx, true);
    placeToggleButton();
    if (enterBrowserFullscreen) toggleFullElement(full);
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (popoverOpen) {
        closePopover();
        return;
      }
      const full = document.getElementById("lyrify-full-view");
      if (full) closeFullView();
    }
  });

  document.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest && e.target.closest("[data-testid='lyrics-button']");
    if (btn) {
      const full = document.getElementById("lyrify-full-view");
      if (full) {
        closeFullView();
      } else if (state.fallbackItems && state.fallbackItems.length) {
        openFullView(state.fallbackItems, state.fallbackLines, false);
      }
    }
  });

  function onSongChange() {
    state.songGen++;
    state.busy = false;
    stopSync();
    stopSidebarObserver();
    removeFallbackUI();
    if (state.inflightSong) {
      try { sendMessage({ type: "abort", song: state.inflightSong, reason: "song-changed" }).catch(() => {}); } catch (e) {}
      state.inflightSong = null;
    }
    state.map = new Map();
    state.lastReqKey = "";
    state.status = "idle";
    state.errorText = "";
    state.errorCode = "";
    state.errorSeverity = "red";
    state.errorUntil = 0;
    state.noLyricsTicks = 0;
    state.forceOnce = false;
    state.forceRetranslate = false;
    state.fallbackItems = [];
    state.fallbackLines = [];
    state.fallbackCheckedSig = "";
    state.fallbackSource = "LRCLIB";
    state.lastActiveIdx = -1;
    state.extractedCardColor = null;
    state.extractedInactiveColor = null;
    state.extractedGradient = null;
    preloadCoverColor();
    clearInjected();
    setStatus("idle");
    scheduleGather(600);
  }

  function scheduleGather(delay) {
    clearTimeout(state.gatherTimer);
    state.gatherTimer = setTimeout(gatherAndTranslate, delay);
  }

  async function gatherAndTranslate() {
    if (!state.settings.enabled) { setStatus("off"); return; }
    if (state.busy) { scheduleGather(1500); return; }
    if (Date.now() < state.errorUntil) { setStatus("error"); return; }

    const myGen = state.songGen;
    const els = gatherSourceEls();
    const texts = els.map(getOriginalText);
    const real = texts.filter(isTranslatable);

    if (!els.length || real.length < 2) {
      const rsScope = findRightSidebar();
      const onMainLyrics = !!(window.location && window.location.pathname && window.location.pathname.startsWith("/lyrics"));
      if (hasRealNativeLyrics(onMainLyrics ? document : (rsScope || document))) {
        dismissFallbackUI();
        return;
      }
      if (state.fallbackLines && state.fallbackLines.length && rsScope) {
        renderFallbackLyrics(state.fallbackItems, state.fallbackLines);
        scheduleGather(200);
        return;
      }
      const songInfo = readSongInfo();
      const checkKey = (songInfo.trackId || "") + "|" + (songInfo.title || "") + "|" + (songInfo.artist || "");
      if (songInfo.title && state.fallbackCheckedSig === checkKey) {
        setStatus(state.map.size ? "done" : (state.status === "notfound" ? "notfound" : "idle"));
        return;
      }
      if (++state.noLyricsTicks >= 1) {
        if (songInfo.title) {
          setStatus("searching");
          try {
            state.noLyricsTicks = 0;
            const extRes = await sendMessage({ type: "fetchExternalLyrics", song: { title: songInfo.title, artist: songInfo.artist } });
            if (myGen !== state.songGen) return;
            if (extRes && !extRes.ok && extRes.error) {
              state.errorText = extRes.error;
              state.errorCode = extRes.code || "";
              state.errorUntil = Date.now() + 30000;
              setStatus("error");
              showToast(extRes.error);
              return;
            }
            if (extRes && extRes.ok) {
              state.fallbackCheckedSig = checkKey;
              if (extRes.result && extRes.result.lines && extRes.result.lines.length) {
                const res = extRes.result;
                renderFallbackLyrics(res.items || [], res.lines, res.source);
                if (res.lines.length >= 2) {
                  scheduleGather(120);
                }
                return;
              }
              setStatus("notfound");
              return;
            }
          } catch (err) {
            if (myGen !== state.songGen) return;
          }
        }
        setStatus(state.map.size ? "done" : "idle");
        return;
      }
      scheduleGather(700);
      return;
    }
    state.noLyricsTicks = 0;

    // اگر کارت رسمی لایریک اسپاتیفای الان حاضر است اما کارت جایگزین هنوز در صفحه مانده، برش‌دار
    if (document.getElementById("lyrify-native-card") && hasRealNativeLyrics(findRightSidebar() || document)) {
      dismissFallbackUI();
    }

    // آهنگ فارسی رد می‌شود — مگر آن‌که کاربر از پاپ‌آپ «ترجمهٔ مجدد» زده باشد
    const forced = state.forceOnce;
    state.forceOnce = false;
    if (!forced && looksPersian(real.join(" "))) { setStatus("persian"); return; }

    const linesToSend = [];
    const seenLine = new Set();
    for (const t of real) {
      if (!seenLine.has(t) && !state.map.has(t)) {
        seenLine.add(t);
        linesToSend.push(t);
      }
    }
    if (state.map.size && !linesToSend.length) {
      setStatus("done", true);
      sweep();
      return;
    }

    const song = {
      trackId: state.trackId,
      title: state.title,
      artist: state.artist,
      lyricsHash: hashStr(linesToSend.join("\n"))
    };
    const reqKey = (song.trackId || song.title) + ":" + song.lyricsHash;
    if (reqKey === state.lastReqKey && state.map.size) {
      setStatus("done", true);
      sweep();
      return;
    }
    state.lastReqKey = reqKey;

    state.busy = true;
    setStatus("busy", linesToSend.length);
    state.inflightSong = song;
    const forceRetranslate = !!state.forceRetranslate;
    state.forceRetranslate = false;
    let wdTimer = 0;
    try {
      const watchdog = new Promise((_, rej) => {
        wdTimer = setTimeout(() => rej(new Error("watchdog")), 130000);
      });
      const r = await Promise.race([
        sendMessage({ type: "translate", song, lines: linesToSend, force: forceRetranslate }),
        watchdog
      ]);
      if (myGen !== state.songGen) return;
      if (pollSig() !== state.nowSig) {
        setStatus("idle");
        scheduleGather(300);
        return;
      }
      if (!r || !r.ok) {
        if (r && (r.code === "canceled" || r.code === "canceled-by-user" || r.code === "song-changed")) {
          setStatus("idle");
          scheduleGather(800);
          return;
        }
        state.errorText = (r && r.error) || "خطای ناشناخته";
        state.errorCode = (r && r.code) || "";
        state.errorUntil = Date.now() + 60000;
        setStatus("error");
        showToast(state.errorText);
        return;
      }
      r.lines.forEach((fa, i) => { if (i < linesToSend.length) state.map.set(linesToSend[i], fa); });
      state.errorCode = "";
      setStatus("done", r.fromCache);
      sweep();
    } catch (e) {
      if (myGen !== state.songGen) return;
      if (pollSig() !== state.nowSig) {
        setStatus("idle");
        scheduleGather(300);
        return;
      }
      const isWd = String((e && e.message) || e) === "watchdog";
      state.errorCode = isWd ? "watchdog" : "";
      state.errorText = isWd
        ? "پاسخی از موتور ترجمه دریافت نشد — احتمالاً سرور پرووایدر از این شبکه در دسترس نیست (فیلتر/تحریم؟). با VPN یا پرووایدر/مدل دیگر امتحان کن؛ برای تلاش مجدد کلیک کن"
        : String((e && e.message) || e);
      state.errorUntil = Date.now() + 60000;
      setStatus("error");
      showToast(state.errorText);
    } finally {
      clearTimeout(wdTimer);
      if (myGen === state.songGen) {
        state.busy = false;
        state.inflightSong = null;
      }
    }
  }

  function pollSig() {
    const info = readSongInfo();
    return info.trackId + "\u00a7" + info.title + "\u00a7" + info.artist;
  }

  /* ---------------- دکمهٔ آیکن ترجمه، منوی سریع و چیپ خطا ---------------- */

  const SVG_NS = "http://www.w3.org/2000/svg";
  let toggleBtnEl = null;
  let activeBtnMode = "fal-mode-float-bl";
  let btnPointerDownAt = 0;
  let popoverEl = null;
  let popoverOpen = false;
  let errorChipEl = null;
  let popoverRefs = null;
  let popoverModels = [];
  let popoverModelsLoading = false;
  let popoverSizeSaveTimer = 0;
  let overlayResizeBound = false;
  let wasDockedInSpotifyToolbar = false;
  let toolbarWakeTimer = 0;

  function getOverlayRoot() {
    return document.fullscreenElement
      || document.mozFullScreenElement
      || document.webkitFullscreenElement
      || document.documentElement
      || document.body;
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
    }
    return el;
  }

  function createTranslateIcon() {
    const svg = svgEl("svg", {
      viewBox: "0 0 24 24",
      width: 15,
      height: 15,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.9,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      class: "fal-ico",
      "aria-hidden": "true"
    });
    svg.appendChild(svgEl("path", { d: "m5 8 6 6" }));
    svg.appendChild(svgEl("path", { d: "m4 14 6-6 2-3" }));
    svg.appendChild(svgEl("path", { d: "M2 5h12" }));
    svg.appendChild(svgEl("path", { d: "M7 2h1" }));
    svg.appendChild(svgEl("path", { d: "m22 22-5-10-5 10" }));
    svg.appendChild(svgEl("path", { d: "M14 18h6" }));
    return svg;
  }

  function createLoaderIcon() {
    const svg = svgEl("svg", {
      viewBox: "0 0 24 24",
      width: 18,
      height: 18,
      fill: "none",
      class: "fal-loader-svg",
      "aria-hidden": "true"
    });
    svg.appendChild(svgEl("circle", {
      cx: 12,
      cy: 12,
      r: 8.5,
      stroke: "currentColor",
      "stroke-width": 2,
      class: "fal-loader-ring"
    }));
    svg.appendChild(svgEl("path", {
      d: "M12 3.5a8.5 8.5 0 0 1 8.5 8.5",
      stroke: "currentColor",
      "stroke-width": 2.3,
      "stroke-linecap": "round",
      class: "fal-loader-arc"
    }));
    svg.appendChild(svgEl("circle", {
      cx: 12,
      cy: 12,
      r: 2.1,
      fill: "currentColor",
      class: "fal-loader-core"
    }));
    return svg;
  }

  function createAlertIcon() {
    const svg = svgEl("svg", {
      viewBox: "0 0 24 24",
      width: 16,
      height: 16,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2.1,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      class: "fal-alert-svg",
      "aria-hidden": "true"
    });
    svg.appendChild(svgEl("path", {
      d: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
    }));
    svg.appendChild(svgEl("line", { x1: 12, y1: 9.2, x2: 12, y2: 13.6 }));
    svg.appendChild(svgEl("circle", { cx: 12, cy: 16.9, r: 0.9, fill: "currentColor", stroke: "none" }));
    return svg;
  }

  function classifyErrorSeverity(kind, code, text) {
    if (kind === "notfound") return "yellow";
    const c = String(code || "").toLowerCase();
    const t = String(text || "").toLowerCase();
    if (c === "no-key" || c === "disabled" || c === "no-lyrics" || /کلید\s*api\s*تنظیم\s*نشده/.test(t)) {
      return "yellow";
    }
    if (
      /^(?:http-429|http-500|http-502|http-503|http-504|request-timeout|deadline-exceeded|watchdog|network)$/.test(c) ||
      /\b(?:429|500|502|503|504|timeout|rate|quota)\b/.test(t) ||
      /(?:سهمیه|شلوغ|مهلت|پاسخی از موتور|اتصال به سرور|چند لحظه|فیلتر|تحریم)/.test(t)
    ) {
      return "orange";
    }
    return "red";
  }

  function createGearIcon() {
    const svg = svgEl("svg", {
      viewBox: "0 0 24 24",
      width: 15,
      height: 15,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.9,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    });
    svg.appendChild(svgEl("circle", { cx: 12, cy: 12, r: 3 }));
    svg.appendChild(svgEl("path", {
      d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
    }));
    return svg;
  }

  function createRetranslateIcon() {
    const svg = svgEl("svg", {
      viewBox: "0 0 24 24",
      width: 13,
      height: 13,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    });
    svg.appendChild(svgEl("path", { d: "M21 12a9 9 0 1 1-2.64-6.36" }));
    svg.appendChild(svgEl("polyline", { points: "21 3 21 9 15 9" }));
    return svg;
  }

  function createPowerIcon() {
    const svg = svgEl("svg", {
      viewBox: "0 0 24 24",
      width: 13,
      height: 13,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2.1,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    });
    svg.appendChild(svgEl("path", { d: "M12 2v10" }));
    svg.appendChild(svgEl("path", { d: "M18.36 6.64a9 9 0 1 1-12.73 0" }));
    return svg;
  }

  function ensureBtnIcon(b) {
    if (!b) return;
    if (
      b.querySelector(".fal-layer-ico svg.fal-ico") &&
      b.querySelector(".fal-layer-loader svg.fal-loader-svg") &&
      b.querySelector(".fal-layer-alert svg.fal-alert-svg")
    ) {
      return;
    }
    while (b.firstChild) b.removeChild(b.firstChild);
    const icoLayer = document.createElement("span");
    icoLayer.className = "fal-layer fal-layer-ico";
    icoLayer.setAttribute("aria-hidden", "true");
    icoLayer.appendChild(createTranslateIcon());

    const loaderLayer = document.createElement("span");
    loaderLayer.className = "fal-layer fal-layer-loader";
    loaderLayer.setAttribute("aria-hidden", "true");
    loaderLayer.appendChild(createLoaderIcon());

    const alertLayer = document.createElement("span");
    alertLayer.className = "fal-layer fal-layer-alert";
    alertLayer.setAttribute("aria-hidden", "true");
    alertLayer.appendChild(createAlertIcon());

    b.appendChild(icoLayer);
    b.appendChild(loaderLayer);
    b.appendChild(alertLayer);
  }

  function updateFloatOffsets() {
    const root = document.documentElement;
    if (!root || !root.style) return;
    let bottomPx = 102;
    const bar = queryFirst(["aside[aria-label='Now playing bar']", "footer[data-testid='now-playing-bar']", "[data-testid='now-playing-bar']", ".Root__now-playing-bar"]);
    if (bar) {
      const r = bar.getBoundingClientRect();
      if (r.height > 20 && r.top > window.innerHeight * 0.45 && r.top <= window.innerHeight) {
        bottomPx = Math.max(88, Math.round((window.innerHeight - r.top) + 14));
      }
    }
    root.style.setProperty("--lyrify-float-bottom", bottomPx + "px");

    let topPx = 76;
    const topNav = document.querySelector("[data-testid='global-nav-bar'], .Root__globalNav");
    if (topNav) {
      const nr = topNav.getBoundingClientRect();
      if (nr.height > 10 && nr.bottom > 0 && nr.bottom < 140) {
        topPx = Math.max(18, Math.round(nr.bottom + 14));
      }
    }
    root.style.setProperty("--lyrify-float-top", topPx + "px");
  }

  function getGlobalNavBottom() {
    const topNav = document.querySelector("[data-testid='global-nav-bar'], .Root__globalNav");
    if (topNav && isElementVisible(topNav, 80, 12)) {
      const nr = topNav.getBoundingClientRect();
      if (nr.height > 10 && nr.bottom > 0 && nr.bottom < 140) {
        return nr.bottom;
      }
    }
    return 0;
  }

  function isSpotifyBottomChromeVisible() {
    const bar = queryFirst([
      "aside[aria-label='Now playing bar']",
      "footer[data-testid='now-playing-bar']",
      "[data-testid='now-playing-bar']",
      ".Root__now-playing-bar"
    ]);
    return !!(bar && isElementVisible(bar, 100, 24));
  }

  function getButtonLabelText(el) {
    if (!el) return "";
    return [
      el.getAttribute("data-testid") || "",
      el.getAttribute("aria-label") || "",
      el.getAttribute("title") || ""
    ].join(" ").toLowerCase();
  }

  function isPrimaryLyricsGroupBtn(el) {
    const label = getButtonLabelText(el);
    return /(?:show\s+artwork|hide\s+artwork|artwork|show\s+canvas|hide\s+canvas|canvas|switch\s+to\s+video|video|karaoke|sing|lyrics|control-button-npv|now\s+playing\s+view|control-button-queue|queue|لایریک|کارائوکه|متن\s+ترانه)/.test(label);
  }

  function isLyricsMicBtn(el) {
    const testId = (el.getAttribute("data-testid") || "").toLowerCase();
    if (testId === "lyrics-button" || testId.includes("lyrics")) return true;
    const label = [el.getAttribute("aria-label") || "", el.getAttribute("title") || ""].join(" ").toLowerCase();
    return /\blyrics\b|لایریک|متن\s+ترانه/.test(label);
  }

  function isWindowControlBtn(el) {
    const label = getButtonLabelText(el);
    return /(?:more\s+options|fullscreen-mode-button|fullscreen-button|full\s*screen|fullscreen|\bexpand\b|\bexit\b|تمام[\s‌]?صفحه|گزینه)/.test(label);
  }

  function getDirectChildContaining(container, target) {
    let cur = target;
    while (cur && cur.parentElement && cur.parentElement !== container) {
      cur = cur.parentElement;
    }
    return (cur && cur.parentElement === container) ? cur : null;
  }

  function getEffectiveAncestorOpacity(el) {
    if (!el || !el.isConnected) return 0;
    let op = 1;
    let node = el;
    for (let i = 0; i < 12 && node && node !== document.documentElement; i++) {
      try {
        const cs = window.getComputedStyle(node);
        const v = parseFloat(cs.opacity);
        if (Number.isFinite(v)) op *= v;
        if (cs.visibility === "hidden" || cs.display === "none") return 0;
      } catch (e) { break; }
      node = node.parentElement;
    }
    return op;
  }

  function isElAttachedInTopArea(el, vw, vh) {
    if (!el || !el.isConnected) return false;
    try {
      const r = el.getBoundingClientRect();
      // در حالت پنهان‌شدن خودکار نوار بالا (visibility:hidden / opacity:0 / اسلاید به بالا)، ابعاد واقعی یا کانتینر حفظ می‌شود
      if (r.width >= 12 && r.height >= 12) {
        return r.top >= -140 && r.top <= vh * 0.42 && r.left >= vw * 0.38;
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  function findSpotifyTopRightToolbar() {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const selectors = [
      "[data-testid='lyrics-button']",
      "[data-testid='control-button-npv']",
      "[data-testid='control-button-queue']",
      "button[aria-label*='Show artwork' i]",
      "button[aria-label*='Hide artwork' i]",
      "button[aria-label*='artwork' i]",
      "button[aria-label*='Show canvas' i]",
      "button[aria-label*='Hide canvas' i]",
      "button[aria-label*='canvas' i]",
      "button[aria-label*='video' i]",
      "button[aria-label*='karaoke' i]",
      "button[aria-label*='Lyrics' i]",
      "button[aria-label*='Now playing view' i]",
      "button[aria-label*='Queue' i]",
      "button[aria-label*='لایریک']",
      "button[aria-label*='کارائوکه']",
      "button[title*='Show artwork' i]",
      "button[title*='Show canvas' i]",
      "button[title*='Karaoke' i]",
      "button[title*='Lyrics' i]"
    ];
    const seen = new Set();
    const primaryBtns = [];
    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        if (el.id === "fal-btn") return;
        if (isWindowControlBtn(el) && !isLyricsMicBtn(el)) return;
        if (el.closest("#lyrify-full-view, #lyrify-native-card, #fal-popover, #fal-error-chip, [data-testid='global-nav-bar'], .Root__globalNav, [data-testid='now-playing-bar'], footer[data-testid='now-playing-bar'], aside[aria-label='Now playing bar'], .Root__now-playing-bar, [data-testid='NPV_Panel_OpenDiv'], aside[aria-label='Now playing view'], [data-testid='right-sidebar'], .Root__right-sidebar")) return;
        if (!isElAttachedInTopArea(el, vw, vh)) return;
        const r = el.getBoundingClientRect();
        if (r.height > 64) return;
        primaryBtns.push(el);
      });
    }
    if (!primaryBtns.length) return null;

    const lyricsBtn = primaryBtns.find(isLyricsMicBtn) || null;
    const seedBtns = lyricsBtn ? [lyricsBtn] : primaryBtns;

    let best = null;
    for (const seed of seedBtns) {
      let node = seed.parentElement;
      for (let depth = 0; depth < 5 && node && node !== document.body && node !== document.documentElement; depth++) {
        if (node.closest && node.closest("[data-testid='global-nav-bar'], .Root__globalNav")) break;
        let cs;
        try { cs = window.getComputedStyle(node); } catch (e) { break; }
        const nr = node.getBoundingClientRect();
        if (nr.height > 72 || nr.width > vw * 0.65) break;
        const isRowFlex = cs.display && cs.display.includes("flex") && (!cs.flexDirection || cs.flexDirection.startsWith("row"));
        if (isRowFlex) {
          const allBtns = Array.from(node.querySelectorAll("button, a[role='button']")).filter(
            (ch) => ch.id !== "fal-btn"
          );
          const groupBtns = allBtns.filter(isPrimaryLyricsGroupBtn);
          const hasWinBtns = allBtns.some((ch) => isWindowControlBtn(ch) && !isLyricsMicBtn(ch));
          if (groupBtns.length >= 2) {
            const candidate = { container: node, groupBtns, hasWinBtns, depth, hasLyrics: !!(lyricsBtn && node.contains(lyricsBtn)) };
            if (
              !best ||
              (candidate.hasLyrics && !best.hasLyrics) ||
              (candidate.hasLyrics === best.hasLyrics && !candidate.hasWinBtns && best.hasWinBtns) ||
              (candidate.hasLyrics === best.hasLyrics && candidate.hasWinBtns === best.hasWinBtns && candidate.groupBtns.length > best.groupBtns.length) ||
              (candidate.hasLyrics === best.hasLyrics && candidate.hasWinBtns === best.hasWinBtns && candidate.groupBtns.length === best.groupBtns.length && candidate.depth < best.depth)
            ) {
              best = candidate;
            }
            if (!hasWinBtns && groupBtns.length >= 2) break;
          }
        }
        node = node.parentElement;
      }
    }

    if (best) {
      let anchorBtn = (lyricsBtn && best.container.contains(lyricsBtn)) ? lyricsBtn : null;
      if (!anchorBtn) {
        anchorBtn = best.groupBtns.slice().sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0];
      }
      const afterEl = anchorBtn ? getDirectChildContaining(best.container, anchorBtn) : null;
      return { container: best.container, afterEl };
    }

    const fallbackBtn = lyricsBtn || primaryBtns.slice().sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0];
    if (fallbackBtn && fallbackBtn.parentElement) {
      return { container: fallbackBtn.parentElement, afterEl: fallbackBtn };
    }
    return null;
  }

  function bindButtonEvents(b) {
    if (!b || b._lyrifyBound) return;
    b._lyrifyBound = true;
    b.addEventListener("pointerdown", (e) => {
      btnPointerDownAt = Date.now();
      e.stopPropagation();
    }, true);
    b.addEventListener("mousedown", (e) => {
      btnPointerDownAt = Date.now();
      e.stopPropagation();
    }, true);
    b.addEventListener("click", onButtonClick, true);
  }

  const LYRICS_HEADING_RE = /^(?:lyrics(?:\s+preview)?|متن\s*ترانه)$/i;

  function findNativeLyricsHeading(sec) {
    if (!sec) return null;
    const candidates = Array.from(sec.querySelectorAll("h1, h2, h3, h4, span, p, div"));
    let best = null;
    for (const el of candidates) {
      if (
        el.id === "fal-btn" ||
        el.tagName === "BUTTON" ||
        (el.closest && el.closest("#fal-btn, #fal-popover, #fal-error-chip, .fal-translation, [data-testid='lyrics-line'], [data-testid='fullscreen-lyric'], [data-testid='context-item-info-title'], [data-testid='context-item-info-subtitles'], button, a"))
      ) {
        continue;
      }
      if (!isElementVisible(el, 16, 10)) continue;
      const hasSubHeading = Array.from(el.children || []).some((ch) => {
        if (ch.id === "fal-btn") return false;
        const subTxt = readCleanText(ch);
        return LYRICS_HEADING_RE.test(subTxt);
      });
      if (hasSubHeading) continue;
      const t = readCleanText(el);
      if (LYRICS_HEADING_RE.test(t)) {
        best = el;
        break;
      }
    }
    return best;
  }

  function isCollapsedOrExpandedLyricsContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches("[data-testid*='lyrics'], [aria-label*='Lyrics' i], [aria-label*='لایریک']")) return true;
    if (el.querySelector("[data-testid*='lyrics'], [data-testid='lyrics-line'], [style*='--lyrics-color-background']")) return true;
    const btns = el.querySelectorAll("button, a[role='button']");
    for (const btn of btns) {
      const txt = [btn.textContent || "", btn.getAttribute("aria-label") || "", btn.getAttribute("title") || ""].join(" ").toLowerCase();
      if (/(?:show\s+lyrics|show\s+more|نمایش\s+متن|نمایش\s+بیشتر)/.test(txt)) {
        return true;
      }
    }
    return false;
  }

  function findSidebarLyricsHeadingTarget(npvScope) {
    const scope = npvScope || document;
    const explicitSections = Array.from(scope.querySelectorAll(
      "[data-testid='lyrics-npv-section'], [data-testid*='lyrics-npv'], [data-testid*='lyrics-card'], section[aria-label*='Lyrics' i], section[aria-label*='لایریک'], div[aria-label*='Lyrics' i]"
    )).filter((s) =>
      !s.closest("#lyrify-native-card, #lyrify-full-view, [data-testid='now-playing-bar'], [data-testid='global-nav-bar']") &&
      isElementVisible(s, 80, 32)
    );
    for (const sec of explicitSections) {
      const h = findNativeLyricsHeading(sec);
      if (h) return { sec, headingEl: h };
    }

    // حالت جمع‌شده (قبل از زدن Show more / Show lyrics): حتی اگر data-testid اختصاصی lyrics-npv-section نباشد
    const rs = (scope === document) ? findRightSidebar() : scope;
    if (rs && isElementVisible(rs, 120, 80)) {
      const candidates = Array.from(rs.querySelectorAll("h1, h2, h3, h4, span, p, div"));
      for (const el of candidates) {
        if (
          el.id === "fal-btn" ||
          el.tagName === "BUTTON" ||
          (el.closest && el.closest("#lyrify-native-card, #lyrify-full-view, #fal-btn, #fal-popover, #fal-error-chip, .fal-translation, [data-testid='lyrics-line'], [data-testid='context-item-info-title'], [data-testid='context-item-info-subtitles'], button, a"))
        ) {
          continue;
        }
        if (!isElementVisible(el, 16, 10)) continue;
        const hasSubHeading = Array.from(el.children || []).some((ch) => ch.id !== "fal-btn" && LYRICS_HEADING_RE.test(readCleanText(ch)));
        if (hasSubHeading) continue;
        const t = readCleanText(el);
        if (!LYRICS_HEADING_RE.test(t)) continue;

        let cardSec = el.parentElement;
        for (let depth = 0; depth < 6 && cardSec && cardSec !== rs; depth++) {
          if (isCollapsedOrExpandedLyricsContainer(cardSec)) {
            return { sec: cardSec, headingEl: el };
          }
          cardSec = cardSec.parentElement;
        }
      }
    }
    return null;
  }

  function hasSidebarLyricsHeadingVisible() {
    const card = document.getElementById("lyrify-native-card");
    if (card && card.isConnected && isCardVisiblyRendered(card)) return true;
    const rs = findRightSidebar();
    return !!findSidebarLyricsHeadingTarget(rs || document);
  }

  function hasActiveSong() {
    if (document.getElementById("lyrify-full-view")) return true;
    if (state.trackId || state.title) return true;
    const info = readSongInfo();
    if (info && (info.trackId || info.title)) return true;
    if (hasRealNativeLyrics(document)) return true;
    return false;
  }

  function parseRgbTuple(str) {
    if (!str || typeof str !== "string") return null;
    const s = str.trim();
    const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/i);
    if (m) {
      const alpha = m[4] !== undefined ? (m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4])) : 1;
      if (alpha <= 0.05) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    }
    const hx = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hx) {
      let h = hx[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    return null;
  }

  function syncBtnCardTheme(b) {
    if (!b) return;
    if (activeBtnMode !== "fal-mode-docked") {
      b.classList.remove("fal-on-light");
      return;
    }
    let rgb = null;
    let node = b.parentElement;
    for (let i = 0; i < 8 && node && node !== document.documentElement; i++) {
      try {
        const cs = window.getComputedStyle(node);
        const bgCol = parseRgbTuple(cs.backgroundColor);
        if (bgCol) { rgb = bgCol; break; }
        const cssVar = parseRgbTuple(cs.getPropertyValue("--lyrics-color-background"));
        if (cssVar) { rgb = cssVar; break; }
      } catch (e) {}
      node = node.parentElement;
    }
    if (!rgb && state.extractedCardColor) {
      rgb = parseRgbTuple(state.extractedCardColor);
    }
    if (rgb) {
      const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
      b.classList.toggle("fal-on-light", lum >= 155);
    } else {
      b.classList.remove("fal-on-light");
    }
  }

  function applyBtnModeClass(b, mode) {
    activeBtnMode = mode;
    b.classList.remove("fal-mode-docked", "fal-mode-full-bar", "fal-mode-float-tr", "fal-mode-float-bl");
    b.classList.add(mode);
    syncBtnCardTheme(b);
  }

  function hideToggleButton(b, fallbackMode, shouldClosePopover) {
    if (!b) return;
    b.dataset.keepHidden = "1";
    b.classList.add("fal-idle-hidden");
    if (fallbackMode) applyBtnModeClass(b, fallbackMode);
    if (shouldClosePopover && popoverOpen) closePopover();
    repositionOverlays();
  }

  function revealBtnWithEase(b, shouldEase) {
    if (!b) return;
    delete b.dataset.keepHidden;
    if (!shouldEase) {
      b.classList.remove("fal-idle-hidden");
      return;
    }
    if (!b.classList.contains("fal-idle-hidden")) {
      b.classList.add("fal-idle-hidden");
    }
    try { void b.offsetWidth; } catch (e) {}
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!b.isConnected || b.dataset.keepHidden === "1") return;
        b.classList.remove("fal-idle-hidden");
      });
    } else {
      b.classList.remove("fal-idle-hidden");
    }
  }

  function placeToggleButton(btnArg) {
    const b = btnArg || document.getElementById("fal-btn") || toggleBtnEl;
    if (!b) return;
    toggleBtnEl = b;
    ensureBtnIcon(b);
    bindButtonEvents(b);

    // حین کلیک (بین pointerdown تا click)، عنصر را در DOM جابجا نکن تا رویداد click لغو نشود
    if (btnPointerDownAt && (Date.now() - btnPointerDownAt) < 700) {
      return;
    }

    updateFloatOffsets();
    const wasConnected = b.isConnected;
    const prevParent = b.parentElement;
    const wasHidden = b.classList.contains("fal-idle-hidden") || b.dataset.keepHidden === "1";

    const full = document.getElementById("lyrify-full-view");
    if (full && full.isConnected) {
      wasDockedInSpotifyToolbar = false;
      const controls = full.querySelector(".lyrify-full-controls");
      if (controls) {
        if (b.parentElement !== controls) {
          controls.insertBefore(b, controls.firstChild || null);
        }
        applyBtnModeClass(b, "fal-mode-full-bar");
      } else {
        if (b.parentElement !== full) full.appendChild(b);
        applyBtnModeClass(b, "fal-mode-float-tr");
      }
      revealBtnWithEase(b, !wasConnected || wasHidden || prevParent !== b.parentElement);
      repositionOverlays();
      return;
    }

    // وقتی هنوز هیچ آهنگی پخش نشده، دکمه را کلاً مخفی نگه دار (تا در گوشهٔ قدیمی ظاهر نشود)
    if (!hasActiveSong()) {
      wasDockedInSpotifyToolbar = false;
      const rootTarget = getOverlayRoot();
      if (b.parentElement !== rootTarget) rootTarget.appendChild(b);
      hideToggleButton(b, "fal-mode-float-bl", true);
      return;
    }

    const onMainLyrics = !!(window.location && window.location.pathname && window.location.pathname.startsWith("/lyrics"));
    const isDomFs = !!(document.fullscreenElement || document.mozFullScreenElement || document.webkitFullscreenElement);
    const hasFsLyricOverlay = !!document.querySelector("[data-testid='fullscreen-lyric']");
    const inFullscreenLikeView = onMainLyrics || isDomFs || hasFsLyricOverlay;

    // اگر دکمه همین الان داخل محفظهٔ کنترل‌های اسپاتیفای نشسته و آن محفظه هنوز به DOM وصل است،
    // حتی اگر اسپاتیفای با ناپدیدکردن نوارهای بالا/پایین آن را مخفی یا منتقل کرده باشد، دکمه را هرگز بیرون نکش!
    if (
      activeBtnMode === "fal-mode-full-bar" &&
      b.isConnected &&
      b.parentElement &&
      b.parentElement !== document.documentElement &&
      b.parentElement !== document.body &&
      !b.closest("#lyrify-full-view") &&
      (inFullscreenLikeView || !hasSidebarLyricsHeadingVisible())
    ) {
      const stillHasToolbarBtn = Array.from(b.parentElement.querySelectorAll("button, a[role='button']")).some(
        (ch) => ch !== b && (isPrimaryLyricsGroupBtn(ch) || isLyricsMicBtn(ch))
      );
      if (stillHasToolbarBtn) {
        wasDockedInSpotifyToolbar = true;
        revealBtnWithEase(b, !wasConnected || wasHidden);
        repositionOverlays();
        return;
      }
    }

    const topRightToolbar = findSpotifyTopRightToolbar();

    if (topRightToolbar && topRightToolbar.container) {
      const { container, afterEl } = topRightToolbar;
      if (afterEl && afterEl.parentElement === container) {
        if (b.parentElement !== container || afterEl.nextElementSibling !== b) {
          afterEl.insertAdjacentElement("afterend", b);
        }
      } else if (b.parentElement !== container) {
        container.appendChild(b);
      }
      wasDockedInSpotifyToolbar = true;
      applyBtnModeClass(b, "fal-mode-full-bar");
      revealBtnWithEase(b, !wasConnected || wasHidden || prevParent !== b.parentElement);
      repositionOverlays();
      return;
    }

    if (!inFullscreenLikeView) {
      const card = document.getElementById("lyrify-native-card");
      if (card && card.isConnected && isCardVisiblyRendered(card)) {
        wasDockedInSpotifyToolbar = false;
        const titleWrap = card.querySelector(".lyrify-card-title-wrap");
        if (titleWrap) {
          if (b.parentElement !== titleWrap) titleWrap.appendChild(b);
          applyBtnModeClass(b, "fal-mode-docked");
          revealBtnWithEase(b, !wasConnected || wasHidden || prevParent !== b.parentElement);
          repositionOverlays();
          return;
        }
      }

      const rs = findRightSidebar();
      const targetHeading = findSidebarLyricsHeadingTarget(rs || document);
      if (targetHeading && targetHeading.headingEl) {
        wasDockedInSpotifyToolbar = false;
        const { sec, headingEl } = targetHeading;
        const parent = headingEl.parentElement;
        const isDedicatedHeaderBar = parent &&
          parent !== sec &&
          parent.children.length <= 4 &&
          !parent.querySelector(LINE_SEL) &&
          (parent.getBoundingClientRect().height || 0) < 64;

        let justifySpaceBetween = false;
        if (isDedicatedHeaderBar) {
          try {
            justifySpaceBetween = window.getComputedStyle(parent).justifyContent === "space-between";
          } catch (e) {}
        }
        const hasBtnSibling = !!(isDedicatedHeaderBar && parent && Array.from(parent.children || []).some((ch) =>
          ch !== b && ch !== headingEl && (ch.tagName === "BUTTON" || (ch.querySelector && ch.querySelector("button")))
        ));
        let flexGrowHeading = false;
        try {
          flexGrowHeading = parseFloat(window.getComputedStyle(headingEl).flexGrow || "0") > 0;
        } catch (e) {}

        if (isDedicatedHeaderBar && !justifySpaceBetween && !hasBtnSibling && !flexGrowHeading) {
          parent.classList.add("fal-npv-header-row");
          if (b.parentElement !== parent || headingEl.nextElementSibling !== b) {
            headingEl.insertAdjacentElement("afterend", b);
          }
        } else {
          headingEl.classList.add("fal-npv-header-row");
          if (b.parentElement !== headingEl) headingEl.appendChild(b);
        }
        applyBtnModeClass(b, "fal-mode-docked");
        revealBtnWithEase(b, !wasConnected || wasHidden || prevParent !== b.parentElement);
        repositionOverlays();
        return;
      }

      // اگر سایدبار راست باز است و هنوز در حال آماده‌سازی کارت لایریک هستیم، پیش از ظاهرشدن در گوشهٔ پایین صبر کن
      if (rs && isElementVisible(rs, 160, 160) && (state.status === "idle" || state.status === "searching")) {
        const rootTarget = getOverlayRoot();
        if (b.parentElement !== rootTarget) rootTarget.appendChild(b);
        hideToggleButton(b, "fal-mode-float-bl", false);
        return;
      }
    }

    // اگر در نمای تمام‌صفحه/بزرگ بودیم و اسپاتیفای موقع بی‌حرکت‌شدن ماوس نوارهای بالا و پایین (و محفظهٔ دکمه‌ها) را موقتاً حذف/مخفی کرد،
    // به‌هیچ‌وجه دوباره به جای قدیمیِ گوشهٔ صفحه برنگرد؛ با نوارها محو بمان تا با حرکت ماوس دوباره سر جایش ظاهر شوی!
    const rootTarget = getOverlayRoot();
    if (b.parentElement !== rootTarget) rootTarget.appendChild(b);

    const idleHiddenInFs = !isSpotifyBottomChromeVisible() && (inFullscreenLikeView || wasDockedInSpotifyToolbar);
    if (idleHiddenInFs) {
      hideToggleButton(b, inFullscreenLikeView ? "fal-mode-float-tr" : "fal-mode-float-bl", false);
      return;
    }

    wasDockedInSpotifyToolbar = false;
    if (inFullscreenLikeView) {
      applyBtnModeClass(b, "fal-mode-float-tr");
      revealBtnWithEase(b, !wasConnected || wasHidden || prevParent !== b.parentElement);
      repositionOverlays();
      return;
    }

    applyBtnModeClass(b, "fal-mode-float-bl");
    revealBtnWithEase(b, !wasConnected || wasHidden || prevParent !== b.parentElement);
    repositionOverlays();
  }

  function ensureButton() {
    const existing = document.getElementById("fal-btn") || toggleBtnEl;
    if (existing) {
      ensureBtnIcon(existing);
      bindButtonEvents(existing);
      placeToggleButton(existing);
      return;
    }
    const b = document.createElement("button");
    b.id = "fal-btn";
    b.type = "button";
    b.className = "fal-idle-hidden";
    b.dataset.keepHidden = "1";
    b.setAttribute("aria-label", "Lyrify");
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-expanded", "false");
    b.title = "Lyrify";
    ensureBtnIcon(b);
    bindButtonEvents(b);
    toggleBtnEl = b;
    getOverlayRoot().appendChild(b);
    setStatus(state.status);
  }

  function positionElementNearBtn(el, btn, preferredW) {
    if (!el || !btn || !btn.isConnected) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const r = btn.getBoundingClientRect();
    const elW = Math.min(el.offsetWidth || preferredW || 276, vw - 20);
    const elH = el.offsetHeight || 120;

    let left = r.right - elW;
    if (left < 10) left = r.left;
    if (left + elW > vw - 10) left = vw - elW - 10;
    if (left < 10) left = 10;

    let top = r.bottom + 8;
    if (top + elH > vh - 12 && (r.top - elH - 8) >= 10) {
      top = r.top - elH - 8;
    } else if (top + elH > vh - 12) {
      top = Math.max(10, vh - elH - 12);
    }

    el.style.left = Math.round(left) + "px";
    el.style.top = Math.round(top) + "px";
    el.style.right = "auto";
    el.style.bottom = "auto";
  }

  function repositionOverlays() {
    const b = document.getElementById("fal-btn") || toggleBtnEl;
    if (!b || !b.isConnected) return;
    const root = getOverlayRoot();
    if (popoverOpen && popoverEl) {
      if (popoverEl.parentElement !== root) root.appendChild(popoverEl);
      positionElementNearBtn(popoverEl, b, 276);
    }
    if (errorChipEl && errorChipEl.style.display !== "none") {
      if (errorChipEl.parentElement !== root) root.appendChild(errorChipEl);
      positionElementNearBtn(errorChipEl, b, 268);
      const br = b.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      const offscreenBtn = br.width < 2 || br.height < 2 || br.bottom <= 2 || br.top >= vh || br.right <= 2 || br.left >= vw;
      const isHiddenBtn = b.classList.contains("fal-idle-hidden") || getEffectiveAncestorOpacity(b) < 0.08 || offscreenBtn;
      if (!popoverOpen && isHiddenBtn && (activeBtnMode === "fal-mode-full-bar" || b.classList.contains("fal-idle-hidden") || offscreenBtn)) {
        errorChipEl.style.opacity = "0";
        errorChipEl.style.pointerEvents = "none";
      } else {
        errorChipEl.style.opacity = "";
        errorChipEl.style.pointerEvents = "";
      }
    }
  }

  function scheduleWakePlace() {
    if (toolbarWakeTimer) return;
    toolbarWakeTimer = setTimeout(() => {
      toolbarWakeTimer = 0;
      ensureButton();
    }, 100);
  }

  function bindOverlayListeners() {
    if (overlayResizeBound) return;
    overlayResizeBound = true;
    window.addEventListener("resize", () => { placeToggleButton(); repositionOverlays(); }, { passive: true });
    window.addEventListener("scroll", () => repositionOverlays(), { passive: true, capture: true });
    window.addEventListener("pointermove", () => {
      if (wasDockedInSpotifyToolbar || (toggleBtnEl && toggleBtnEl.classList.contains("fal-idle-hidden"))) {
        scheduleWakePlace();
      }
    }, { passive: true });
    document.addEventListener("fullscreenchange", () => { placeToggleButton(); repositionOverlays(); });
    document.addEventListener("webkitfullscreenchange", () => { placeToggleButton(); repositionOverlays(); });
    document.addEventListener("mozfullscreenchange", () => { placeToggleButton(); repositionOverlays(); });
    document.addEventListener("mousedown", (e) => {
      if (!popoverOpen) return;
      const t = e.target;
      if (popoverEl && popoverEl.contains(t)) return;
      const b = document.getElementById("fal-btn") || toggleBtnEl;
      if (b && b.contains(t)) return;
      closePopover();
    }, true);
  }

  function statusBadgeInfo(kind) {
    if (kind === "busy") return { text: "در حال ترجمه…", cls: "is-busy" };
    if (kind === "searching") return { text: "جستجوی لایریک…", cls: "is-busy" };
    if (kind === "done") return { text: "فعال", cls: "is-done" };
    if (kind === "error") return { text: "خطا", cls: "is-error" };
    if (kind === "off") return { text: "خاموش", cls: "is-off" };
    if (kind === "persian") return { text: "فارسی", cls: "" };
    if (kind === "notfound") return { text: "پیدا نشد", cls: "" };
    return { text: "آماده", cls: "" };
  }

  function ensureErrorChip() {
    if (errorChipEl && errorChipEl.isConnected) return errorChipEl;
    if (!errorChipEl) {
      const chip = document.createElement("button");
      chip.id = "fal-error-chip";
      chip.type = "button";
      chip.style.display = "none";
      const msgSpan = document.createElement("span");
      msgSpan.className = "fal-err-msg";
      const ctaSpan = document.createElement("span");
      ctaSpan.className = "fal-err-cta";
      ctaSpan.textContent = "کلیک روی پیام: تلاش مجدد";
      chip.appendChild(msgSpan);
      chip.appendChild(ctaSpan);
      chip.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        retryTranslationNow();
      });
      errorChipEl = chip;
    }
    getOverlayRoot().appendChild(errorChipEl);
    return errorChipEl;
  }

  function updateErrorChip() {
    const shouldShow = state.status === "error" && !!state.errorText && !popoverOpen;
    if (!shouldShow) {
      if (errorChipEl) errorChipEl.style.display = "none";
      return;
    }
    const chip = ensureErrorChip();
    const msgSpan = chip.querySelector(".fal-err-msg");
    if (msgSpan) msgSpan.textContent = state.errorText;
    chip.dataset.severity = state.errorSeverity || classifyErrorSeverity("error", state.errorCode, state.errorText);
    chip.style.display = "block";
    repositionOverlays();
  }

  function retryTranslationNow() {
    abortCurrentWork("canceled-by-user");
    state.errorText = "";
    state.errorCode = "";
    state.errorSeverity = "red";
    state.errorUntil = 0;
    state.lastReqKey = "";
    state.fallbackCheckedSig = "";
    state.noLyricsTicks = 0;
    state.forceRetranslate = true;
    const toast = document.getElementById("fal-toast");
    if (toast) toast.classList.remove("show");
    if (!state.settings.enabled) {
      state.settings.enabled = true;
      try { sendMessage({ type: "saveSettings", patch: { enabled: true } }).catch(() => {}); } catch (err) {}
    }
    setStatus("idle");
    scheduleGather(50);
  }

  function populatePopoverModelSelect() {
    if (!popoverRefs || !popoverRefs.modelSelect) return;
    const sel = popoverRefs.modelSelect;
    const activeModel = String((state.settings && state.settings.model) || "");
    while (sel.firstChild) sel.removeChild(sel.firstChild);

    const list = Array.isArray(popoverModels) ? popoverModels.slice() : [];
    const seen = new Set();
    const addOpt = (id, label) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = label || id;
      if (id === activeModel) opt.selected = true;
      sel.appendChild(opt);
    };

    if (popoverModelsLoading && !list.length) {
      if (activeModel) addOpt(activeModel, activeModel);
      const opt = document.createElement("option");
      opt.value = "";
      opt.disabled = true;
      opt.textContent = "در حال بارگذاری مدل‌ها…";
      sel.appendChild(opt);
      return;
    }

    list.forEach((m) => {
      const id = typeof m === "string" ? m : (m && m.id);
      if (!id) return;
      const label = (m && m.recommended) ? (id + " ★") : id;
      addOpt(id, label);
    });
    if (activeModel && !seen.has(activeModel)) {
      addOpt(activeModel, activeModel);
    }
    if (!sel.children.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.disabled = true;
      opt.textContent = "مدلی یافت نشد";
      sel.appendChild(opt);
    }
  }

  async function loadPopoverModels() {
    popoverModelsLoading = true;
    populatePopoverModelSelect();
    try {
      const res = await sendMessage({ type: "contentListModels" });
      if (res && res.ok) {
        popoverModels = Array.isArray(res.models) ? res.models : [];
        if (res.activeModel && state.settings && !state.settings.model) {
          state.settings.model = res.activeModel;
        }
      }
    } catch (e) {
      /* در صورت خطا همان مدل فعلی در لیست می‌ماند */
    } finally {
      popoverModelsLoading = false;
      populatePopoverModelSelect();
    }
  }

  function renderPopoverState() {
    if (!popoverRefs) return;
    const cfg = state.settings || {};
    const enabled = cfg.enabled !== false && state.status !== "off";

    const badge = statusBadgeInfo(state.status);
    popoverRefs.statusBadge.textContent = badge.text;
    popoverRefs.statusBadge.className = "fal-pop-status" + (badge.cls ? " " + badge.cls : "");

    if (state.status === "error" && state.errorText) {
      popoverRefs.errorBox.style.display = "block";
      popoverRefs.errorBox.dataset.severity = state.errorSeverity || classifyErrorSeverity("error", state.errorCode, state.errorText);
      popoverRefs.errorMsg.textContent = state.errorText;
    } else {
      popoverRefs.errorBox.style.display = "none";
      popoverRefs.errorMsg.textContent = "";
    }

    popoverRefs.toggleBtn.classList.toggle("is-active", enabled);
    popoverRefs.toggleLabel.textContent = enabled ? "ترجمه: روشن" : "ترجمه: خاموش";

    const rawSize = Number(cfg.translationSizePercent);
    const sizePct = Number.isFinite(rawSize) ? Math.max(30, Math.min(150, Math.round(rawSize))) : 75;
    popoverRefs.sizeRange.value = String(sizePct);
    popoverRefs.sizeVal.textContent = sizePct + "%";

    const mode = getColorMode(cfg);
    popoverRefs.modeBtns.forEach((btn) => {
      btn.classList.toggle("is-selected", btn.dataset.mode === mode);
    });

    populatePopoverModelSelect();
  }

  function ensurePopover() {
    if (popoverEl) return popoverEl;
    const pop = document.createElement("div");
    pop.id = "fal-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "تنظیمات سریع Lyrify");

    // هدر: نام افزونه + وضعیت + چرخ‌دنده تنظیمات
    const head = document.createElement("div");
    head.className = "fal-pop-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "fal-pop-title-wrap";
    const title = document.createElement("span");
    title.className = "fal-pop-title";
    title.textContent = "Lyrify";
    const statusBadge = document.createElement("span");
    statusBadge.className = "fal-pop-status";
    titleWrap.appendChild(title);
    titleWrap.appendChild(statusBadge);

    const gearBtn = document.createElement("button");
    gearBtn.type = "button";
    gearBtn.className = "fal-pop-gear";
    gearBtn.title = "تنظیمات افزونه";
    gearBtn.setAttribute("aria-label", "تنظیمات افزونه");
    gearBtn.appendChild(createGearIcon());
    gearBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closePopover();
      try { sendMessage({ type: "openOptions" }).catch(() => {}); } catch (err) {}
    });
    head.appendChild(titleWrap);
    head.appendChild(gearBtn);
    pop.appendChild(head);

    // کادر خطای قابل کلیک (کلیک روی خود پیام = تلاش مجدد)
    const errorBox = document.createElement("button");
    errorBox.type = "button";
    errorBox.className = "fal-pop-error";
    errorBox.style.display = "none";
    const errorMsg = document.createElement("div");
    errorMsg.className = "fal-pop-err-msg";
    const errorHint = document.createElement("div");
    errorHint.className = "fal-err-cta";
    errorHint.textContent = "کلیک روی پیام: تلاش مجدد";
    errorBox.appendChild(errorMsg);
    errorBox.appendChild(errorHint);
    errorBox.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      retryTranslationNow();
    });
    pop.appendChild(errorBox);

    // دکمه‌های اصلی: روشن/خاموش + ترجمهٔ مجدد
    const actions = document.createElement("div");
    actions.className = "fal-pop-actions";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "fal-pop-btn";
    toggleBtn.appendChild(createPowerIcon());
    const toggleLabel = document.createElement("span");
    toggleLabel.textContent = "ترجمه: روشن";
    toggleBtn.appendChild(toggleLabel);
    toggleBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const next = state.status === "off" ? true : !state.settings.enabled;
      state.settings.enabled = next;
      if (next) {
        enableTranslationNow();
      } else {
        abortCurrentWork("canceled-by-user");
        clearInjected();
        setStatus("off");
      }
      renderPopoverState();
      try {
        const r = await sendMessage({ type: "saveSettings", patch: { enabled: next } });
        if (r && r.ok && r.settings) state.settings = r.settings;
      } catch (err) {}
    });

    const retranslateBtn = document.createElement("button");
    retranslateBtn.type = "button";
    retranslateBtn.className = "fal-pop-btn";
    retranslateBtn.appendChild(createRetranslateIcon());
    const retranslateLabel = document.createElement("span");
    retranslateLabel.textContent = "ترجمهٔ مجدد";
    retranslateBtn.appendChild(retranslateLabel);
    retranslateBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.settings.enabled) {
        state.settings.enabled = true;
        try { await sendMessage({ type: "saveSettings", patch: { enabled: true } }); } catch (err) {}
      }
      triggerRetranslate({ forceLang: true, bypassCache: true });
      renderPopoverState();
    });

    actions.appendChild(toggleBtn);
    actions.appendChild(retranslateBtn);
    pop.appendChild(actions);

    // اندازهٔ فونت (درصدی)
    const sizeSec = document.createElement("div");
    sizeSec.className = "fal-pop-section";
    const sizeLabelRow = document.createElement("div");
    sizeLabelRow.className = "fal-pop-label-row";
    const sizeLabel = document.createElement("span");
    sizeLabel.textContent = "اندازهٔ ترجمه";
    const sizeVal = document.createElement("span");
    sizeVal.className = "fal-pop-val";
    sizeVal.textContent = "75%";
    sizeLabelRow.appendChild(sizeLabel);
    sizeLabelRow.appendChild(sizeVal);

    const sizeRange = document.createElement("input");
    sizeRange.type = "range";
    sizeRange.className = "fal-pop-range";
    sizeRange.min = "30";
    sizeRange.max = "150";
    sizeRange.step = "1";
    sizeRange.value = "75";
    sizeRange.addEventListener("input", () => {
      const v = Math.max(30, Math.min(150, Math.round(Number(sizeRange.value) || 75)));
      state.settings.translationSizePercent = v;
      sizeVal.textContent = v + "%";
      applyTranslationAppearance(state.settings);
      clearTimeout(popoverSizeSaveTimer);
      popoverSizeSaveTimer = setTimeout(() => {
        sendMessage({ type: "saveSettings", patch: { translationSizePercent: v } }).catch(() => {});
      }, 220);
    });
    sizeSec.appendChild(sizeLabelRow);
    sizeSec.appendChild(sizeRange);
    pop.appendChild(sizeSec);

    // حالت رنگ (بدون غلظت)
    const colorSec = document.createElement("div");
    colorSec.className = "fal-pop-section";
    const colorLabelRow = document.createElement("div");
    colorLabelRow.className = "fal-pop-label-row";
    const colorLabel = document.createElement("span");
    colorLabel.textContent = "حالت رنگ";
    colorLabelRow.appendChild(colorLabel);
    colorSec.appendChild(colorLabelRow);

    const seg = document.createElement("div");
    seg.className = "fal-pop-seg";
    const modeDefs = [
      { id: "custom", label: "دلخواه" },
      { id: "auto", label: "خودکار" },
      { id: "contrast", label: "متضاد" }
    ];
    const modeBtns = modeDefs.map((md) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fal-pop-seg-btn";
      btn.dataset.mode = md.id;
      btn.textContent = md.label;
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.settings.translationColorMode = md.id;
        applyTranslationAppearance(state.settings);
        renderPopoverState();
        sendMessage({ type: "saveSettings", patch: { translationColorMode: md.id } }).catch(() => {});
      });
      seg.appendChild(btn);
      return btn;
    });
    colorSec.appendChild(seg);
    pop.appendChild(colorSec);

    // انتخاب سریع مدل (فقط مدل‌های پرووایدر انتخاب‌شده در تنظیمات)
    const modelSec = document.createElement("div");
    modelSec.className = "fal-pop-section";
    const modelLabelRow = document.createElement("div");
    modelLabelRow.className = "fal-pop-label-row";
    const modelLabel = document.createElement("span");
    modelLabel.textContent = "مدل";
    modelLabelRow.appendChild(modelLabel);
    modelSec.appendChild(modelLabelRow);

    const modelSelect = document.createElement("select");
    modelSelect.className = "fal-pop-select";
    modelSelect.setAttribute("aria-label", "انتخاب مدل ترجمه");
    modelSelect.addEventListener("change", async () => {
      const chosen = modelSelect.value;
      if (!chosen || chosen === state.settings.model) return;
      state.settings.model = chosen;
      try {
        const r = await sendMessage({ type: "saveSettings", patch: { model: chosen } });
        if (r && r.ok && r.settings) state.settings = r.settings;
      } catch (err) {}
      if (state.settings.enabled) {
        triggerRetranslate({ forceLang: false, bypassCache: false });
      }
      renderPopoverState();
    });
    modelSec.appendChild(modelSelect);
    pop.appendChild(modelSec);

    popoverRefs = {
      statusBadge,
      errorBox,
      errorMsg,
      toggleBtn,
      toggleLabel,
      sizeRange,
      sizeVal,
      modeBtns,
      modelSelect
    };
    popoverEl = pop;
    return pop;
  }

  function openPopover() {
    const b = document.getElementById("fal-btn") || toggleBtnEl;
    if (!b) return;
    bindOverlayListeners();
    const pop = ensurePopover();
    popoverOpen = true;
    b.setAttribute("aria-expanded", "true");
    if (errorChipEl) errorChipEl.style.display = "none";
    getOverlayRoot().appendChild(pop);
    renderPopoverState();
    repositionOverlays();
    loadPopoverModels();
  }

  function closePopover() {
    popoverOpen = false;
    const b = document.getElementById("fal-btn") || toggleBtnEl;
    if (b) b.setAttribute("aria-expanded", "false");
    if (popoverEl && popoverEl.parentElement) popoverEl.parentElement.removeChild(popoverEl);
    updateErrorChip();
  }

  function enableTranslationNow() {
    state.errorUntil = 0;
    const els = gatherSourceEls();
    const real = els.map(getOriginalText).filter(isTranslatable);

    if (state.map.size > 0) {
      sweep();
      const missingLines = real.some((t) => !state.map.has(t));
      if (!missingLines || real.length < 2) {
        setStatus("done", true);
        return;
      }
    }

    state.noLyricsTicks = 0;
    state.lastReqKey = "";
    state.fallbackCheckedSig = "";
    setStatus("idle");
    scheduleGather(100);
  }

  function abortCurrentWork(reason) {
    state.songGen++;
    state.busy = false;
    if (state.inflightSong) {
      try { sendMessage({ type: "abort", song: state.inflightSong, reason: reason || "canceled-by-user" }).catch(() => {}); } catch (e) {}
      state.inflightSong = null;
    }
  }

  function onButtonClick(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    btnPointerDownAt = 0;
    if (popoverOpen) closePopover();
    else openPopover();
  }

  function setStatus(kind, arg) {
    state.status = kind;
    const b = document.getElementById("fal-btn") || toggleBtnEl;
    if (!b) return;
    ensureBtnIcon(b);
    const isOnLight = b.classList.contains("fal-on-light");
    const wasIdleHidden = b.classList.contains("fal-idle-hidden") || b.dataset.keepHidden === "1";
    b.className = "fal-" + kind + " " + activeBtnMode + (isOnLight ? " fal-on-light" : "") + (wasIdleHidden ? " fal-idle-hidden" : "");
    const hasLines = !!gatherSourceEls().length;
    b.classList.toggle("fal-idlepage", !hasLines && kind !== "searching" && kind !== "error");
    b.setAttribute("aria-expanded", popoverOpen ? "true" : "false");

    if (kind === "error" || kind === "notfound") {
      const sev = classifyErrorSeverity(kind, state.errorCode, state.errorText);
      state.errorSeverity = sev;
      b.dataset.severity = sev;
    } else {
      if (kind !== "busy" && kind !== "searching") state.errorCode = "";
      delete b.dataset.severity;
    }

    let label = "ترجمهٔ لایریک";
    if (kind === "busy") {
      label = "در حال ترجمه…" + (typeof arg === "number" ? " (" + arg + " خط)" : "");
    } else if (kind === "searching") {
      label = "در حال جستجوی لایریک…";
    } else if (kind === "notfound") {
      label = "لایریک پیدا نشد";
    } else if (kind === "done") {
      label = "ترجمه روشن" + (arg ? " (از کش)" : "");
    } else if (kind === "persian") {
      label = "این آهنگ فارسی تشخیص داده شد";
    } else if (kind === "error") {
      label = state.errorText || "خطا در ترجمه";
    } else if (kind === "off") {
      label = "ترجمه خاموش";
    }
    b.title = label;
    b.setAttribute("aria-label", label);
    bindOverlayListeners();
    placeToggleButton(b);
    updateErrorChip();
    if (popoverOpen) renderPopoverState();
  }

  function triggerRetranslate(opts) {
    const o = opts || {};
    state.songGen++;
    state.busy = false;
    if (state.inflightSong) {
      try { sendMessage({ type: "abort", song: state.inflightSong, reason: "canceled-by-user" }).catch(() => {}); } catch (e) {}
      state.inflightSong = null;
    }
    state.map = new Map();
    clearInjected();
    state.errorText = "";
    state.errorCode = "";
    state.errorSeverity = "red";
    state.errorUntil = 0;
    state.lastReqKey = "";
    state.fallbackCheckedSig = "";
    state.noLyricsTicks = 0;
    state.forceOnce = o.forceLang !== false;
    state.forceRetranslate = o.bypassCache !== false;
    setStatus("idle");
    scheduleGather(60);
  }

  /* ---------------- پیام از popup ---------------- */

  api.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === "retranslate") {
      if (!state.settings.enabled) {
        state.settings.enabled = true;
        try { sendMessage({ type: "saveSettings", patch: { enabled: true } }).catch(() => {}); } catch (e) {}
      }
      triggerRetranslate({ forceLang: true, bypassCache: true });
      return Promise.resolve({ ok: true });
    }
    if (msg.type === "getContentState") {
      return Promise.resolve({
        ok: true,
        status: state.status,
        errorText: state.errorText,
        title: state.title,
        artist: state.artist,
        translated: state.map.size
      });
    }
  });

  /* ---------------- راه‌اندازی ---------------- */

  async function init() {
    await loadSettings();
    applyTranslationAppearance(state.settings);
    ensureButton();
    setStatus(state.settings.enabled ? "idle" : "off");
    setInterval(pollNowPlaying, 900);
    restoreObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    pollNowPlaying();
    if (!state.nowSig) scheduleGather(1500);

    try {
      api.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes.settings) return;
        const prev = state.settings || {};
        const next = changes.settings.newValue || prev;
        const prevEnabled = !!prev.enabled;
        const modelOrStyleChanged =
          (prev.provider || "") !== (next.provider || "") ||
          (prev.model || "") !== (next.model || "") ||
          (prev.baseUrl || "") !== (next.baseUrl || "") ||
          (prev.style || "poetic") !== (next.style || "poetic") ||
          (prev.targetLang || "fa") !== (next.targetLang || "fa");
        state.settings = next;
        applyTranslationAppearance(next);
        if (!prevEnabled && next.enabled) {
          if (modelOrStyleChanged) {
            triggerRetranslate({ forceLang: false, bypassCache: false });
          } else {
            enableTranslationNow();
          }
        } else if (prevEnabled && !next.enabled) {
          clearInjected();
          setStatus("off");
        } else if (next.enabled) {
          if (modelOrStyleChanged) {
            triggerRetranslate({ forceLang: false, bypassCache: false });
          } else {
            sweep();
          }
        }
        if (popoverOpen) renderPopoverState();
      });
    } catch (e) { /* Chrome-compat */ }
  }

  init();
})();
