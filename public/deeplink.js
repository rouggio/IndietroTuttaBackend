// deeplink.js — shareable URLs for the current screen (user, 2026-12-07).
//
// The hash carries the VIEW STATE — the timeframe, the ticked boats, the open
// topbar panes (plus the timeline strip) and the open per-boat panels — so a
// pasted link restores the same screen on another machine. The state is
// re-written on every saveUI(), which every UI change already calls, so the
// address bar is always the current screen.
//
// Params (kept readable on purpose: MAC colons and ISO datetimes are hash-safe):
//   live=0|1        live (today, auto-refresh) vs a frozen history view
//   t=<preset>      today|yesterday|thisWeek|lastWeek|custom
//   s=, e=          custom start/end as local datetime ("2026-12-06T09:00")
//   sid=<session>   selected session (live watch if open, frozen replay if closed)
//   b=<ids>         ticked boats, comma separated (empty = none ticked = all)
//   p=<panel ids>   visible topbar panes + "playback" (the timeline strip)
//   bp=<ids>        open per-boat Leaflet panels
//   bs=<boat id>    open boat-session pane (the clicked timeline stripe name)
//   map=osm|sat     base map (streets or satellite photo)
//
// NOT linked: the contextual panes (session-detail, builder) that need a
// selection or a local draft behind them — hidden when a link is applied. A
// linked session reopens its detail pane itself, because selecting one does.

const DEEPLINK_PRESETS = ["today", "yesterday", "thisWeek", "lastWeek", "custom"];
// Panes a screen is made of: the topbar toggles + the playback strip.
// Deliberately excludes session-detail, boat-session (contextual) and builder
// (an editing session tied to the viewer's local draft).
const DEEPLINK_PANELS = [
    "device-panel", "wind-panel", "course-panel", "session-panel",
    "session-create-panel", "settings-panel", "clean-panel",
    "features-panel", "playback",
];
// Contextual/ephemeral panes: hidden when a link is applied. The boat-session
// pane is the exception — hidden here, then reopened explicitly from bs=.
const DEEPLINK_CONTEXT_PANELS = ["session-detail-panel", "boat-session-panel", "builder-panel"];

