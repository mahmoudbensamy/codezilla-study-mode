// Break pass: a carrot-and-stick deal system with one-time codes.
//
//   1. Deal code   (D...)  Registers a deal on this PC: finish a task by a deadline, earn N minutes of YouTube.
//                          The deadline and the minutes are inside the code, so they cannot be edited here.
//   2. Reward code (R...)  Handed out after the task is done. Adds the deal's minutes to your balance.
//   3. Spend: use balance minutes whenever you like (extension popup or the manager) to open YouTube for that long.
//   Stick: if a deal's deadline (plus a short grace) passes without its reward being redeemed, no code works
//   for the rest of that Cairo day, whatever else got done.
//
// Codes are HMACs under the secret in <root>/pass.secret and are valid only on the day they were minted. Each works once.
// Whoever hands out codes needs the same secret. This is a speed bump for your own impulses, like the rest of the
// toolkit: anyone who can read pass.secret or pass-state.json can cheat.
//
// Server use:  const pass = require("./pass.js").create(rootDir, () => graceMinutes)
// CLI (secret in PASS_SECRET):
//   node pass.js deal <n> <+90m | +2h | HH:MM> <minutes>    deal code for deal number n (Cairo time)
//   node pass.js reward <n>                                 reward code for deal number n
//   node pass.js new-secret
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 symbols: no I, O, 0 or 1
const TZ = "Africa/Cairo";
const MAX_FAILS = 5, LOCK_MS = 10 * 60 * 1000;
const MAX_OPEN_DEALS = 5; // deals that may wait on hold for their reward at the same time
const DEBT_LIMIT = 30; // minutes the balance may go below zero (borrowed now, repaid by the next rewards)

// ---------- Cairo time ------------------------------------------------------
const cairoParts = (ms) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
}).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
const today = (ms) => { const p = cairoParts(ms === undefined ? Date.now() : ms); return p.year + "-" + p.month + "-" + p.day; };
const hhmmOf = (ms) => { const p = cairoParts(ms); return p.hour + p.minute; };
const offsetMs = (ms) => { const p = cairoParts(ms); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000; };
// Cairo wall clock (day "YYYY-MM-DD", hhmm "HHMM") to epoch ms. Two passes so a daylight-saving change cannot throw it off.
function cairoToMs(day, hhmm) {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, +hhmm.slice(0, 2), +hhmm.slice(2));
  return guess - offsetMs(guess - offsetMs(guess));
}

// ---------- codes -----------------------------------------------------------
const pad = (n, w) => String(n).padStart(w, "0");
function mac(key, parts) {
  const m = crypto.createHmac("sha256", key).update(parts.join("|")).digest();
  let out = "";
  for (let i = 0; i < 8; i++) out += ALPHABET[m[i] & 31];
  return out;
}
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const dealParts = (day, n, hhmm, minutes) => [day, "D", n, hhmm, minutes];

function dealCode(key, day, n, hhmm, minutes) {
  const c = "D" + pad(n, 2) + hhmm + pad(minutes, 3) + mac(key, dealParts(day, n, hhmm, minutes));
  return [c.slice(0, 3), c.slice(3, 7), c.slice(7, 10), c.slice(10, 14), c.slice(14)].join("-");
}
function rewardCode(key, day, n) {
  const c = "R" + pad(n, 2) + mac(key, [day, "R", n]);
  return [c.slice(0, 3), c.slice(3, 7), c.slice(7)].join("-");
}
// Typed codes may use any case, dashes, spaces; O and I are read as 0 and 1 (the check part never contains them).
function parse(input) {
  const s = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0").replace(/I/g, "1");
  let m = /^D(\d{2})(\d{4})(\d{3})([A-Z2-9]{8})$/.exec(s);
  if (m) return { kind: "deal", n: +m[1], hhmm: m[2], minutes: +m[3], mac: m[4] };
  m = /^R(\d{2})([A-Z2-9]{8})$/.exec(s);
  return m ? { kind: "reward", n: +m[1], mac: m[2] } : null;
}
const kindOf = (input) => (parse(input) || {}).kind || null;
const dealFieldsOk = (c) => c.n >= 1 && +c.hhmm.slice(0, 2) < 24 && +c.hhmm.slice(2) < 60 && c.minutes >= 1 && c.minutes <= 240;

