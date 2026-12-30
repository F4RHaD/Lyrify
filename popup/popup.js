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
  const active = tabs && tabs.length ? tabs[0] : null;
  if (active && active.url && active.url.includes("open.spotify.com")) return active;
  try {
    const spTabs = await api.tabs.query({ url: "*://open.spotify.com/*" });
    if (spTabs && spTabs.length) return spTabs[0];
  } catch (e) {}
  return active;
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

let pollTimer = 0;

async function refreshState() {
  try {
    const r = await sendMessage({ type: "getPublicSettings" });
    if (r && r.ok && r.settings) {
      $("enabled").checked = !!r.settings.enabled;
      $("providerLine").textContent =
        "موتور: " + (r.settings.provider || "?") +
        (r.settings.model ? " — " + r.settings.model : "") +
        (r.settings.hasApiKey ? "" : " — کلید API تنظیم نشده!");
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
        return r.status;
      }
    }
  } catch (e) {
    $("statusLine").textContent = "برگهٔ فعال Spotify نیست";
  }
  return "";
}

$("enabled").addEventListener("change", async () => {
  try {
    await sendMessage({ type: "saveSettings", patch: { enabled: $("enabled").checked } });
  } catch (e) { /* ignore */ }
});

$("retranslate").addEventListener("click", async () => {
  const btn = $("retranslate");
  btn.disabled = true;
  clearInterval(pollTimer);
  try {
    const tab = await activeSpotifyTab();
    if (!tab || tab.id == null) throw new Error("no-tab");
    $("statusLine").textContent = "در حال ترجمهٔ مجدد...";
    $("statusLine").className = "status";
    await api.tabs.sendMessage(tab.id, { type: "retranslate" });
    let tries = 0;
    pollTimer = setInterval(async () => {
      tries++;
      const st = await refreshState();
      if (tries >= 20 || (st && st !== "busy" && st !== "idle" && st !== "searching")) {
        clearInterval(pollTimer);
        btn.disabled = false;
      }
    }, 600);
  } catch (e) {
    btn.disabled = false;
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
