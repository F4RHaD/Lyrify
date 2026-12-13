/* ترانه‌یاب — TaraneYab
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

  const LINE_SEL = "div[data-testid='lyrics-line']";
  const TITLE_SELS = [
    "[data-testid='now-playing-widget'] a[data-testid='context-item-info-title']",
    "[data-testid='now-playing-widget'] [data-testid='context-item-info-title']",
    "[data-testid='context-item-info-title']",
    "a[data-testid='now-playing-track-link']",
    "[data-testid='track-info-name'] a",
    "[data-testid^='now-playing-widget'] a[href^='/track/']",
    "aside[aria-label='Now playing view'] a[href^='/track/']"
  ];
  const ARTIST_SELS = [
    "[data-testid='now-playing-widget'] [data-testid='context-item-info-artist']",
    "[data-testid='context-item-info-artist']",
    "[data-testid='context-item-info-subtitle']",
    "[data-testid='track-info-artists'] a",
    "[data-testid^='now-playing-widget'][data-testid$='-byline']",
    "[data-testid^='now-playing-widget'] a[href^='/artist/']",
    "aside[aria-label='Now playing view'] a[href^='/artist/']"
  ];
  const TRACKLINK_SELS = [
    "a[data-testid='now-playing-track-link']",
    "[data-testid='now-playing-widget'] a[href^='/track/']",
    "[data-testid='context-item-info-title'] a[href^='/track/']",
    "a[data-testid='context-item-info-title'][href^='/track/']",
    "[data-testid='track-info-name'] a",
    "aside[aria-label='Now playing view'] a[href^='/track/']"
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
    const hidden = el.querySelectorAll("[aria-hidden='true']");
    if (hidden.length > 0 && el.cloneNode) {
      const clone = el.cloneNode(true);
      clone.querySelectorAll("[aria-hidden='true']").forEach((n) => n.remove());
      const cleaned = normText(clone.textContent);
      if (cleaned) return cleaned;
    }
    return normText(el.textContent);
  }

  function readSongInfo() {
    let trackId = "";
    let title = "";
    let artist = "";

    const trackLinkEl = queryFirst(TRACKLINK_SELS);
    if (trackLinkEl) {
      const href = trackLinkEl.getAttribute("href") || "";
      const m = href.match(/\/track\/([A-Za-z0-9]+)/);
      if (m) trackId = m[1];
      title = readCleanText(trackLinkEl);
    }

    if (!title) {
      const tEl = queryFirst(TITLE_SELS);
      if (tEl) title = readCleanText(tEl);
    }
    if (!artist) {
      const aEl = queryFirst(ARTIST_SELS);
      if (aEl) artist = readCleanText(aEl);
    }

    // Fallback: aria-label on now-playing widgets (e.g. "Now playing: Title by Artist")
    if (!title || !artist) {
      const widget = document.querySelector("[data-testid*='now-playing'], [aria-label*='Now playing']");
      if (widget) {
        const aria = widget.getAttribute("aria-label") || "";
        const m = aria.match(/(?:Now playing:|در حال پخش:)\s*(.+?)\s+(?:by|اثر)\s+(.+)/i);
        if (m) {
          if (!title) title = normText(m[1]);
          if (!artist) artist = normText(m[2]);
        }
      }
    }

    return { trackId, title, artist };
  }

  /* ---------------- وضعیت ---------------- */

  const state = {
    settings: { enabled: true },
    trackId: "", title: "", artist: "", nowSig: "",
    map: new Map(),        // متن خط اصلی -> ترجمهٔ فارسی
    lastReqKey: "",
    busy: false,
    status: "idle",        // idle | busy | done | persian | error | off
    errorText: "",
    errorUntil: 0,
    noLyricsTicks: 0,
    forceOnce: false,      // ترجمهٔ اجباری: پرچم «ترجمهٔ مجدد» از پاپ‌آپ
    inflightSong: null,    // آهنگی که درخواستش در جریان است (برای لغو)
    gatherTimer: 0, sweepTimer: 0,
    fallbackCheckedSig: "",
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

  function readTrackId() {
    const a = queryFirst(TRACKLINK_SELS);
    if (!a) return "";
    const m = (a.getAttribute("href") || "").match(/\/track\/([A-Za-z0-9]+)/);
    return m ? m[1] : "";
  }

  function lyricEls() { return Array.from(document.querySelectorAll(LINE_SEL)); }

  /* پیام خطای خوانا روی صفحه — خطا فقط در tooltip دکمه پنهان می‌ماند و
   * کاربر نمی‌فهمد چرا «در حال ترجمه…» مانده؛ این باکس ۱۰ ثانیه دیده می‌شود */
  let toastTimer = 0;
  function showToast(text) {
    let t = document.getElementById("fal-toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "fal-toast";
      document.documentElement.appendChild(t);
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

  async function loadSettings() {
    try {
      const r = await sendMessage({ type: "settings" });
      if (r && r.ok && r.settings) state.settings = r.settings;
    } catch (e) { /* background در دسترس نیست */ }
  }

  function getOriginalText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".fal-translation").forEach((n) => n.remove());
    return normText(clone.textContent);
  }

  /* ---------------- تزریق ترجمه زیر خط اصلی ---------------- */

  function injectOne(el) {
    if (!el) return;
    const text = getOriginalText(el);
    const h = text ? hashStr(text) : "";
    const existing = el.querySelector(":scope > .fal-translation");
    if (el.dataset.faText === h && existing) return; // همین خط قبلاً تزریق شده

    if (existing) existing.remove();
    el.dataset.faText = h;
    if (!text) return;

    const fa = state.map.get(text);
    if (fa === undefined) return; // هنوز ترجمه‌اش نرسیده

    const div = document.createElement("div");
    div.className = "fal-translation";
    div.dir = "rtl";
    div.textContent = fa;
    el.appendChild(div);
  }

  function sweep() {
    if (!state.settings.enabled) return;
    lyricEls().forEach(injectOne);
  }

  /* Spotify گاهی خط‌ها را از نو می‌سازد (اسکرول مجازی/تمام‌صفحه)؛
   * با کشِ در حافظه، بی‌درنگ بازنویسی می‌کنیم (الگوی eager-restore). */
  const restoreObserver = new MutationObserver((mutations) => {
    // نادیده‌گرفتن تغییرات داخل المان‌های خود افزونه یا نوار زمان پخش تا از لوپ و کندی فایرفاکس جلوگیری شود
    let hasRelevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const target = mutations[i].target;
      if (!target || !target.closest) continue;
      if (target.closest("#lyrify-native-card, #lyrify-full-view, #fal-btn, #fal-toast, [data-testid='playback-position'], [data-testid='playback-progressbar']")) {
        continue;
      }
      hasRelevant = true;
      break;
    }
    if (!hasRelevant) return;
    if (state.sweepTimer) return;
    state.sweepTimer = setTimeout(() => {
      state.sweepTimer = 0;
      sweep();
      if (!state.map.size && !state.busy && state.status !== "done" &&
          state.status !== "persian" && state.status !== "off" &&
          Date.now() > state.errorUntil && lyricEls().length) {
        scheduleGather(700);
      }
    }, 250);
  });

  function clearInjected() {
    document.querySelectorAll(".fal-translation").forEach((n) => n.remove());
    lyricEls().forEach((el) => { delete el.dataset.faText; });
  }

  /* ---------------- چرخهٔ ترک: تشخیص تغییر آهنگ ---------------- */

  function findRightSidebar() {
    const exact = document.querySelector("aside[aria-label='Now playing view']")
      || document.querySelector("[data-testid='NPV_Panel_OpenDiv']")
      || document.querySelector("[data-testid='right-sidebar']");
    if (exact) return exact;

    const asides = Array.from(document.querySelectorAll("aside"));
    for (let i = asides.length - 1; i >= 0; i--) {
      const el = asides[i];
      if (el.querySelector("nav, [data-testid='rootlist-container'], [aria-label*='Your Library'], [aria-label*='کتابخانه']")) {
        continue;
      }
      if (el.querySelector("[data-testid='context-item-info-title'], [data-testid='cover-art-image'], .YobB51jI5MqFtV09iBY1, .hBu1dzpHunsLI149874p, a[href^='/track/']")) {
        return el;
      }
    }
    return document.querySelector(".Root__right-sidebar");
  }

  function hasRealNativeLyrics(root) {
    const scope = root || document;
    if (scope.querySelectorAll(LINE_SEL).length >= 3) return true;
    const sec = scope.querySelector("[data-testid='lyrics-npv-section']");
    if (!sec) return false;
    if (sec.querySelectorAll("[data-testid='lyrics-line'], [data-testid='fullscreen-lyric']").length >= 3) {
      return true;
    }
    const txt = normText(sec.textContent || "");
    if (!txt) return false;
    if (/couldn.?t load|couldn.?t find|don.?t have|don.?t know|still working|no lyrics|unavailable|نتوانست|در دسترس نیست|موجود نیست|نداریم|پیدا نشد/i.test(txt)) {
      return false;
    }
    const pCount = sec.querySelectorAll("p, button, [role='button']").length;
    return pCount >= 3 && txt.length > 60;
  }

  function pollNowPlaying() {
    // اگر سایدبار راست بعداً باز شد و لایریک جایگزین آماده بود، کارت را بساز
    if (state.fallbackLines && state.fallbackLines.length && !document.getElementById("lyrify-native-card")) {
      const rs = findRightSidebar();
      if (rs) renderFallbackLyrics(state.fallbackItems, state.fallbackLines);
    }
    const info = readSongInfo();
    const trackId = info.trackId;
    const title = info.title;
    const artist = info.artist;
    const sig = trackId + "\u00a7" + title + "\u00a7" + artist;
    if (sig === state.nowSig) return;
    if (!title && !trackId) return; // در حال گذر بین صفحه‌ها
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

  function startSync(items) {
    stopSync();
    if (!items || !items.length) return;
    syncInterval = setInterval(() => {
      const posEl = document.querySelector("[data-testid='playback-position']");
      if (!posEl) return;
      const txt = posEl.textContent.trim();
      const parts = txt.split(":").map(Number);
      if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return;
      const curSec = parts[0] * 60 + parts[1];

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

  function updateActiveLines(activeIdx) {
    const card = document.getElementById("lyrify-native-card");
    const linesContainer = card ? card.querySelector(".lyrify-lines-container") : null;
    const cardLines = card ? card.querySelectorAll(".lyrify-line-item") : [];
    cardLines.forEach((el, idx) => {
      el.classList.remove("fal-active", "fal-passed", "fal-inactive");
      if (idx === activeIdx) {
        el.classList.add("fal-active");
        if (linesContainer) {
          const viewH = linesContainer.clientHeight || 240;
          const elBottom = el.offsetTop + el.offsetHeight;
          const curTop = linesContainer.scrollTop;
          // فقط زمانی اسکرول کن که خط فعال به لبهٔ پایین یا بالای کادر نزدیک شود و همیشه از ابتدای یک خط کامل نمایش بده
          if (elBottom > curTop + viewH - 28 || el.offsetTop < curTop) {
            const prevEl = cardLines[Math.max(0, idx - 1)];
            const targetTop = idx <= 1 ? 0 : (prevEl ? prevEl.offsetTop : el.offsetTop);
            linesContainer.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
          }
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
        const targetTop = Math.max(0, el.offsetTop - (full.clientHeight * 0.35));
        full.scrollTo({ top: targetTop, behavior: "smooth" });
      } else if (activeIdx >= 0 && idx < activeIdx) {
        el.classList.add("fal-passed");
      } else {
        el.classList.add("fal-inactive");
      }
    });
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

  function findCardsTarget(rightSidebar) {
    if (!rightSidebar) return null;

    const viewport = rightSidebar.querySelector("[data-overlayscrollbars-viewport]")
      || rightSidebar.querySelector(".os-viewport")
      || rightSidebar;

    // اگر خود اسپاتیفای واقعاً خطوط لایریک رسمی را در بخش NPV نمایش می‌دهد، کارت جایگزین لازم نیست
    if (hasRealNativeLyrics(viewport)) {
      return { hasNativeLyrics: true };
    }

    // ۱. هدف دقیق کلاس کانتینر کارت‌های پایین در DOM فعلی اسپاتیفای
    const cardsBox = viewport.querySelector(".YobB51jI5MqFtV09iBY1");
    if (cardsBox && isVerticalContainer(cardsBox)) {
      return {
        container: cardsBox,
        beforeEl: cardsBox.firstElementChild
      };
    }

    // ۲. والد مشترک ساختار عنوان (.D7OEPKy5xCQIi_jeGX1p) و کارت‌ها (.YobB51jI5MqFtV09iBY1)
    const mainWrap = viewport.querySelector(".hBu1dzpHunsLI149874p");
    if (mainWrap) {
      const headerBlock = mainWrap.querySelector(".D7OEPKy5xCQIi_jeGX1p");
      if (headerBlock && headerBlock.nextElementSibling && isVerticalContainer(headerBlock.nextElementSibling)) {
        const nextBox = headerBlock.nextElementSibling;
        return {
          container: nextBox,
          beforeEl: nextBox.firstElementChild
        };
      }
      if (mainWrap.children.length >= 2 && isVerticalContainer(mainWrap.children[1])) {
        return {
          container: mainWrap.children[1],
          beforeEl: mainWrap.children[1].firstElementChild
        };
      }
      if (headerBlock && isVerticalContainer(mainWrap)) {
        return {
          container: mainWrap,
          beforeEl: headerBlock.nextElementSibling
        };
      }
    }

    // ۳. روش پشتیبان ساختاری (بدون جستجوی تمام divها برای جلوگیری از کندی)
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
        const hasTrackHeader = !!(parent.querySelector("[data-testid='context-item-info-title']") || parent.querySelector("a[href^='/track/']"));
        if (!hasTrackHeader && parent.children.length >= 1 && isVerticalContainer(parent)) {
          // تا بالاترین کانتینر کارت‌ها که هنوز شامل هدر بالایی نیست بالا برو
          let topCardsContainer = parent;
          while (topCardsContainer.parentElement &&
                 topCardsContainer.parentElement !== viewport &&
                 topCardsContainer.parentElement !== rightSidebar &&
                 !topCardsContainer.parentElement.querySelector("[data-testid='context-item-info-title']") &&
                 !topCardsContainer.parentElement.querySelector("a[href^='/track/']") &&
                 isVerticalContainer(topCardsContainer.parentElement)) {
            topCardsContainer = topCardsContainer.parentElement;
          }
          if (isVerticalContainer(topCardsContainer) && topCardsContainer !== viewport) {
            return {
              container: topCardsContainer,
              beforeEl: topCardsContainer.firstElementChild
            };
          }
        }
        if (hasTrackHeader && parent.children.length >= 2 && isVerticalContainer(parent)) {
          return {
            container: parent,
            beforeEl: curr
          };
        }
        curr = parent;
      }
    }

    // ۴. روش پشتیبان کاملاً ساختاری (بدون وابستگی به اسم کلاس‌های تصادفی و حتی بدون وجود کارت‌های پایینی)
    let contentRoot = Array.from(viewport.children).find(ch =>
      ch.tagName === "DIV" && !ch.className.includes("os-scrollbar") && isVerticalContainer(ch)
    );
    while (contentRoot && contentRoot.children.length === 1 && contentRoot.firstElementChild.tagName === "DIV" && isVerticalContainer(contentRoot.firstElementChild)) {
      contentRoot = contentRoot.firstElementChild;
    }
    if (contentRoot) {
      const headerEl = contentRoot.querySelector("[data-testid='context-item-info-title']") || contentRoot.querySelector("a[href^='/track/']");
      if (headerEl) {
        let headerBlock = headerEl;
        while (headerBlock && headerBlock.parentElement !== contentRoot) {
          headerBlock = headerBlock.parentElement;
        }
        if (headerBlock && headerBlock.parentElement === contentRoot) {
          const nextSibling = headerBlock.nextElementSibling;
          if (nextSibling && isVerticalContainer(nextSibling) && !nextSibling.querySelector("a[href^='/track/']")) {
            return {
              container: nextSibling,
              beforeEl: nextSibling.firstElementChild
            };
          }
          return {
            container: contentRoot,
            beforeEl: nextSibling
          };
        }
      }
    }

    return null;
  }

  function placeCardAfterArtwork(card, rightSidebar) {
    if (!card || !rightSidebar || isPlacingCard) return;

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

      // اگر کارت متصل و دقیقاً اولین کارت داخل کانتینر کارت‌هاست (یا بلافاصله بعد از هدر بالایی) نیازی به کار نیست
      if (card.isConnected && card.parentElement) {
        const p = card.parentElement;
        if (p.classList.contains("YobB51jI5MqFtV09iBY1") && p.firstElementChild === card) {
          return;
        }
        if (p.firstElementChild === card && !p.querySelector("[data-testid='context-item-info-title']")) {
          return;
        }
      }

      clearTimeout(sidebarPlaceTimer);
      sidebarPlaceTimer = setTimeout(() => {
        sidebarPlaceTimer = 0;
        placeCardAfterArtwork(card, rightSidebar);
      }, 200);
    });
    sidebarObserver.observe(rightSidebar, { childList: true, subtree: true });
  }

  function removeFallbackUI() {
    stopSidebarObserver();
    const card = document.getElementById("lyrify-native-card");
    if (card) card.remove();
    const full = document.getElementById("lyrify-full-view");
    if (full) full.remove();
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
  }

  function findCoverImageEl() {
    return document.querySelector("[data-testid='cover-art-image']")
      || document.querySelector("[data-testid='now-playing-widget'] img[src*='scdn.co']")
      || document.querySelector("aside img[src*='i.scdn.co/image/']")
      || document.querySelector("aside img[src*='scdn.co']")
      || document.querySelector("[data-testid='now-playing-widget'] img");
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
      const rootStyle = window.getComputedStyle(document.documentElement);
      const bodyStyle = window.getComputedStyle(document.body);
      const encoreStack = rootStyle.getPropertyValue("--encore-body-font-stack").trim()
        || bodyStyle.getPropertyValue("--encore-body-font-stack").trim();
      const bodyFont = (bodyStyle.fontFamily || "").trim();
      const fontStack = encoreStack || (bodyFont ? bodyFont : "");
      if (fontStack) {
        if (card) card.style.setProperty("--lyrify-font-family", fontStack);
        if (fullView) fullView.style.setProperty("--lyrify-font-family", fontStack);
      }
    } catch (e) {}
  }

  function renderFallbackLyrics(items, lines) {
    state.fallbackItems = items;
    state.fallbackLines = lines;

    const rightSidebar = findRightSidebar();

    if (rightSidebar) {
      const targetCheck = findCardsTarget(rightSidebar);
      if (targetCheck && targetCheck.hasNativeLyrics) {
        removeFallbackUI();
        return;
      }

      let card = document.getElementById("lyrify-native-card");
      if (!card) {
        card = document.createElement("div");
        card.id = "lyrify-native-card";

        const header = document.createElement("div");
        header.className = "lyrify-card-header";
        header.innerHTML = `
          <span class="lyrify-card-title">Lyrics</span>
          <button class="lyrify-expand-btn" title="Fullscreen" type="button">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>
            </svg>
          </button>
        `;
        header.querySelector(".lyrify-expand-btn").addEventListener("click", () => {
          openFullView(state.fallbackItems, state.fallbackLines);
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
        linesContainer.appendChild(lineEl);
      });
    }

    startSync(items);
    sweep();
  }

  function openFullView(items, lines) {
    let full = document.getElementById("lyrify-full-view");
    if (full) {
      full.remove();
      return;
    }
    const useLines = (lines && lines.length) ? lines : state.fallbackLines;
    if (!useLines || !useLines.length) return;

    full = document.createElement("div");
    full.id = "lyrify-full-view";
    full.innerHTML = `
      <button class="lyrify-close-btn" type="button" title="بستن">✕</button>
      <div class="lyrify-full-inner"></div>
    `;
    document.body.appendChild(full);
    full.querySelector(".lyrify-close-btn").addEventListener("click", () => full.remove());

    applySpotifyTypography(null, full);
    applyCardDynamicColor(null, full);

    const inner = full.querySelector(".lyrify-full-inner");
    useLines.forEach((txt, idx) => {
      const lineEl = document.createElement("div");
      lineEl.className = "lyrify-full-line";
      lineEl.setAttribute("data-testid", "lyrics-line");
      lineEl.dataset.lineIdx = idx;
      lineEl.textContent = txt;
      inner.appendChild(lineEl);
    });

    sweep();
    updateActiveLines(state.lastActiveIdx);
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const full = document.getElementById("lyrify-full-view");
      if (full) full.remove();
    }
  });

  document.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest && e.target.closest("[data-testid='lyrics-button']");
    if (btn) {
      const full = document.getElementById("lyrify-full-view");
      if (full) {
        full.remove();
      } else if (state.fallbackItems && state.fallbackItems.length) {
        openFullView(state.fallbackItems, state.fallbackLines);
      }
    }
  });

  function onSongChange() {
    stopSync();
    stopSidebarObserver();
    removeFallbackUI();
    if (state.inflightSong) {
      try { sendMessage({ type: "abort", song: state.inflightSong }).catch(() => {}); } catch (e) {}
      state.inflightSong = null;
    }
    state.map = new Map();
    state.lastReqKey = "";
    state.status = "idle";
    state.errorText = "";
    state.errorUntil = 0;
    state.noLyricsTicks = 0;
    state.forceOnce = false;
    state.fallbackItems = [];
    state.fallbackLines = [];
    state.fallbackCheckedSig = "";
    state.lastActiveIdx = -1;
    state.extractedCardColor = null;
    state.extractedInactiveColor = null;
    state.extractedGradient = null;
    preloadCoverColor();
    clearInjected();
    setStatus("idle");
    scheduleGather(800);
  }

  function scheduleGather(delay) {
    clearTimeout(state.gatherTimer);
    state.gatherTimer = setTimeout(gatherAndTranslate, delay);
  }

  async function gatherAndTranslate() {
    if (!state.settings.enabled) { setStatus("off"); return; }
    if (state.busy) { scheduleGather(2000); return; }
    if (Date.now() < state.errorUntil) { setStatus("error"); return; }

    const els = lyricEls();
    const texts = els.map(getOriginalText);
    const real = texts.filter(isTranslatable);

    if (!els.length || real.length < 3) {
      if (hasRealNativeLyrics(document)) {
        removeFallbackUI();
        return;
      }
      const songInfo = readSongInfo();
      const checkKey = (songInfo.trackId || "") + "|" + (songInfo.title || "") + "|" + (songInfo.artist || "");
      if (songInfo.title && state.fallbackCheckedSig === checkKey) {
        setStatus(state.map.size ? "done" : "idle");
        return;
      }
      if (++state.noLyricsTicks >= 1) {
        if (songInfo.title) {
          try {
            state.noLyricsTicks = 0;
            const extRes = await sendMessage({ type: "fetchExternalLyrics", song: { title: songInfo.title, artist: songInfo.artist } });
            if (extRes && extRes.ok) {
              state.fallbackCheckedSig = checkKey;
              if (extRes.result && extRes.result.lines && extRes.result.lines.length) {
                const res = extRes.result;
                renderFallbackLyrics(res.items || [], res.lines);
                if (res.lines.length >= 3) {
                  scheduleGather(150);
                }
                return;
              }
            }
          } catch (err) {}
        }
        setStatus(state.map.size ? "done" : "idle");
        return;
      }
      scheduleGather(900);
      return;
    }
    state.noLyricsTicks = 0;

    // آهنگ فارسی رد می‌شود — مگر آن‌که کاربر از پاپ‌آپ «ترجمهٔ مجدد» زده باشد
    const forced = state.forceOnce;
    state.forceOnce = false;
    if (!forced && looksPersian(real.join(" "))) { setStatus("persian"); return; }

    const song = {
      trackId: state.trackId,
      title: state.title,
      artist: state.artist,
      lyricsHash: hashStr(texts.join("\n"))
    };
    const reqKey = (song.trackId || song.title) + ":" + song.lyricsHash;
    if (reqKey === state.lastReqKey && state.map.size) return;
    state.lastReqKey = reqKey;

    state.busy = true;
    setStatus("busy", real.length);
    state.inflightSong = song;
    let wdTimer = 0;
    try {
      /* watchdog: پاسخ باید حداکثر تا ۷ ثانیه برسد؛ وگرنه شبکه/پرووایدر
       * مقصد در دسترس نیست و باید خطا دیده شود، نه «در حال ترجمهٔ» بی‌پایان
       * (درخواستِ background ادامه می‌یابد و نتیجه در کش می‌نشیند) */
      const watchdog = new Promise((_, rej) => {
        wdTimer = setTimeout(() => rej(new Error("watchdog")), 7000);
      });
      const r = await Promise.race([
        sendMessage({ type: "translate", song, lines: real }),
        watchdog
      ]);
      // اگر وسط درخواست آهنگ عوض شد، نتیجه را دور بریز و برای آهنگ جدید
      // زمان‌بندی کن (درخواست قدیمی خودش با پیام abort لغو شده است)
      if (pollSig() !== state.nowSig) { scheduleGather(400); return; }
      if (!r || !r.ok) {
        if (r && r.code === "canceled") { scheduleGather(1500); return; } // لغو (مثل تب دیگر)
        state.errorText = (r && r.error) || "خطای ناشناخته";
        state.errorUntil = Date.now() + 60000; // یک دقیقه تلاش مجدد خودکار نمی‌کنیم
        setStatus("error");
        showToast(state.errorText);
        return;
      }
      r.lines.forEach((fa, i) => { if (i < real.length) state.map.set(real[i], fa); });
      setStatus("done", r.fromCache);
      sweep();
    } catch (e) {
      if (pollSig() !== state.nowSig) return; // خطای مربوط به آهنگ قبلی، رها کن
      state.errorText = (String((e && e.message) || e) === "watchdog")
        ? "پاسخی از موتور ترجمه دریافت نشد — احتمالاً سرور پرووایدر از این شبکه در دسترس نیست (فیلتر/تحریم؟). با VPN یا پرووایدر/مدل دیگر امتحان کن؛ برای تلاش مجدد کلیک کن"
        : String((e && e.message) || e);
      state.errorUntil = Date.now() + 60000;
      setStatus("error");
      showToast(state.errorText);
    } finally {
      clearTimeout(wdTimer);
      state.busy = false;
      state.inflightSong = null;
    }
  }

  function pollSig() {
    const info = readSongInfo();
    return info.trackId + "\u00a7" + info.title + "\u00a7" + info.artist;
  }

  /* ---------------- دکمهٔ شناور و وضعیت ---------------- */

  function ensureButton() {
    if (document.getElementById("fal-btn")) return;
    const b = document.createElement("button");
    b.id = "fal-btn";
    b.type = "button";
    b.dir = "rtl";
    b.title = "ترانه‌یاب";
    b.addEventListener("click", onButtonClick);
    document.documentElement.appendChild(b);
    setStatus(state.status);
  }

  async function onButtonClick() {
    if (state.busy) return;
    if (state.status === "error") {
      // کلیک روی حالت خطا = تلاش دوباره
      state.errorUntil = 0;
      state.lastReqKey = "";
      state.status = "idle";
      scheduleGather(100);
      return;
    }
    const next = !state.settings.enabled;
    state.settings.enabled = next;
    try { await sendMessage({ type: "saveSettings", patch: { enabled: next } }); } catch (e) {}
    if (next) {
      setStatus("idle");
      if (!state.map.size) scheduleGather(300);
      else sweep();
    } else {
      clearInjected();
      setStatus("off");
    }
  }

  function setStatus(kind, arg) {
    state.status = kind;
    const b = document.getElementById("fal-btn");
    if (!b) return;
    b.className = "fal-" + kind;
    const hasLines = !!lyricEls().length;
    b.classList.toggle("fal-idlepage", !hasLines);
    if (kind === "busy") {
      b.title = "در حال ترجمه…" + (typeof arg === "number" ? " (" + arg + " خط)" : "");
      b.textContent = "در حال ترجمه…";
    } else if (kind === "done") {
      b.title = "ترجمه شد" + (arg ? " (از کش)" : "");
      b.textContent = "ترجمه: روشن";
    } else if (kind === "persian") {
      b.title = "این آهنگ فارسی تشخیص داده شد — اگر اشتباه است، از پنجرهٔ افزونه «ترجمهٔ مجدد» را بزن";
      b.textContent = "فارسی";
    } else if (kind === "error") {
      b.title = state.errorText || "خطا — برای تلاش مجدد کلیک کن";
      b.textContent = "خطا (کلیک: تلاش مجدد)";
    } else if (kind === "off") {
      b.title = "ترجمه خاموش — برای روشن‌کردن کلیک کن";
      b.textContent = "ترجمه: خاموش";
    } else {
      b.title = "ترجمهٔ لایریک — برای روشن/خاموش کلیک کن";
      b.textContent = "ترجمهٔ لایریک";
    }
  }

  /* ---------------- پیام از popup ---------------- */

  api.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === "retranslate") {
      state.errorUntil = 0;
      state.lastReqKey = "";
      state.fallbackCheckedSig = "";
      state.status = "idle";
      state.noLyricsTicks = 0;
      state.forceOnce = true; // حتی اگر فارسی/عربی تشخیص داده شود، ترجمه کن
      scheduleGather(100);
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
    ensureButton();
    setStatus(state.settings.enabled ? "idle" : "off");
    setInterval(pollNowPlaying, 900);
    restoreObserver.observe(document.body, { childList: true, subtree: true });
    pollNowPlaying();
    if (!state.nowSig) scheduleGather(1500);

    try {
      api.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes.settings) return;
        state.settings = changes.settings.newValue || state.settings;
        if (state.settings.enabled) sweep();
        else { clearInjected(); setStatus("off"); }
      });
    } catch (e) { /* Chrome-compat */ }
  }

  init();
})();