// ---------- state on this PC ------------------------------------------------
function create(root, getGraceMinutes) {
  const secretFile = path.join(root, "pass.secret");
  const stateFile = path.join(root, "pass-state.json");
  let fails = 0, lockedUntil = 0;

  const secret = () => { try { const s = fs.readFileSync(secretFile, "utf8").trim(); return s.length >= 32 ? s : null; } catch (e) { return null; } };
  const save = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
  const fail = (status, message) => Object.assign(new Error(message), { status });

  // Reads the state, drops anything from earlier days (codes only work on their own day) and applies the stick.
  function load() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch (e) {}
    const day = today();
    s = { used: (s.used || []).filter((u) => u.startsWith(day)), deals: (s.deals || []).filter((d) => d.day === day), lockedDay: s.lockedDay === day ? day : null,
      games: (s.games || []).filter((g) => g.startsWith(day)), gameRefunded: (s.gameRefunded || []).filter((g) => g.startsWith(day)),
      balance: Math.max(-DEBT_LIMIT, Math.floor(Number(s.balance)) || 0), seq: Math.max(0, Math.floor(Number(s.seq)) || 0) };
    const late = Date.now() - getGraceMinutes() * 60000;
    if (!s.lockedDay && s.deals.some((d) => !d.fulfilled && d.deadline < late)) { s.lockedDay = day; save(s); }
    return s;
  }

  // What the manager shows: whether the day is locked, and the open deal if there is one.
  function view() {
    const s = load();
    const deals = s.deals.filter((d) => !d.fulfilled).sort((a, b) => a.deadline - b.deadline).map((d) => ({ n: d.n, deadline: d.deadline, minutes: d.minutes }));
    return { locked: s.lockedDay !== null, gamesToday: s.games.length, balance: s.balance, debtLimit: DEBT_LIMIT, graceMinutes: getGraceMinutes(), deals, deal: deals[0] || null };
  }

  // Checks a code. A deal code is registered; a reward code is burned and returns { kind: "reward", id, minutes }.
  function submit(input) {
    const key = secret(), day = today();
    if (!key) throw fail(409, "Break pass is not set up: create pass.secret in the project folder.");
    if (Date.now() < lockedUntil) throw fail(429, "Too many wrong codes. Try again in " + Math.ceil((lockedUntil - Date.now()) / 60000) + " min.");
    const c = parse(input);
    const genuine = c && (c.kind === "deal"
      ? dealFieldsOk(c) && same(mac(key, dealParts(day, c.n, c.hhmm, c.minutes)), c.mac)
      : same(mac(key, [day, "R", c.n]), c.mac));
    if (!genuine) {
      if (++fails >= MAX_FAILS) { lockedUntil = Date.now() + LOCK_MS; fails = 0; }
      throw fail(400, "Wrong code (or it is from another day).");
    }
    fails = 0;

    const s = load(), id = day + "_" + c.kind[0].toUpperCase() + c.n;
    if (s.used.includes(id)) throw fail(409, "This code was already used.");
    if (s.lockedDay) throw fail(423, "YouTube is locked for the rest of today: a deal deadline was missed.");

    if (c.kind === "deal") {
      if (s.deals.filter((d) => !d.fulfilled).length >= MAX_OPEN_DEALS) throw fail(409, "You already have " + MAX_OPEN_DEALS + " deals on hold. Finish one first.");
      const deadline = cairoToMs(day, c.hhmm);
      if (deadline <= Date.now()) throw fail(400, "This deal's deadline has already passed.");
      s.deals.push({ day, n: c.n, deadline, minutes: c.minutes, fulfilled: false });
      s.used.push(id);
      save(s);
      return { kind: "deal", deal: { n: c.n, deadline, minutes: c.minutes } };
    }
    const deal = s.deals.find((d) => d.n === c.n);
    if (!deal) throw fail(409, "Deal " + c.n + " is not registered on this PC. Enter its deal code first.");
    deal.fulfilled = true;
    s.used.push(id);
    s.balance += deal.minutes;
    save(s);
    return { kind: "reward", minutes: deal.minutes, balance: s.balance };
  }

  // Takes minutes out of the balance to open YouTube. The stick still applies: no spending on a locked day.
  function spend(minutes) {
    const m = Math.floor(Number(minutes));
    if (!(m >= 1 && m <= 240)) throw fail(400, "Pick between 1 and 240 minutes.");
    const s = load();
    if (s.lockedDay) throw fail(423, "YouTube is locked for the rest of today: a deal deadline was missed.");
    if (m > s.balance + DEBT_LIMIT) throw fail(409, "Not enough balance: you have " + s.balance + " min and may borrow up to " + DEBT_LIMIT + ".");
    s.balance -= m;
    s.seq += 1;
    save(s);
    return { id: today() + "_" + (1000 + s.seq), minutes: m, balance: s.balance };
  }

  // Puts minutes back, for when Windows never started the pass (for example the admin prompt was declined).
  function unspend(minutes) {
    const s = load();
    s.balance += minutes;
    save(s);
  }

  // Gives a reward back, for when Windows never started the pass (for example the admin prompt was declined).
  function refund(id) {
    const s = load(), [day, n] = id.split("_");
    const deal = s.deals.find((d) => d.day === day && d.n === +n);
    if (deal) deal.fulfilled = false;
    s.used = s.used.filter((u) => u !== day + "_R" + n);
    save(s);
  }

  // League of Legends: one match costs balance (may borrow up to DEBT_LIMIT, like site passes), at most dailyCap matches per Cairo day.
  function gameSpend(price, cap) {
    const s = load();
    if (s.lockedDay) throw fail(423, "Locked for the rest of today: a deal deadline was missed.");
    if (s.games.length >= cap) throw fail(409, "Daily limit reached: " + cap + " matches today.");
    if (price > s.balance + DEBT_LIMIT) throw fail(409, "Not enough balance: you have " + s.balance + " min and may borrow up to " + DEBT_LIMIT + "; a match costs " + price + ".");
    s.balance -= price;
    s.seq += 1;
    const id = today() + "_G" + s.seq;
    s.games.push(id);
    save(s);
    return { id, balance: s.balance };
  }
  // Gives a match back (remake, ticket never used, or Windows never issued it). Works once per match.
  function gameRefund(id, price) {
    const s = load();
    if (!s.games.includes(id) || s.gameRefunded.includes(id)) return false;
    s.balance += price;
    s.games = s.games.filter((g) => g !== id);
    s.gameRefunded.push(id);
    save(s);
    return true;
  }

  return { submit, spend, unspend, refund, gameSpend, gameRefund, view, configured: () => !!secret() };
}

