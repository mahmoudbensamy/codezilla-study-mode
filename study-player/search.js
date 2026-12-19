// /search : study-only YouTube search + single-video player.
// youtube.com stays blocked in the hosts file, so this server resolves it straight through DNS.
const https = require("https"), dns = require("dns"), fs = require("fs"), os = require("os"), path = require("path");

const CAP = 10; // different searches per day
const LOG = path.join(os.homedir(), ".study-player-searches.log");
const known = new Map(); // videoId -> title; only videos that came from a search can be played
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const today = () => new Date().toLocaleDateString("en-CA");

function todays() {
  try { return new Set(fs.readFileSync(LOG, "utf8").split("\n").filter((l) => l.startsWith(today() + "\t")).map((l) => l.split("\t")[1])); }
  catch (e) { return new Set(); }
}
function lookup(host, opts, cb) {
  dns.resolve4(host, (e, a) => {
    if (e) return cb(e);
    if (opts && opts.all) return cb(null, a.map((address) => ({ address, family: 4 })));
    cb(null, a[0], 4);
  });
}
function get(url) {
  return new Promise((ok, fail) => {
    const req = https.get(url, { lookup, timeout: 10000, headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9", Cookie: "PREF=f2=8000000; SOCS=CAI" // PREF = YouTube restricted mode
    } }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return fail(new Error("YouTube answered " + r.statusCode)); }
      const chunks = []; r.on("data", (c) => chunks.push(c)); r.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    });
    req.on("timeout", () => req.destroy(new Error("timeout"))); req.on("error", fail);
  });
}
async function search(q) {
  const html = await get("https://www.youtube.com/results?hl=en&search_query=" + encodeURIComponent(q));
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!m) throw new Error("YouTube changed its page layout");
  const out = [];
  (function walk(o) {
    if (!o || typeof o !== "object" || out.length >= 12) return;
    const v = o.videoRenderer;
    if (v && v.lengthText) { // live streams have no length
      const secs = v.lengthText.simpleText.split(":").reduce((a, n) => a * 60 + Number(n), 0);
      if (secs >= 120) out.push({ id: v.videoId, title: v.title.runs[0].text, by: (v.ownerText && v.ownerText.runs[0].text) || "", len: v.lengthText.simpleText });
      return;
    }
    Object.values(o).forEach(walk);
  })(JSON.parse(m[1]));
  return out;
}

const send = (res, code, body) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }); res.end(body); };
const page = (css, body) => '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Study search</title><style>' + css + '</style></head><body>' + body + "</body></html>";

async function handle(u, res, css, enabled, allowed = {}) {
  if (!enabled) return send(res, 403, "Study mode is off.");
  const q = (u.searchParams.get("q") || "").trim().replace(/\s+/g, " ").slice(0, 120);
  const v = u.searchParams.get("v") || "";
  const back = "/search?q=" + encodeURIComponent(q);
  if (v) {
    if (allowed[v] && !known.has(v)) known.set(v, allowed[v]); // allowlisted in config (study.videos)
    if (!known.has(v)) { res.writeHead(302, { Location: back }); return res.end(); }
    const src = "https://www.youtube-nocookie.com/embed/" + v + "?rel=0&enablejsapi=1&origin=" + encodeURIComponent("http://127.0.0.1:8765");
    return send(res, 200, page(css, '<div id="wback"><a id="b" href="' + esc(back) + '">&larr; Results</a> &nbsp; ' + esc(known.get(v)) + '</div>' +
      '<iframe id="p" style="border:0;width:100%;height:90vh" src="' + esc(src) + '" allow="autoplay; encrypted-media; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>' +
      // leave as soon as the video ends, before the end-screen suggestions can be used
      '<script>var f=document.getElementById("p");function l(){f.contentWindow.postMessage(JSON.stringify({event:"listening",id:1,channel:"widget"}),"*")}' +
      'f.addEventListener("load",function(){var n=0,t=setInterval(function(){l();if(++n>10)clearInterval(t)},700)});' +
      'addEventListener("message",function(e){if(e.source!==f.contentWindow)return;try{var d=JSON.parse(e.data);if(d.info&&d.info.playerState===0)location.href=document.getElementById("b").href}catch(x){}});</script>'));
  }
  let used = todays(), body = "";
  if (q) {
    const key = q.toLowerCase();
    if (!used.has(key) && used.size >= CAP) body = '<div class="msg">Daily limit reached (' + CAP + " searches). Back tomorrow.</div>";
    else try {
      const items = await search(q);
      if (!used.has(key)) { fs.appendFileSync(LOG, today() + "\t" + key + "\n"); used.add(key); }
      items.forEach((i) => known.set(i.id, i.title));
      body = '<div class="grid">' + items.map((i) => '<a class="card" href="' + esc(back + "&v=" + i.id) + '"><div class="th"><img alt="" src="https://img.youtube.com/vi/' + i.id + '/mqdefault.jpg"></div><div class="ct">' +
        esc(i.title) + '</div><div style="color:#aaa;font-size:12px">' + esc(i.by) + " &middot; " + esc(i.len) + "</div></a>").join("") + "</div>";
    } catch (e) { body = '<div class="msg">Search failed: ' + esc(e.message) + "</div>"; }
  }
  send(res, 200, page(css, '<form id="tools" action="/search"><input id="q" name="q" placeholder="What are you studying?" value="' + esc(q) + '" autofocus> <span class="msg">' +
    used.size + "/" + CAP + " today</span></form>" + body));
}
module.exports = { handle, search };
