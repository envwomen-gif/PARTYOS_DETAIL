'use strict';

const { get, put } = require('@vercel/blob');
const { fetchSalesRemarks, fetchAccountsRemarks } = require('./_lib');
const { loadRows } = require('./data');

const STORE_PATH = 'push/state.json';
const MAX_SUBSCRIPTIONS = 500;
const RED_TOKEN = /TD|DIS/i;
const RED_DAYS_TOKEN = 30;
const RED_DAYS_OTHER = 60;

// Roles of the dashboard. Admin and Sales get the sales list. An accounts person gets only the parties that sales sent to that person.
const ACCOUNTS = ['Namita', 'Sanika', 'Anisha'];
const ROLES = ['admin', 'sales'].concat(ACCOUNTS);
const cleanRole = (r) => (ROLES.includes(r) ? r : '');

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

/** Today in India time, as "yyyy-MM-dd". */
function todayIst(now) {
  return new Date((now || Date.now()) + 5.5 * 3600000).toISOString().slice(0, 10);
}

/** Hour of the day in India time (0 to 23). */
function hourIst(now) {
  return new Date((now || Date.now()) + 5.5 * 3600000).getUTCHours();
}

/* ---------- storage (private Blob) ---------- */

async function readState() {
  try {
    const hit = await get(STORE_PATH, { access: 'private', useCache: false });
    if (!hit || hit.statusCode !== 200) return { subs: [], last: {} };
    const text = await new Response(hit.stream).text();
    const data = JSON.parse(text);
    return { subs: Array.isArray(data.subs) ? data.subs : [], last: data.last || {} };
  } catch (error) {
    if (/not.?found/i.test(String(error && (error.name || error.message)))) return { subs: [], last: {} };
    throw error;
  }
}

async function writeState(state) {
  await put(STORE_PATH, JSON.stringify(state), {
    access: 'private', contentType: 'application/json', allowOverwrite: true, addRandomSuffix: false
  });
}

function validSubscription(sub) {
  return !!sub && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) &&
    sub.endpoint.length < 1000 && !!sub.keys &&
    typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string';
}

async function addSubscription(sub, role) {
  if (!validSubscription(sub)) throw new Error('Invalid subscription.');
  role = cleanRole(role);
  const state = await readState();
  const old = state.subs.find((s) => s.endpoint === sub.endpoint);
  const rest = state.subs.filter((s) => s.endpoint !== sub.endpoint);
  rest.push({
    endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
    added: old ? old.added : new Date().toISOString(), role
  });
  state.subs = rest.slice(-MAX_SUBSCRIPTIONS);
  await writeState(state);
  // "firstRole": this device had no role before and has one now.
  return { count: state.subs.length, isNew: !old, firstRole: !!role && (!old || !old.role), sub: rest[rest.length - 1] };
}

async function removeSubscription(endpoint) {
  const state = await readState();
  const next = state.subs.filter((s) => s.endpoint !== endpoint);
  if (next.length !== state.subs.length) { state.subs = next; await writeState(state); }
}

/* ---------- the red-days list ---------- */

function compact(n) {
  const v = Math.abs(n), sign = n < 0 ? '-' : '';
  if (v >= 1e7) return sign + '₹' + (v / 1e7).toFixed(2) + ' Cr';
  if (v >= 1e5) return sign + '₹' + (v / 1e5).toFixed(2) + ' L';
  return sign + '₹' + Math.round(v).toLocaleString('en-IN');
}

/** Reads the three tabs once. */
async function loadContext(now) {
  const [rows, salesTable, accountsTable] = await Promise.all([loadRows(), fetchSalesRemarks(), fetchAccountsRemarks()]);
  return { today: todayIst(now), rows, salesTable, accountsTable };
}

const isRemarkRow = (r) => clean(r[0]) && clean(r[0]).toLowerCase() !== 'time' && clean(r[2]) && !clean(r[10]);

/**
 * SALES list: parties with overdue bills that need a remark today.
 * A party is on the list when
 *   - it has a red bill (Doc No or Ref. No has TD or DIS and Days >= 30, or any other bill with Days >= 60), or
 *   - its latest remark has a follow-up date of today or earlier,
 * and no remark was added or edited today.
 */