module.exports = { create, kindOf, dealCode, rewardCode, today, cairoToMs };

if (require.main === module) {
  const [cmd, n, when, minutes] = process.argv.slice(2);
  const key = process.env.PASS_SECRET, day = today();
  const die = (m) => { console.error(m); process.exit(1); };
  if (cmd === "new-secret") console.log(crypto.randomBytes(32).toString("hex"));
  else if ((cmd === "deal" || cmd === "reward") && (!key || key.length < 32)) die("Set PASS_SECRET to the hex secret first.");
  else if (cmd === "reward" && +n >= 1) console.log(rewardCode(key, day, +n));
  else if (cmd === "deal" && +n >= 1 && when && +minutes >= 1) {
    let hhmm = (when.match(/^(\d{2}):(\d{2})$/) || [])[1];
    const rel = when.match(/^\+(\d+)([hm])$/);
    if (rel) {
      const at = Date.now() + +rel[1] * (rel[2] === "h" ? 3600000 : 60000);
      if (today(at) !== day) die("The deadline falls after midnight (Cairo). Pick an earlier one.");
      hhmm = hhmmOf(at);
    } else if (hhmm) hhmm += when.slice(3);
    const c = { n: +n, hhmm: hhmm || "", minutes: +minutes };
    if (!/^\d{4}$/.test(c.hhmm) || !dealFieldsOk(c)) die("Bad deadline or minutes (1-240).");
    console.log(dealCode(key, day, c.n, c.hhmm, c.minutes) + "   deadline " + c.hhmm.slice(0, 2) + ":" + c.hhmm.slice(2) + " Cairo, " + c.minutes + " min");
  } else die("usage: node pass.js new-secret | deal <n> <+90m|+2h|HH:MM> <minutes> | reward <n>");
}