function deeplinkHash() {
    try {
        if (typeof location === "undefined" || !location.hash) return "";
        return String(location.hash).replace(/^#/, "");
    } catch { return ""; }
}
function writeDeepLinkHash(s) {
    try {
        if (typeof history !== "undefined" && typeof history.replaceState === "function") {
            history.replaceState(null, "", "#" + s);
        } else if (typeof location !== "undefined") {
            location.hash = s;
        }
    } catch {}
}
function parseDeepLink() {
    const h = deeplinkHash();
    if (!h) return null;
    const kv = {};
    h.split("&").forEach(pair => {
        if (!pair) return;
        const i = pair.indexOf("=");
        try {
            if (i < 0) { kv[decodeURIComponent(pair)] = ""; return; }
            kv[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1));
        } catch {}
    });
    const known = ["live", "t", "s", "e", "sid", "b", "p", "bp", "bs", "map"];
    if (!known.some(k => k in kv)) return null;
    const list = v => (v == null ? null : v.split(",").map(x => x.trim()).filter(Boolean));
    return {
        t: kv.t,
        s: kv.s,
        e: kv.e,
        sid: ("sid" in kv) ? String(kv.sid) : null,
        live: kv.live === "1",
        hasLive: "live" in kv,
        b: ("b" in kv) ? list(kv.b) : null,
        p: ("p" in kv) ? list(kv.p) : null,
        bp: ("bp" in kv) ? list(kv.bp) : null,
        bs: ("bs" in kv) ? String(kv.bs) : null,
        map: kv.map,
    };
}
function serializeDeepLink() {
    const parts = [`live=${UI.isLive ? 1 : 0}`, `t=${UI.timePreset || "today"}`];
    if ((UI.timePreset || "") === "custom") {
        if (UI.customStart) parts.push(`s=${UI.customStart}`);
        if (UI.customEnd) parts.push(`e=${UI.customEnd}`);
    }
    parts.push(`sid=${UI.selectedSessionId || ""}`);
    parts.push(`b=${[...selectedDeviceIds].join(",")}`);
    parts.push(`p=${DEEPLINK_PANELS.filter(id => panelVisible(document.getElementById(id))).join(",")}`);
    let openBoatPanels = [];
    try {
        const set = new Set([...boatPanels.values()].filter(p => p.open).map(p => p.id));
        // Panels queued for the first data pass are part of the screen already.
        if (typeof panelsToRestore !== "undefined") panelsToRestore.forEach(id => set.add(id));
        openBoatPanels = [...set];
    } catch {}
    parts.push(`bp=${openBoatPanels.join(",")}`);
    let boatSession = "";
    try {
        if (typeof boatSessionId !== "undefined" && boatSessionId &&
            panelVisible(document.getElementById("boat-session-panel"))) boatSession = boatSessionId;
    } catch {}
    parts.push(`bs=${boatSession}`);
    parts.push(`map=${baseMap || "osm"}`);
    return parts.join("&");
}
// Rewrite the hash when (and only when) the screen changed. replaceState keeps
// the back button clean; hash-only, so the server never sees it.
function syncDeepLink() {
    const next = serializeDeepLink();
    if (deeplinkHash() === next) return;
    writeDeepLinkHash(next);
}
// Load a linked session and enter the same view a Sessions-row click would:
// an open (scheduled/live) one becomes a live watch, a closed one a frozen
// replay of its recorded run. Resolves true when a view was entered, false for
// an unknown/stale id (the rest of the linked screen still stands).
async function restoreSessionFromLink(id) {
    UI.selectedSessionId = id; // keep sid in the bar while the row loads
    let s = null;
    try {
        const r = await fetch(`/sessions/${encodeURIComponent(id)}`);
        if (r.ok) s = await r.json();
    } catch {}
    if (!s || s.id == null) {
        UI.selectedSessionId = null;
        try { saveUI(); } catch {}
        return false;
    }
    // The transitions look the session up in sessionsCache; the linked row must
    // be in it even though the Sessions list has not been loaded yet.
    if (typeof sessionsCache !== "undefined") {
        sessionsCache = sessionsCache.filter(x => String(x.id) !== String(s.id));
        sessionsCache.push(s);
    }
    if (["finished", "abandoned"].includes(s.status)) {
        let win = [Date.now() - 3600000, Date.now()];
        try {
            if (typeof closedSessionWindow === "function") win = await closedSessionWindow(s);
        } catch {}
        try { enterFrozenReplay(s.id, win[0], win[1], "deeplink"); }
        catch (e) { console.error("deeplink: frozen replay", e); return false; }
    } else {
        try { enterLiveWatch(s.id, "deeplink"); }
        catch (e) { console.error("deeplink: live watch", e); return false; }
    }
    return true;
}
// Apply an incoming link once, before the first data fetch. Returns true when
// a whole link was applied synchronously, or a Promise for a session link
// (its row must load before the first fetch can be scoped to it).
function applyDeepLink() {
    const d = parseDeepLink();
    if (!d) return false;
    // A bare start/end pair is a custom window even without t=custom.
    if (!d.t && d.s && d.e) d.t = "custom";

    // 1. Timeframe. A live link is today by definition; otherwise the preset
    //    (and, for custom, the absolute window) is the screen.
    const liveRequested = d.hasLive ? !!d.live : null;
    if (liveRequested === true) {
        UI.timePreset = "today";
    } else {
        if (d.t && DEEPLINK_PRESETS.includes(d.t)) UI.timePreset = d.t;
        if (UI.timePreset === "custom") {
            if (d.s) UI.customStart = d.s;
            if (d.e) UI.customEnd = d.e;
        }
    }
    if (presetSelect) presetSelect.value = UI.timePreset;
    if (startPicker) startPicker.value = UI.customStart;
    if (endPicker) endPicker.value = UI.customEnd;

    // 2. Ticked boats (an empty b= is a real state: no tick = all boats).
    if (d.b) selectedDeviceIds = new Set(d.b);

    // 3. Mode: explicit when the link says so; a non-live preset implies a
    //    frozen view; a boats/panels-only link keeps the boot default (live).
    if (liveRequested !== null) setMode(liveRequested, "deeplink");
    else if (UI.timePreset !== "today") setMode(false, "deeplink");

    // 4. Base map: streets or the satellite photo.
    if (d.map === "osm" || d.map === "sat") {
        try { baseMap = setBaseMap(d.map); } catch { baseMap = d.map; }
        try { if (typeof syncSatBtn === "function") syncSatBtn(); } catch {}
    }

    // 5. Panels: the link IS the screen. Panes it does not name are closed.
    if (d.p) {
        const want = new Set(d.p);
        for (const id of DEEPLINK_PANELS) {
            const el = document.getElementById(id);
            if (el) el.style.display = want.has(id) ? "block" : "none";
        }
        for (const id of DEEPLINK_CONTEXT_PANELS) {
            const el = document.getElementById(id);
            if (el) el.style.display = "none";
        }
        if (UI.isLive) {
            const pb = document.getElementById("playback");
            if (pb) pb.style.display = "none"; // the strip is replay-only
        }
    }

    // 6. Per-boat panels are opened by refreshTracks() once their points land.
    if (d.bp) panelsToRestore = new Set(d.bp);

    // 7. The boat-session pane (clicked timeline name): reopen that boat. Its
    //    numbers are computed on the loaded tracks, so refresh()/updateTimeline
    //    Tracks() re-render it as the data lands; an empty bs= closes it.
    if (d.bs !== null) {
        if (d.bs) {
            try { openBoatSession(d.bs); } catch {}
        } else {
            const el = document.getElementById("boat-session-panel");
            if (el) el.style.display = "none";
            boatSessionId = null;
        }
    }

    // 8. Selected session: an empty sid= clears it; a real one is restored from
    //    its row (the fetch is what boot waits on before the first refresh).
    let pending = null;
    if (d.sid !== null) {
        if (d.sid) {
            pending = restoreSessionFromLink(d.sid);
        } else {
            UI.selectedSessionId = null;
            const dp = document.getElementById("session-detail-panel");
            if (dp) dp.style.display = "none";
        }
    }

    try { saveUI(); } catch {}
    return pending || true;
}

// Pasting a link into an ALREADY OPEN tab only changes the hash; reload so it
// is applied exactly like a fresh visit. Our own writes use replaceState and
// never fire this. A hash that is not one of ours is left alone.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("hashchange", () => {
        try { if (parseDeepLink()) location.reload(); } catch {}
    });
}