async function findParties(now, ctx) {
  ctx = ctx || await loadContext(now);
  const today = ctx.today;

  // Sales remarks: Time | ID | Key | Account | Doc No | Status | Remark | Follow-up | By | Edited | Deleted | Assigned to
  const latest = {}, doneToday = {};
  ctx.salesTable.filter(isRemarkRow)
    .sort((a, b) => (clean(a[0]) < clean(b[0]) ? -1 : 1))
    .forEach((r) => {
      const k = clean(r[3]).toUpperCase();
      latest[k] = { status: clean(r[5]), text: clean(r[6]), followup: clean(r[7]) };
      if (clean(r[0]).slice(0, 10) === today || clean(r[9]).slice(0, 10) === today) doneToday[k] = true;
    });

  const parties = {};
  ctx.rows.forEach((r) => {
    if (!(r.bal > 0) || !r.du || r.du >= today) return;                 // not overdue
    const k = r.a.toUpperCase();
    const p = parties[k] || (parties[k] = { key: k, name: r.a, days: 0, amount: 0, bills: 0, red: false, tdRed: false });
    const hasToken = RED_TOKEN.test(r.r) || RED_TOKEN.test(r.d);
    p.days = Math.max(p.days, r.n);
    p.amount += r.bal;
    p.bills++;
    if (r.n >= (hasToken ? RED_DAYS_TOKEN : RED_DAYS_OTHER)) { p.red = true; if (hasToken) p.tdRed = true; }
  });

  const all = Object.keys(parties).map((k) => {
    const p = parties[k], remark = latest[k] || null;
    return Object.assign(p, { remark, followDue: !!(remark && remark.followup && remark.status !== 'Payment received' && remark.followup <= today) });
  }).filter((p) => p.red || p.followDue);

  const pending = all.filter((p) => !doneToday[p.key]).sort((a, b) => b.days - a.days);
  return { today, redTotal: all.length, doneToday: all.length - pending.length, pending };
}

/**
 * ACCOUNTS lists: sales remarks that name an accounts person. A request waits until that person adds an accounts remark
 * for the party at or after the time of the sales remark. Returns { Namita: [...], Sanika: [...], Anisha: [...] }.
 */
function findWaiting(ctx) {
  const answered = {};                                                   // "PARTY|person" -> latest accounts remark time
  ctx.accountsTable.filter(isRemarkRow).forEach((r) => {
    const key = clean(r[3]).toUpperCase() + '|' + clean(r[8]).toUpperCase();
    if (!answered[key] || clean(r[0]) > answered[key]) answered[key] = clean(r[0]);
  });

  const out = {};
  ACCOUNTS.forEach((n) => { out[n] = []; });
  const seen = {};
  ctx.salesTable.filter(isRemarkRow)
    .sort((a, b) => (clean(a[0]) > clean(b[0]) ? -1 : 1))                 // newest first
    .forEach((r) => {
      const who = clean(r[11]);
      if (!ACCOUNTS.includes(who)) return;
      const party = clean(r[3]), time = clean(r[12]) || clean(r[0]);                // the time the person was named
      const done = answered[party.toUpperCase() + '|' + who.toUpperCase()];
      if (done && done >= time) return;
      if (seen[party.toUpperCase() + '|' + who]) return;                   // one line for each party
      seen[party.toUpperCase() + '|' + who] = true;
      out[who].push({ key: party.toUpperCase(), name: party, by: clean(r[8]), time, text: clean(r[6]) });
    });
  return out;
}

function buildMessage(result) {
  const { pending } = result;
  const lines = pending.slice(0, 3).map((p) => {
    const tags = [p.tdRed ? 'TD/DIS' : p.red ? 'red days' : '', p.followDue ? 'follow-up due' : ''].filter(Boolean).join(', ');
    let t = p.name + ' · ' + p.days + ' d · ' + compact(p.amount) + (tags ? ' · ' + tags : '');
    if (p.remark) {
      const last = (p.remark.text || p.remark.status).slice(0, 50);
      t += '\nLast: ' + last + (p.remark.followup ? ' (follow-up ' + p.remark.followup + ')' : '');
    } else {
      t += '\nNo remark yet';
    }
    return t;
  });
  if (pending.length > 3) lines.push('and ' + (pending.length - 3) + ' more');

  return {
    title: pending.length + (pending.length === 1 ? ' party needs' : ' parties need') + ' a remark or follow-up',
    body: lines.join('\n'),
    key: pending[0].key,
    tag: 'sales-list'
  };
}

function buildAccountsMessage(person, list) {
  const lines = list.slice(0, 3).map((x) => x.name + ' · asked by ' + (x.by || 'sales') + '\n' + x.text.slice(0, 60));
  if (list.length > 3) lines.push('and ' + (list.length - 3) + ' more');
  return {
    title: person + ': ' + list.length + (list.length === 1 ? ' party waits' : ' parties wait') + ' for your check',
    body: lines.join('\n'),
    key: list[0].key,
    tag: 'accounts-list'
  };
}

