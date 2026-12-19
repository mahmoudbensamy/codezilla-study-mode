// On-page countdown for a site opened with the break balance. Injected on every managed blocked domain.
(() => {
  if (window.top !== window || window.__hgTimer) return;
  window.__hgTimer = true;
  const ask = (msg) => new Promise((ok) => { try { chrome.runtime.sendMessage(msg, (r) => ok(chrome.runtime.lastError ? null : r)); } catch (e) { ok(null); } });
  let st = null, host = null, pill = null, panel = null, note = "", lastFetch = 0, lastHtml = "";

  function build() {
    host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = '<style>' +
      '.p{pointer-events:auto;font:600 13px/20px system-ui,Segoe UI,Tahoma,sans-serif;color:#fff;background:#1f6f43;border-radius:0 0 10px 10px;padding:0 12px;cursor:pointer;direction:ltr;box-shadow:0 2px 8px #0006;user-select:none;white-space:nowrap}' +
      '.p.low{background:#b32d2d}.p.off{background:#555}' +
      '.m{pointer-events:auto;margin-top:2px;background:#222;color:#fff;font:13px system-ui,Segoe UI,Tahoma,sans-serif;border-radius:10px;padding:8px 10px;direction:rtl;text-align:center;box-shadow:0 4px 14px #0008;display:none}' +
      '.m button{font:inherit;margin:3px;padding:4px 10px;border:0;border-radius:6px;background:#2e9e62;color:#fff;cursor:pointer}' +
      '.m button:disabled{background:#555;cursor:not-allowed}' +
      '</style><div class="p" id="p"></div><div class="m" id="m"></div>';
    pill = root.getElementById("p"); panel = root.getElementById("m");
    pill.addEventListener("click", () => { panel.style.display = panel.style.display === "block" ? "none" : "block"; draw(); });
    (document.documentElement || document.body).appendChild(host);
  }
  const fmt = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; const p = (n) => String(n).padStart(2, "0"); return (h ? h + ":" + p(m) : p(m)) + ":" + p(x); };

  async function refresh() { lastFetch = Date.now(); const s = await ask({ type: "timer-state" }); if (s && s.ok) st = s; }
  async function spend(min) {
    note = "وافق على نافذة الأدمن…"; draw();
    const before = st ? st.until : 0;
    const r = await ask({ type: "timer-spend", minutes: min });
    if (!r || !r.ok) { note = (r && r.error) || "ما اشتغلش"; draw(); return; }
    for (let i = 0; i < 40; i++) { await new Promise((z) => setTimeout(z, 1500)); await refresh(); if (st && st.until > before) { note = "اتزاد " + min + " دقيقة"; break; } }
    if (!(st && st.until > before)) note = "لسه مستني موافقة الأدمن";
    draw();
  }
  function draw() {
    if (!host || !st) return;
    const left = st.until - Date.now(), live = st.active && left > 0;
    pill.className = "p" + (!live ? " off" : left <= 60000 ? " low" : "");
    pill.textContent = live ? "⏱ " + fmt(left) + (st.balance + st.debtLimit > 0 && left <= 180000 ? "  ＋" : "") : "⏱ انتهى";
    if (panel.style.display !== "block" && !(live && st.balance + st.debtLimit > 0 && left <= 180000)) { panel.style.display = "none"; return; }
    if (panel.style.display !== "block") panel.style.display = "block";
    const b = st.balance, mk = (n) => '<button data-m="' + n + '"' + (n > b + st.debtLimit || !live ? " disabled" : "") + ">＋" + n + "</button>";
    const html = '<div>الرصيد: <b dir="ltr">' + b + '</b> دقيقة</div><div>' + [5, 10, 15].map(mk).join("") +
      (b > 0 && ![5, 10, 15].includes(b) && b <= 240 ? '<button data-m="' + b + '"' + (live ? "" : " disabled") + ">كله (" + b + ")</button>" : "") + '</div>' + (note ? "<div>" + note + "</div>" : "");
    if (html === lastHtml) return;
    lastHtml = html; panel.innerHTML = html;
    panel.querySelectorAll("button[data-m]").forEach((x) => x.addEventListener("click", (e) => { e.stopPropagation(); spend(Number(x.getAttribute("data-m"))); }));
  }
  async function tick() {
    if (!host) build();
    if (!st || Date.now() - lastFetch > 10000) await refresh();
    draw();
  }
  tick(); setInterval(tick, 1000);
})();
