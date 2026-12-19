// Background half of the on-page timer. Loaded by background.js (importScripts), so it shares GROUPS.
// The page script cannot reach the manager (cross-origin), so it asks us.
const TIMER_API = "http://127.0.0.1:8765";
function timerGroupOf(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    for (const g of Object.keys(GROUPS)) if (GROUPS[g].domains.some((d) => h === d || h.endsWith("." + d))) return g;
  } catch (e) {}
  return null;
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m || (m.type !== "timer-state" && m.type !== "timer-spend")) return;
  (async () => {
    try {
      const group = timerGroupOf(sender && sender.tab && sender.tab.url);
      if (m.type === "timer-state") {
        const s = await (await fetch(TIMER_API + "/api/pass/state", { cache: "no-store", headers: { "X-Manager": "1" } })).json();
        reply({ ok: true, group, active: s.active === true, until: Number(s.until) || 0, groups: s.groups || [], balance: Number(s.balance) || 0, debtLimit: Number(s.debtLimit) || 0, locked: !!s.locked });
      } else {
        if (!group) return reply({ ok: false, error: "unknown site group" });
        const r = await fetch(TIMER_API + "/api/pass/spend", {
          method: "POST", headers: { "X-Manager": "1", "Content-Type": "application/json" },
          body: JSON.stringify({ minutes: Number(m.minutes), groups: [group] })
        });
        const j = await r.json().catch(() => ({}));
        reply(Object.assign({ ok: r.ok }, j));
      }
    } catch (e) { reply({ ok: false, error: String(e && e.message || e) }); }
  })();
  return true;
});
