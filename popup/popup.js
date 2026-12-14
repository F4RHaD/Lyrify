/* Lyrify — منطق popup */
"use strict";

const api = (typeof browser !== "undefined") ? browser : chrome;
const $ = (id) => document.getElementById(id);

function sendMessage(msg) {
  try {
    const r = api.runtime.sendMessage(msg);
    return (r && typeof r.then === "function") ? r : Promise.resolve(r);
  } catch (e) { return Promise.reject(e); }
}

async function activeSpotifyTab() {
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs.length ? tabs[0] : null;
}

const STATUS_FA = {
  idle: "در انتظار لایریک...",
  searching: "در حال جستجوی لایریک...",
  notfound: "لایریک این آهنگ پیدا نشد",
  busy: "در حال ترجمه...",
  done: "ترجمه شد",
  persian: "این آهنگ فارسی است",
  error: "خطا در ترجمه",
  off: "ترجمه خاموش است"
};

async function refreshState() {
  try {
    const r = await sendMessage({ type: "settings" });
    if (r && r.ok && r.settings) {
      $("enabled").checked = !!r.settings.enabled;
      $("providerLine").textContent =
        "موتور: " + (r.settings.provider || "?") +
        (r.settings.model ? " — " + r.settings.model : "") +
        (r.settings.apiKey ? "" : " — کلید API تنظیم نشده!");
    }
    const cs = await sendMessage({ type: "cacheStats" });
    if (cs && cs.ok && cs.stats) {
      const b = cs.stats.bytes || 0;
      const sizeTxt = b < 1024 ? (b + " B") : b < 1048576 ? ((b / 1024).toFixed(1) + " KB") : ((b / 1048576).toFixed(2) + " MB");
      $("cacheLine").textContent = cs.stats.count + " ترجمه (" + sizeTxt + ")";
    }
  } catch (e) { /* ignore */ }

  try {
    const tab = await activeSpotifyTab();
    if (tab && tab.id != null) {
      const r = await api.tabs.sendMessage(tab.id, { type: "getContentState" });
      if (r && r.ok) {
        const line = $("statusLine");
        line.textContent = STATUS_FA[r.status] || r.status;
        line.className = "status" +
          (r.status === "done" ? " ok" : r.status === "error" ? " bad" : "");
        if (r.status === "error" && r.errorText) line.textContent += " — " + r.errorText;
        $("songTitle").textContent = r.title || "";
        $("songArtist").textContent = r.artist || "";
        if (r.translated) $("songArtist").textContent += " (" + r.translated + " خط ترجمه‌شده)";
      }
    }
  } catch (e) {
    $("statusLine").textContent = "برگهٔ فعال Spotify نیست";
  }
}

$("enabled").addEventListener("change", async () => {
  try {
    await sendMessage({ type: "saveSettings", patch: { enabled: $("enabled").checked } });
  } catch (e) { /* ignore */ }
});

$("retranslate").addEventListener("click", async () => {
  try {
    const tab = await activeSpotifyTab();
    if (tab && tab.id != null) {
      await api.tabs.sendMessage(tab.id, { type: "retranslate" });
    }
    setTimeout(refreshState, 800);
  } catch (e) {
    $("statusLine").textContent = "برگهٔ فعال Spotify نیست";
    $("statusLine").className = "status bad";
  }
});

$("openOptions").addEventListener("click", () => {
  try { api.runtime.openOptionsPage(); } catch (e) { window.open("../options/options.html"); }
});

$("clearCache").addEventListener("click", async () => {
  try {
    await sendMessage({ type: "clearCache" });
    $("cacheLine").textContent = "کش پاک شد";
  } catch (e) { /* ignore */ }
});

refreshState();
