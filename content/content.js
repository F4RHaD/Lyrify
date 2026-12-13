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
    "[data-testid='context-item-info-title']",
    "a[data-testid='now-playing-track-link']",
    "[data-testid='track-info-name'] a",
    "[data-testid^='now-playing-widget'] a[href^='/track/']",
    "a[href^='/track/']"
  ];
  const ARTIST_SELS = [
    "[data-testid='context-item-info-artist']",
    "[data-testid='context-item-info-subtitle']",
    "[data-testid='track-info-artists'] a",
    "[data-testid^='now-playing-widget'][data-testid$='-byline']",
    "a[href^='/artist/']"
  ];
  const TRACKLINK_SEL = "a[data-testid='now-playing-track-link'], [data-testid='track-info-name'] a, a[href^='/track/']";

  function readSongInfo() {
    let trackId = "";
    let title = "";
    let artist = "";

    const trackLinkEl = document.querySelector(TRACKLINK_SEL);
    if (trackLinkEl) {
      const href = trackLinkEl.getAttribute("href") || "";
      const m = href.match(/\/track\/([A-Za-z0-9]+)/);
      if (m) trackId = m[1];
      if (trackLinkEl.textContent) title = normText(trackLinkEl.textContent);
    }

    if (!title) title = readFirstText(TITLE_SELS);
    if (!artist) artist = readFirstText(ARTIST_SELS);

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
    gatherTimer: 0, sweepTimer: 0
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
    const a = document.querySelector(TRACKLINK_SEL);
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
  const restoreObserver = new MutationObserver(() => {
    if (state.sweepTimer) return;
    state.sweepTimer = setTimeout(() => {
      state.sweepTimer = 0;
      sweep();
      if (!state.map.size && !state.busy && state.status !== "done" &&
          Date.now() > state.errorUntil && lyricEls().length) {
        scheduleGather(700);
      }
    }, 80);
  });

  function clearInjected() {
    document.querySelectorAll(".fal-translation").forEach((n) => n.remove());
    lyricEls().forEach((el) => { delete el.dataset.faText; });
  }

  /* ---------------- چرخهٔ ترک: تشخیص تغییر آهنگ ---------------- */

  function pollNowPlaying() {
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
    const cardLines = document.querySelectorAll("#lyrify-native-card .lyrify-line-item");
    cardLines.forEach((el, idx) => {
      if (idx === activeIdx) {
        el.classList.add("fal-active");
        el.classList.remove("fal-inactive");
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        el.classList.remove("fal-active");
        el.classList.add("fal-inactive");
      }
    });

    const fullLines = document.querySelectorAll("#lyrify-full-view .lyrify-full-line");
    fullLines.forEach((el, idx) => {
      if (idx === activeIdx) {
        el.classList.add("fal-active");
        el.classList.remove("fal-inactive");
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } else {
        el.classList.remove("fal-active");
        el.classList.add("fal-inactive");
      }
    });
  }

  let sidebarObserver = null;

  function stopSidebarObserver() {
    if (sidebarObserver) {
      sidebarObserver.disconnect();
      sidebarObserver = null;
    }
  }

  function findRightSidebarCards(rightSidebar) {
    if (!rightSidebar) return null;

    // 1. Locate track element (artwork img or track link) in the right sidebar
    const trackEl = rightSidebar.querySelector("a[href^='/track/']")
      || rightSidebar.querySelector("img[src*='image'], img[src*='scdn.co'], img");
    if (!trackEl) return null;

    // 2. Locate any subsequent sections/cards (Related videos, About the artist, Credits, Next in queue)
    const sections = Array.from(rightSidebar.querySelectorAll("h2, h3, [data-testid*='card'], [data-testid*='artist'], section, div")).filter(el => {
      if (el.closest("#lyrify-native-card") || el.closest("#lyrify-full-view")) return false;
      const t = (el.textContent || "").trim();
      const tid = (el.getAttribute("data-testid") || "");
      return tid.includes("about-the-artist") ||
             tid.includes("credits") ||
             tid.includes("merch") ||
             t.startsWith("Related") ||
             t.startsWith("About the artist") ||
             t.startsWith("Credits") ||
             t.startsWith("Next in queue") ||
             t.startsWith("On tour") ||
             t.startsWith("Merch") ||
             t.startsWith("درباره") ||
             t.startsWith("ویدیو") ||
             t.startsWith("دست‌اندرکاران") ||
             t.startsWith("بعدی در صف");
    });

    if (sections.length > 0) {
      const firstSection = sections[0];

      // Collect all ancestors of trackEl up to rightSidebar
      const trackAncestors = [];
      let cur = trackEl;
      while (cur && cur !== rightSidebar) {
        trackAncestors.push(cur);
        cur = cur.parentElement;
      }

      // Walk up from firstSection to find the Lowest Common Ancestor (LCA) with trackEl
      let lca = null;
      let sectChild = null;
      let sCur = firstSection;
      while (sCur && sCur !== rightSidebar) {
        const idx = trackAncestors.indexOf(sCur);
        if (idx !== -1) {
          lca = sCur;
          break;
        }
        sectChild = sCur;
        sCur = sCur.parentElement;
      }

      if (lca && lca !== rightSidebar) {
        // Direct child of lca that contains trackEl is trackCard
        let trackCard = trackEl;
        while (trackCard && trackCard.parentElement !== lca) {
          trackCard = trackCard.parentElement;
        }

        // Direct child of lca that contains firstSection is nextCard
        let nextCard = sectChild;
        if (!nextCard || nextCard.parentElement !== lca) {
          nextCard = firstSection;
          while (nextCard && nextCard.parentElement !== lca) {
            nextCard = nextCard.parentElement;
          }
        }

        if (trackCard && trackCard.parentElement === lca) {
          return {
            container: lca,
            trackCard: trackCard,
            nextCard: (nextCard && nextCard !== trackCard) ? nextCard : trackCard.nextElementSibling
          };
        }
      }
    }

    // Fallback: If no subsequent sections exist yet, look for .os-content
    const osContent = rightSidebar.querySelector(".os-content");
    if (osContent && osContent.contains(trackEl)) {
      let trackCard = trackEl;
      while (trackCard && trackCard.parentElement !== osContent) {
        trackCard = trackCard.parentElement;
      }
      return {
        container: osContent,
        trackCard: trackCard,
        nextCard: trackCard.nextElementSibling
      };
    }

    // Fallback: check for [data-overlayscrollbars-viewport] or .os-viewport
    const viewport = rightSidebar.querySelector("[data-overlayscrollbars-viewport], .os-viewport");
    if (viewport && viewport.contains(trackEl)) {
      let container = viewport;
      if (viewport.firstElementChild && viewport.firstElementChild.contains(trackEl) && viewport.children.length === 1) {
        container = viewport.firstElementChild;
      }
      let trackCard = trackEl;
      while (trackCard && trackCard.parentElement !== container) {
        trackCard = trackCard.parentElement;
      }
      return {
        container: container,
        trackCard: trackCard,
        nextCard: trackCard.nextElementSibling
      };
    }

    // Last resort: walk up from trackEl until finding a container with multiple children
    let walk = trackEl;
    while (walk && walk.parentElement && walk.parentElement !== rightSidebar) {
      if (walk.parentElement.children.length >= 2 && !walk.parentElement.closest("a, button")) {
        return {
          container: walk.parentElement,
          trackCard: walk,
          nextCard: walk.nextElementSibling
        };
      }
      walk = walk.parentElement;
    }

    return null;
  }

  function placeCardAfterArtwork(card, rightSidebar) {
    if (!card || !rightSidebar) return;

    const info = findRightSidebarCards(rightSidebar);
    if (!info || !info.container || !info.trackCard) {
      return;
    }

    const { container, trackCard, nextCard } = info;

    // If card is already directly following trackCard inside container, nothing to do
    if (card.parentElement === container && trackCard.nextElementSibling === card) {
      return;
    }

    // Insert card immediately after trackCard
    if (nextCard && nextCard.parentElement === container && nextCard !== trackCard && nextCard !== card) {
      container.insertBefore(card, nextCard);
    } else {
      container.insertBefore(card, trackCard.nextElementSibling);
    }

    // Match margins seamlessly with container's flex gap
    try {
      const comp = window.getComputedStyle(container);
      const gapVal = parseFloat(comp.rowGap || comp.gap || "0");
      if (gapVal > 0) {
        card.style.setProperty("margin", "0", "important");
      } else {
        card.style.setProperty("margin", "0 0 16px 0", "important");
      }
      card.style.setProperty("width", "100%", "important");
      card.style.setProperty("box-sizing", "border-box", "important");
      card.style.setProperty("border-radius", "8px", "important");
      card.style.setProperty("padding", "16px", "important");
    } catch (e) {}
  }

  function observeSidebar(card, rightSidebar) {
    stopSidebarObserver();
    sidebarObserver = new MutationObserver(() => {
      placeCardAfterArtwork(card, rightSidebar);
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

  function preloadCoverColor() {
    const imgEl = document.querySelector("aside img[src*='image'], aside img[src*='scdn.co'], aside img")
      || document.querySelector("[data-testid='cover-art-image']")
      || document.querySelector("[data-testid='now-playing-widget'] img")
      || document.querySelector("img[src*='image']");

    if (imgEl && imgEl.src) {
      sendMessage({ type: "extractCoverColor", imageUrl: imgEl.src }).then(res => {
        if (res && res.ok && res.result) {
          state.extractedCardColor = res.result.cardColor;
          state.extractedGradient = res.result.gradient;
          const card = document.getElementById("lyrify-native-card");
          if (card) card.style.setProperty("background", state.extractedCardColor, "important");
          const full = document.getElementById("lyrify-full-view");
          if (full) full.style.setProperty("background", state.extractedGradient, "important");
        }
      }).catch(() => {});
    }
  }

  async function applyCardDynamicColor(card, fullView) {
    if (state.extractedCardColor) {
      if (card) card.style.setProperty("background", state.extractedCardColor, "important");
      if (fullView) fullView.style.setProperty("background", state.extractedGradient, "important");
      return;
    }

    const imgEl = document.querySelector("aside img[src*='image'], aside img[src*='scdn.co'], aside img")
      || document.querySelector("[data-testid='cover-art-image']")
      || document.querySelector("[data-testid='now-playing-widget'] img")
      || document.querySelector("img[src*='image']");

    if (imgEl && imgEl.src) {
      try {
        const res = await sendMessage({ type: "extractCoverColor", imageUrl: imgEl.src });
        if (res && res.ok && res.result) {
          state.extractedCardColor = res.result.cardColor;
          state.extractedGradient = res.result.gradient;
          if (card) card.style.setProperty("background", state.extractedCardColor, "important");
          if (fullView) fullView.style.setProperty("background", state.extractedGradient, "important");
          return;
        }
      } catch (e) {}
    }

    const fallbackColor = "#2a1515";
    const fallbackGrad = "linear-gradient(180deg, #3d1b1b 0%, #0d0d0d 100%)";
    if (card) card.style.setProperty("background", fallbackColor, "important");
    if (fullView) fullView.style.setProperty("background", fallbackGrad, "important");
  }

  function renderFallbackLyrics(items, lines) {
    state.fallbackItems = items;
    state.fallbackLines = lines;

    const rightSidebar = document.querySelector("aside[aria-label='Now playing view']")
      || document.querySelector("[data-testid='right-sidebar']")
      || document.querySelector("aside")
      || document.querySelector(".Root__right-sidebar");

    if (rightSidebar) {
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
          openFullView(items, lines);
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
    full = document.createElement("div");
    full.id = "lyrify-full-view";
    full.innerHTML = `
      <button class="lyrify-close-btn" type="button" title="بستن">✕</button>
      <div class="lyrify-full-inner"></div>
    `;
    document.body.appendChild(full);
    full.querySelector(".lyrify-close-btn").addEventListener("click", () => full.remove());

    applyCardDynamicColor(null, full);

    const inner = full.querySelector(".lyrify-full-inner");
    lines.forEach((txt, idx) => {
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
    state.lastActiveIdx = -1;
    state.extractedCardColor = null;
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
      if (++state.noLyricsTicks > 1) {
        const songInfo = readSongInfo();
        if (songInfo.title) {
          try {
            state.noLyricsTicks = 0;
            const extRes = await sendMessage({ type: "fetchExternalLyrics", song: { title: songInfo.title, artist: songInfo.artist } });
            if (extRes && extRes.ok && extRes.result && extRes.result.lines) {
              const res = extRes.result;
              renderFallbackLyrics(res.items || [], res.lines);
              scheduleGather(100);
              return;
            }
          } catch (err) {}
        }
        setStatus(state.map.size ? "done" : "idle");
        return;
      }
      scheduleGather(1000);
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
    scheduleGather(2000);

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
