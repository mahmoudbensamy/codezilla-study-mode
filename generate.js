// Generates blocked-domains.txt and the browser extension (rules.json + manifest.json) from config.json.
// Usage: node generate.js   (or require("./generate.js").generate(rootDir))
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PLAYER = "http://127.0.0.1:8765";
const RE_DOMAIN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
const RE_ID = /^[A-Za-z0-9_-]{2,64}$/;
const RE_CHANNEL = /^UC[A-Za-z0-9_-]{22}$/;
const RE_HANDLE = /^@[A-Za-z0-9._-]{2,60}$/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Break pass: what a redeemed code switches off for a while. Missing in config.json = these defaults.
function passSettings(cfg) {
  return Object.assign({ groups: ["YouTube"], redirects: ["youtube"], graceMinutes: 10 }, cfg && cfg.pass);
}

function validate(cfg) {
  const err = [];
  if (!cfg || typeof cfg !== "object") throw new Error("config is not an object");
  const iv = cfg.guard && cfg.guard.intervalMinutes;
  if (!Number.isInteger(iv) || iv < 1 || iv > 1440) err.push("guard interval must be 1-1440 minutes");
  (cfg.blockedDomains || []).forEach((d) => { if (!RE_DOMAIN.test(d.domain || "")) err.push("bad blocked domain: " + d.domain); });
  (cfg.redirects || []).forEach((r) => {
    if (!r.name) err.push("redirect without a name");
    if (!Array.isArray(r.domains) || !r.domains.length || !r.domains.every((d) => RE_DOMAIN.test(d))) err.push("bad domains in redirect: " + r.name);
    if (!/^https?:\/\/[^\s]+$/i.test(r.target || "")) err.push("bad target in redirect: " + r.name);
  });
  const ps = passSettings(cfg);
  if (!Number.isInteger(ps.graceMinutes) || ps.graceMinutes < 0 || ps.graceMinutes > 120) err.push("pass graceMinutes must be 0-120");
  if (!Array.isArray(ps.groups) || !Array.isArray(ps.redirects)) err.push("pass groups and redirects must be lists");
  const s = cfg.study || {};
  (s.embedExemptSites || []).forEach((d) => { if (!RE_DOMAIN.test(d)) err.push("bad exempt site: " + d); });
  (s.playlists || []).forEach((p) => { if (!RE_ID.test(p.id || "")) err.push("bad playlist id: " + p.id); });
  (s.videos || []).forEach((v) => { if (!/^[A-Za-z0-9_-]{11}$/.test(v.id || "")) err.push("bad video id: " + v.id); });
  (s.channels || []).forEach((c) => {
    if (!RE_CHANNEL.test(c.channelId || "")) err.push("bad channel id (must start with UC): " + c.channelId);
    if (c.handle && !RE_HANDLE.test(c.handle)) err.push("bad handle: " + c.handle);
    (c.courses || []).forEach((p) => { if (!RE_ID.test(p.id || "")) err.push("bad course id: " + p.id); });
  });
  if (err.length) throw new Error(err.join("; "));
}