/** The message for one role from the loaded data. Null when that role has nothing to do. */
function messageFor(role, ctx, sales, waiting) {
  if (role === 'admin' || role === 'sales') return sales.pending.length ? buildMessage(sales) : null;
  if (ACCOUNTS.includes(role)) return waiting[role].length ? buildAccountsMessage(role, waiting[role]) : null;
  return null;
}

/* ---------- sending ---------- */

/** web-push is an ES module, so it is loaded with import(). */
async function configure() {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) throw new Error('Push keys are not set.');
  const mod = await import('web-push');
  const webpush = mod.default || mod;
  webpush.setVapidDetails(VAPID_SUBJECT || 'https://partyos-detail.vercel.app', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  return webpush;
}

/** Sends one message to the given devices. Returns the counts and the endpoints that no longer exist. */
async function sendTo(subs, message) {
  const webpush = await configure();
  const payload = JSON.stringify(message);
  let sent = 0, failed = 0;
  const gone = [];

  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification(sub, payload, { TTL: 6 * 3600, urgency: 'high' });
      sent++;
    } catch (error) {
      if (error && (error.statusCode === 404 || error.statusCode === 410)) gone.push(sub.endpoint);
      else failed++;
    }
  }));

  return { sent, failed, gone };
}

/** Sends each role its own message. Returns what was sent, and removes dead devices from the state (the caller saves it). */
async function sendByRole(state, ctx) {
  const sales = await findParties(null, ctx);
  const waiting = findWaiting(ctx);
  const summary = {}, gone = [];

  for (const role of ROLES) {
    const subs = state.subs.filter((s) => s.role === role);
    const message = subs.length ? messageFor(role, ctx, sales, waiting) : null;
    if (!message) { summary[role] = { devices: subs.length, sent: 0, items: role === 'admin' || role === 'sales' ? sales.pending.length : (waiting[role] || []).length }; continue; }
    const out = await sendTo(subs, message);
    gone.push.apply(gone, out.gone);
    summary[role] = { devices: subs.length, sent: out.sent, failed: out.failed, items: role === 'admin' || role === 'sales' ? sales.pending.length : waiting[role].length };
  }

  if (gone.length) state.subs = state.subs.filter((s) => !gone.includes(s.endpoint));
  return { summary, sales, waiting };
}

/** Instant popup for one accounts person: sales named that person on a party. */
async function notifyAssigned(info) {
  const person = String(info.assign || '');
  if (!ACCOUNTS.includes(person)) return { sent: 0 };

  const state = await readState();
  const subs = state.subs.filter((s) => s.role === person);
  if (!subs.length) return { sent: 0 };

  const out = await sendTo(subs, {
    title: (info.by || 'Sales') + ' asks you to check: ' + String(info.party || '').slice(0, 60),
    body: String(info.text || '').slice(0, 140),
    key: String(info.party || '').toUpperCase(),
    tag: 'assigned-' + String(info.party || '').toUpperCase().slice(0, 40)
  });

  if (out.gone.length) { state.subs = state.subs.filter((s) => !out.gone.includes(s.endpoint)); await writeState(state); }
  return { sent: out.sent };
}

/**
 * One message for a device that was just turned on.
 * After 10:00 India time: the current list (the message of the slot that has passed).
 * Before 10:00: a short note that says when the first one comes.
 */
async function welcomeMessage(role) {
  role = cleanRole(role);
  if (!role) return null;                                                // no role: no popups

  const ctx = await loadContext();
  const next = hourIst() < 10 ? '10:00' : hourIst() < 16 ? '16:00' : 'tomorrow 10:00';

  if (ACCOUNTS.includes(role)) {
    const list = findWaiting(ctx)[role];
    if (list.length) return buildAccountsMessage(role, list);
    return { title: 'Notifications are on (' + role + ')', body: 'No party waits for your check now. You get a popup when sales asks you to check a party.', key: '', tag: 'welcome' };
  }

  const result = await findParties(null, ctx);
  if (result.pending.length) return buildMessage(result);
  return { title: 'Notifications are on', body: 'No party needs a remark or follow-up now. Next list: ' + next + '.', key: '', tag: 'welcome' };
}

async function status() {
  const state = await readState();
  return { devices: state.subs.length, last: state.last, serverTimeIst: new Date(Date.now() + 5.5 * 3600000).toISOString().replace('T', ' ').slice(0, 16) };
}

module.exports = {
  welcomeMessage, status, cleanRole, ROLES, ACCOUNTS,
  todayIst, hourIst, readState, writeState, addSubscription, removeSubscription,
  loadContext, findParties, findWaiting, buildMessage, buildAccountsMessage, messageFor,
  sendTo, sendByRole, notifyAssigned
};
