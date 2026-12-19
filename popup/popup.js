// Toolbar popup: enter deal/reward codes, see the minutes balance, and spend minutes to open YouTube.
// Talks to the local manager (the same one the Study Manager page uses).
var BASE = "http://127.0.0.1:8765";
var HEADERS = { "X-Manager": "1", "Content-Type": "application/json" };
var $ = function (id) { return document.getElementById(id); };
var st = null, busy = false;

function api(method, path, body) {
  return fetch(BASE + path, { method: method, headers: HEADERS, body: body ? JSON.stringify(body) : undefined, cache: "no-store" })
    .then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.error || "حصل خطأ");
        return j;
      });
    });
}
function two(n) { return ("0" + n).slice(-2); }
function hm(t) { var d = new Date(t); return two(d.getHours()) + ":" + two(d.getMinutes()); }
function say(text, bad) { var m = $("msg"); m.textContent = text || ""; m.className = bad ? "bad" : "ok"; }
function setStatus(text, cls) { var s = $("status"); s.textContent = text; s.className = cls || ""; }

function loadChosen() { try { return JSON.parse(localStorage.getItem("groups") || "null"); } catch (e) { return null; } }
function picked() { return Array.prototype.map.call($("groups").querySelectorAll("input:checked"), function (c) { return c.value; }); }
function saveChosen() { try { localStorage.setItem("groups", JSON.stringify(picked())); } catch (e) {} }
function renderGroups(list) {
  var box = $("groups"), key = list.join("|");
  if (box.getAttribute("data-key") === key) return;
  box.setAttribute("data-key", key);
  box.textContent = "";
  var saved = loadChosen();
  list.forEach(function (g) {
    var l = document.createElement("label"), c = document.createElement("input");
    c.type = "checkbox"; c.value = g; c.checked = saved ? saved.indexOf(g) >= 0 : g === "YouTube";
    c.onchange = saveChosen;
    l.appendChild(c); l.appendChild(document.createTextNode(" " + g));
    box.appendChild(l);
  });
}

function renderDeals(list) {
  var box = $("deals");
  box.textContent = "";
  if (!list.length) { box.textContent = "مفيش صفقات معلّقة."; return; }
  list.forEach(function (d) {
    var row = document.createElement("div"), left = Math.ceil((d.deadline - Date.now()) / 60000);
    row.textContent = "صفقة " + d.n + ": خلّص قبل " + hm(d.deadline) + " عشان تاخد " + d.minutes + " دقيقة (" + (left > 0 ? "باقي " + left + " د" : "الميعاد فات") + ")";
    if (left <= 0) row.className = "late";
    box.appendChild(row);
  });
}

function draw() {
  var s = st;
  if (!s) {
    setStatus("المدير مش شغّال. افتح Study Manager.", "locked");
    $("redeemDeal").disabled = true; $("redeemReward").disabled = true; $("spend").disabled = true;
    return;
  }
  $("bal").textContent = s.balance || 0; $("bal").dir = "ltr";
  renderGroups(s.available || []);
  renderDeals(s.deals || (s.deal ? [s.deal] : []));
  var mins = $("mins");
  var room = (s.balance || 0) + (s.debtLimit || 0);
  if (document.activeElement !== mins && (!mins.value || +mins.value > room)) mins.value = room > 0 ? Math.min(s.balance > 0 ? s.balance : room, 240) : "";
  if (!s.configured) setStatus("لسه ما اتظبطش: ملف pass.secret ناقص في فولدر المشروع.", "locked");
  else if (s.active) setStatus("مفتوح: " + (s.groups && s.groups.length ? s.groups.join("، ") : "اليوتيوب") + ". باقي " + Math.max(0, Math.ceil((s.until - Date.now()) / 60000)) + " دقيقة.", "open");
  else if (s.locked) setStatus("المواقع مقفولة لباقي النهاردة: فات ميعاد صفقة.", "locked");
  else if (s.deals && s.deals.length) setStatus("عندك " + s.deals.length + " صفقة معلّقة. الميعاد بتاع كل واحدة بيحسب لوحده.");
  else setStatus("المواقع المحجوبة مقفولة.");
  $("redeemDeal").disabled = busy || !s.configured || s.locked;
  $("redeemReward").disabled = busy || !s.configured || s.locked;
  $("spend").disabled = busy || !s.configured || s.locked || s.active || !(room > 0);
  if (s.active) { try { chrome.runtime.sendMessage({ type: "sync" }); } catch (e) {} }
}