// Rule sets: "redirect" always applies. Every other set belongs to one group of blocked sites (YouTube, LinkedIn, ...)
// and is switched off by the extension's background script while a break pass has that group open.
const slugOf = (g) => "g-" + (String(g).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x");
function groupOfDomain(cfg, domain) {
  const d = String(domain).toLowerCase();
  const hit = (cfg.blockedDomains || []).find((b) => { const x = String(b.domain).toLowerCase(); return x === d || x.endsWith("." + d) || d.endsWith("." + x); });
  return hit ? (hit.group || "Other") : null;
}
function buildRules(cfg) {
  const sets = { redirect: [] }, groupSets = {};
  let n = 1;
  const where = (group) => {
    if (!group) return "redirect";
    const id = slugOf(group);
    if (Object.keys(groupSets).some((g) => g !== group && groupSets[g] === id)) throw new Error("two site groups have the same short name: " + group);
    groupSets[group] = id;
    return id;
  };
  const add = (set, priority, action, condition) => { (sets[set] = sets[set] || []).push({ id: n++, priority, action, condition }); };

  (cfg.redirects || []).filter((r) => r.enabled).forEach((r) =>
    add(where(groupOfDomain(cfg, r.domains[0])), 1, { type: "redirect", redirect: { url: r.target } }, Object.assign({ requestDomains: r.domains, resourceTypes: ["main_frame"] }, (r.excludeDomains && r.excludeDomains.length) ? { excludedRequestDomains: r.excludeDomains } : {})));

  const s = cfg.study || {};
  if (s.enabled) {
    const yt = where(groupOfDomain(cfg, "youtube.com"));
    add(yt, 1, { type: "block" }, {
      requestDomains: ["youtube-nocookie.com"],
      excludedInitiatorDomains: [...(s.embedExemptSites || []), "youtube-nocookie.com"],
      resourceTypes: ["main_frame", "sub_frame"]
    });
    const allowed = [];
    const forList = (id, ch) => {
      allowed.push(id);
      const base = PLAYER + "/?list=" + id + (ch ? "&ch=" + ch : "");
      add(yt, 2, { type: "redirect", redirect: { url: base } }, {
        regexFilter: "^https?://(www\\.|m\\.)?youtube\\.com/playlist\\?(.*&)?list=" + id + "(&.*)?$", resourceTypes: ["main_frame"] });
      add(yt, 2, { type: "redirect", redirect: { url: base } }, {
        regexFilter: "^https?://(www\\.|m\\.)?youtube\\.com/watch\\?(.*&)?list=" + id + "(&.*)?$", resourceTypes: ["main_frame"] });
      add(yt, 3, { type: "redirect", redirect: { regexSubstitution: base + "&v=\\1" } }, {
        regexFilter: "^https?://(?:www\\.|m\\.)?youtube\\.com/watch\\?v=([A-Za-z0-9_-]+)&.*list=" + id, resourceTypes: ["main_frame"] });
    };
    (s.playlists || []).forEach((p) => forList(p.id));
    (s.channels || []).forEach((c) => {
      const up = "UU" + c.channelId.slice(2);
      allowed.push(up);
      const alts = ["channel/" + esc(c.channelId)];
      if (c.handle) alts.unshift(esc(c.handle), "c/" + esc(c.handle.slice(1))); // @Name and the old /c/Name links
      add(yt, 2, { type: "redirect", redirect: { url: PLAYER + "/?list=" + up } }, {
        regexFilter: "^https?://(www\\.|m\\.)?youtube\\.com/(" + alts.join("|") + ")(/.*)?$",
        isUrlFilterCaseSensitive: false, resourceTypes: ["main_frame"] });
      (c.courses || []).forEach((p) => forList(p.id, up));
    });
    // single allowlisted videos (study.videos): youtube.com/watch?v=ID and youtu.be/ID open in the local player.
    // Plain urlFilter rules (no regex): even a few IDs in one regex go over Chrome's 2KB compiled-regex limit.
    (s.videos || []).forEach((v) => {
      const to = { type: "redirect", redirect: { url: PLAYER + "/search?v=" + v.id } };
      ["||youtube.com/watch?v=" + v.id, "||youtube.com/watch?*&v=" + v.id, "||youtu.be/" + v.id].forEach((f) =>
        add(yt, 3, to, { urlFilter: f, isUrlFilterCaseSensitive: true, resourceTypes: ["main_frame"] }));
    });
    // single videos picked in the local search page or allowlisted above (the player checks the id itself)
    add(yt, 4, { type: "allow" }, { urlFilter: "||www.youtube-nocookie.com/embed/", initiatorDomains: ["127.0.0.1"], resourceTypes: ["sub_frame"] });
    // one light urlFilter rule per allowed list (a single big regex exceeds Chrome's 2KB regex memory limit)
    allowed.forEach((id) => {
      add(yt, 4, { type: "allow" }, {
        urlFilter: "||www.youtube-nocookie.com/embed/*?list=" + id,
        resourceTypes: ["sub_frame"] });
    });
  }
  Object.keys(sets).forEach((k) => sets[k].forEach((r) => { if (r.condition.regexFilter) new RegExp(r.condition.regexFilter); }));
  return { sets, groupSets };
}

// Per site group: its rule set (if any), its blocked domains and where its tabs go when the group is closed.
function groupInfoOf(cfg, groupSets) {
  const info = {};
  (cfg.blockedDomains || []).filter((d) => d.enabled).forEach((d) => {
    const g = d.group || "Other";
    if (!info[g]) info[g] = { set: groupSets[g] || null, domains: [], target: "" };
    info[g].domains.push(d.domain);
  });
  (cfg.redirects || []).filter((r) => r.enabled).forEach((r) => {
    const g = groupOfDomain(cfg, r.domains[0]);
    if (g && info[g] && !info[g].target) info[g].target = r.target;
    if (g && info[g] && r.excludeDomains) info[g].exclude = r.excludeDomains;
  });
  return info;
}

// Runs inside the browser: keeps each group's rule set in step with the break pass served by the local manager,
// and sends tabs that are still open on a closed group to its redirect target.
// Fails closed: if the manager is unreachable or the pass has expired, every rule set stays on.
function backgroundJs(groupInfo, withTimer) {
  return [
    "// GENERATED by generate.js. Do not edit by hand.",
    "const STATE_URL = " + JSON.stringify(PLAYER + "/pass-state") + ";",
    "const GROUPS = " + JSON.stringify(groupInfo) + "; // site group -> { set: rule set id, domains, target }",
    "async function sweep(names) {",
    "  for (const g of names) {",
    "    const info = GROUPS[g];",
    "    if (!info || !info.domains.length) continue;",
    "    let tabs = [];",
    "    try { tabs = await chrome.tabs.query({ url: info.domains.map((d) => \"*://*.\" + d + \"/*\") }); } catch (e) {}",
    "    for (const t of tabs) { try { if ((info.exclude || []).includes(new URL(t.url).hostname)) continue; await chrome.tabs.update(t.id, { url: info.target || \"about:blank\" }); } catch (e) {} }",
    "  }",
    "}",
    "async function sync() {",
    "  let open = [], reachable = false;",
    "  try {",
    "    const s = await (await fetch(STATE_URL, { cache: \"no-store\" })).json();",
    "    reachable = true;",
    "    if (s.active === true && Number(s.until) > Date.now()) open = (Array.isArray(s.groups) && s.groups.length ? s.groups : [\"YouTube\"]).map((g) => String(g).toLowerCase());",
    "  } catch (e) { /* manager not running: stay blocked */ }",
    "  const disable = [], enable = [], closed = [];",
    "  Object.keys(GROUPS).forEach((g) => {",
    "    const isOpen = open.includes(g.toLowerCase()), set = GROUPS[g].set;",
    "    if (set) (isOpen ? disable : enable).push(set);",
    "    if (!isOpen) closed.push(g);",
    "  });",
    "  if (disable.length || enable.length) await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: disable, enableRulesetIds: enable });",
    "  if (reachable) await sweep(closed);",
    "}",
    "chrome.runtime.onInstalled.addListener(sync);",
    "chrome.runtime.onStartup.addListener(sync);",
    "chrome.alarms.onAlarm.addListener((a) => { if (a.name === \"pass-sync\") sync(); });",
    "chrome.runtime.onMessage.addListener((m) => { if (m && m.type === \"sync\") sync(); });",
    "chrome.alarms.create(\"pass-sync\", { periodInMinutes: 0.5 });",
    ...(withTimer ? ['importScripts("timer-bg.js");'] : []),
    "sync();",
    ""
  ].join("\n");
}

// The toolbar popup (balance + code entry) lives in <root>/popup/. It is copied into the extension if present.
const POPUP_FILES = ["popup.html", "popup.js"];
const TIMER_FILES = ["timer.js", "timer-bg.js"];
function readTimer(root) {
  const out = {};
  TIMER_FILES.forEach((f) => { try { out[f] = fs.readFileSync(path.join(root, "popup", f), "utf8"); } catch (e) {} });
  return TIMER_FILES.every((f) => out[f] !== undefined) ? out : null;
}
const ICON_SIZES = [16, 32, 48, 128];
const ICONS = Object.fromEntries(ICON_SIZES.map((s) => [String(s), "icon" + s + ".png"]));
const hasIcons = (root) => ICON_SIZES.every((s) => fs.existsSync(path.join(root, "popup", "icon" + s + ".png")));
function readPopup(root) {
  const out = {};
  POPUP_FILES.forEach((f) => { try { out[f] = fs.readFileSync(path.join(root, "popup", f), "utf8"); } catch (e) {} });
  return POPUP_FILES.every((f) => out[f] !== undefined) ? out : null;
}

function buildManifest(cfg, versionSource, withPopup, withIcons, resources, withTimer) {
  const doms = new Set();
  (cfg.redirects || []).filter((r) => r.enabled).forEach((r) => r.domains.forEach((d) => doms.add(d)));
  if ((cfg.study || {}).enabled) doms.add("youtube.com");
  (cfg.blockedDomains || []).filter((d) => d.enabled).forEach((d) => doms.add(d.domain)); // so open tabs on blocked sites can be found
  const ver = "1." + (parseInt(crypto.createHash("sha256").update(versionSource).digest("hex").slice(0, 6), 16) % 100000);
  return {
    manifest_version: 3,
    name: (cfg.extension && cfg.extension.name) || "Distraction Redirects",
    version: ver,
    description: "Managed by the Study & Guard Manager. Do not edit by hand.",
    permissions: ["declarativeNetRequest", "alarms"],
    host_permissions: [...doms].map((d) => "*://*." + d + "/*").concat(PLAYER + "/*"),
    background: { service_worker: "background.js" },
    ...(withPopup ? { action: { default_popup: "popup.html", default_title: (cfg.extension && cfg.extension.name) || "Distraction Redirects", ...(withIcons ? { default_icon: ICONS } : {}) } } : {}),
    ...(withIcons ? { icons: ICONS } : {}),
    ...(withTimer ? { content_scripts: [{ matches: [...new Set((cfg.blockedDomains || []).filter((d) => d.enabled && !/^i\./.test(d.domain)).map((d) => "*://*." + d.domain + "/*"))], js: ["timer.js"], run_at: "document_idle" }] } : {}),
    declarative_net_request: { rule_resources: resources }
  };
}

function blockedText(cfg, skipGroups) {
  const out = [
    "# GENERATED by the Study & Guard Manager from config.json. Edit domains in the app, not here.",
    "# One domain per line. Lines starting with # are ignored (a '# domain' line is a disabled domain).",
    "# The hosts file has no wildcards, so every subdomain is listed separately.",
    ""
  ];
  const groups = new Map();
  (cfg.blockedDomains || []).filter((d) => !(skipGroups || []).includes(d.group)).forEach((d) => { const g = d.group || "Other"; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(d); });
  groups.forEach((list, g) => {
    out.push("# --- " + g + " ---");
    list.forEach((d) => out.push((d.enabled ? "" : "# ") + d.domain.toLowerCase()));
    out.push("");
  });
  return out.join("\n");
}

function generate(root) {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
  validate(cfg);
  if (!(cfg.blockedDomains || []).some((d) => d.enabled)) throw new Error("at least one blocked domain must be enabled (installer needs a non-empty list)");
  const built = buildRules(cfg), sets = built.sets;
  const fileOf = (id) => (id === "redirect" ? "rules.json" : "rules-" + id + ".json");
  const ruleFiles = {};
  Object.keys(sets).forEach((id) => { ruleFiles[fileOf(id)] = JSON.stringify(sets[id], null, 2) + "\n"; });
  const names = Object.keys(ruleFiles).sort();
  const rulesText = names.map((f) => ruleFiles[f]).join("");
  const resources = Object.keys(sets).map((id) => ({ id, enabled: true, path: fileOf(id) }));
  const timer = readTimer(root);
  const bg = backgroundJs(groupInfoOf(cfg, built.groupSets), !!timer);
  const popup = readPopup(root), withIcons = hasIcons(root);
  const manifestJson = JSON.stringify(buildManifest(cfg, rulesText + bg + (popup ? popup["popup.html"] + popup["popup.js"] : "") + (timer ? timer["timer.js"] + timer["timer-bg.js"] : ""), !!popup, withIcons, resources, !!timer), null, 2) + "\n";
  const extDir = path.join(root, "extension");
  fs.mkdirSync(extDir, { recursive: true });
  const existing = fs.readdirSync(extDir).filter((f) => /^rules(-.*)?\.json$/.test(f)).sort();
  const prev = existing.map((f) => fs.readFileSync(path.join(extDir, f), "utf8")).join("");
  existing.filter((f) => !(f in ruleFiles)).forEach((f) => { try { fs.unlinkSync(path.join(extDir, f)); } catch (e) {} });
  names.forEach((f) => fs.writeFileSync(path.join(extDir, f), ruleFiles[f]));
  fs.writeFileSync(path.join(extDir, "background.js"), bg);
  TIMER_FILES.forEach((f) => { const p = path.join(extDir, f); if (timer) fs.writeFileSync(p, timer[f]); else { try { fs.unlinkSync(p); } catch (e) {} } });
  fs.writeFileSync(path.join(extDir, "manifest.json"), manifestJson);
  ICON_SIZES.forEach((s) => { const p = path.join(extDir, "icon" + s + ".png"); if (withIcons) fs.copyFileSync(path.join(root, "popup", "icon" + s + ".png"), p); else { try { fs.unlinkSync(p); } catch (e) {} } });
  POPUP_FILES.forEach((f) => { const p = path.join(extDir, f); if (popup) fs.writeFileSync(p, popup[f]); else { try { fs.unlinkSync(p); } catch (e) {} } });
  fs.writeFileSync(path.join(root, "blocked-domains.txt"), blockedText(cfg));
  try { fs.unlinkSync(path.join(root, "blocked-domains.pass.txt")); } catch (e) {} // old per-pass list, no longer used
  return { rulesChanged: prev !== rulesText, rules: Object.keys(sets).reduce((a, k) => a + sets[k].length, 0), version: JSON.parse(manifestJson).version };
}

module.exports = { generate, validate, passSettings };
if (require.main === module) {
  try { console.log(JSON.stringify(generate(__dirname))); }
  catch (e) { console.error("ERROR: " + e.message); process.exit(1); }
}