function drawGame() {
  var g = st && st.game, info = $("gameInfo"), b = $("play");
  if (!g || !g.enabled) { info.textContent = ""; b.style.display = "none"; return; }
  b.style.display = "";
  var t = g.ticket, used = st.gamesToday || 0, bal = st.balance || 0;
  if (t && t.state === "armed") info.textContent = "التذكرة جاهزة: افتح اللعبة قبل " + hm(t.armedUntil);
  else if (t) info.textContent = "ماتش شغال...";
  else if (!g.guard) info.textContent = "اضغط Apply في المدير مرة واحدة";
  else info.textContent = "الماتش = " + g.price + " د (النهارده " + used + "/" + g.dailyCap + ")";
  b.disabled = busy || !!t || !g.guard || !!st.locked || bal + (st.debtLimit || 0) < g.price || used >= g.dailyCap;
}
$("play").onclick = function () {
  busy = true; draw(); drawGame();
  api("POST", "/api/pass/game-start", {})
    .then(function () { say("وافق على رسالة Windows عشان تتفعّل التذكرة.", false); })
    .catch(function (e) { say(e.message, true); })
    .then(function () { busy = false; return refresh(); });
};

function refresh() {
  return api("GET", "/api/pass/state").then(function (s) { st = s; draw(); drawGame(); }).catch(function () { st = null; draw(); drawGame(); });
}

function waitForPass(tries) {
  return refresh().then(function () {
    if (st && st.active) { say("اتفتحت.", false); return; }
    if (tries <= 0) { say("المرور ما بدأش. لو رفضت رسالة Windows، دقايقك رجعت للرصيد.", true); return refresh(); }
    return new Promise(function (ok) { setTimeout(ok, 2000); }).then(function () { return waitForPass(tries - 1); });
  });
}

function redeem(inputId, letter) {
  var box = $(inputId), code = box.value.trim();
  if (!code) { say("اكتب الكود.", true); return; }
  var first = code.replace(/[^A-Za-z]/g, "").charAt(0).toUpperCase();
  if (first !== letter) { say(letter === "D" ? "ده مش كود صفقة. كود الصفقة بيبدأ بحرف D." : "ده مش كود مكافأة. كود المكافأة بيبدأ بحرف R.", true); return; }
  busy = true; draw();
  api("POST", "/api/pass/redeem", { code: code })
    .then(function (r) {
      box.value = "";
      say(r.kind === "deal" ? "الصفقة اتسجلت. العدّاد شغّال." : "اتضاف " + r.added + " دقيقة للرصيد. رصيدك " + r.balance + ".", false);
    })
    .catch(function (e) { say(e.message, true); })
    .then(function () { busy = false; return refresh(); });
}
$("redeemDeal").onclick = function () { redeem("deal", "D"); };
$("redeemReward").onclick = function () { redeem("reward", "R"); };
$("deal").onkeydown = function (e) { if (e.key === "Enter") $("redeemDeal").click(); };
$("reward").onkeydown = function (e) { if (e.key === "Enter") $("redeemReward").click(); };

$("spend").onclick = function () {
  var m = Math.floor(+$("mins").value), gs = picked();
  if (!gs.length) { say("اختار موقع واحد على الأقل.", true); return; }
  if (!(m >= 1)) { say("اكتب عدد الدقايق.", true); return; }
  busy = true; draw();
  api("POST", "/api/pass/spend", { minutes: m, groups: gs })
    .then(function () { say("وافق على رسالة Windows اللي هتظهر...", false); return waitForPass(20); })
    .catch(function (e) { say(e.message, true); })
    .then(function () { busy = false; return refresh(); });
};

refresh();
setInterval(function () { if (!busy) refresh(); }, 5000);
$("deal").focus();
