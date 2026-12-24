'use strict';

const { get, put } = require('@vercel/blob');
const { fetchSalesRemarks } = require('./_lib');
const { loadRows } = require('./data');

const STORE_PATH = 'push/state.json';
const MAX_SUBSCRIPTIONS = 500;
const RED_TOKEN = /TD|DIS/i;
const RED_DAYS_TOKEN = 30;
const RED_DAYS_OTHER = 60;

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

async function addSubscription(sub) {
  if (!validSubscription(sub)) throw new Error('Invalid subscription.');
  const state = await readState();
  const isNew = !state.subs.some((s) => s.endpoint === sub.endpoint);
  const rest = state.subs.filter((s) => s.endpoint !== sub.endpoint);
  rest.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, added: new Date().toISOString() });
  state.subs = rest.slice(-MAX_SUBSCRIPTIONS);
  await writeState(state);
  return { count: state.subs.length, isNew, sub: rest[rest.length - 1] };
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

/**
 * Red parties that have no remark today.
 * Red rule (same as the Overdue Report): the bill is overdue, and
 *   Doc No or Ref. No has TD or DIS and Days >= 30, or any other bill with Days >= 60.
 */
async function findParties(now) {
  const today = todayIst(now);
  const [rows, remarkTable] = await Promise.all([loadRows(), fetchSalesRemarks()]);

  // Remarks tab: Time | ID | Key | Account | Doc No | Status | Remark | Follow-up | By | Edited | Deleted
  const latest = {}, doneToday = {};
  remarkTable
    .filter((r) => clean(r[0]) && clean(r[0]).toLowerCase() !== 'time' && clean(r[2]) && !clean(r[10]))
    .sort((a, b) => (clean(a[0]) < clean(b[0]) ? -1 : 1))
    .forEach((r) => {
      const k = clean(r[3]).toUpperCase();
      latest[k] = { status: clean(r[5]), text: clean(r[6]), followup: clean(r[7]) };
      if (clean(r[0]).slice(0, 10) === today || clean(r[9]).slice(0, 10) === today) doneToday[k] = true;
    });

  const parties = {};
  rows.forEach((r) => {
    if (!(r.bal > 0) || !r.du || r.du >= today) return;                 // not overdue
    const hasToken = RED_TOKEN.test(r.r) || RED_TOKEN.test(r.d);
    if (r.n < (hasToken ? RED_DAYS_TOKEN : RED_DAYS_OTHER)) return;     // not red
    const k = r.a.toUpperCase();
    const p = parties[k] || (parties[k] = { key: k, name: r.a, days: 0, amount: 0, bills: 0 });
    p.days = Math.max(p.days, r.n);
    p.amount += r.bal;
    p.bills++;
  });

  const all = Object.keys(parties).map((k) => Object.assign(parties[k], { remark: latest[k] || null }));
  const pending = all.filter((p) => !doneToday[p.key]).sort((a, b) => b.days - a.days);
  return { today, redTotal: all.length, doneToday: all.length - pending.length, pending };
}

function buildMessage(result) {
  const { pending } = result;
  const lines = pending.slice(0, 3).map((p) => {
    let t = p.name + ' · ' + p.days + ' d · ' + compact(p.amount);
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
    title: 'Red days: ' + pending.length + (pending.length === 1 ? ' party needs' : ' parties need') + ' a remark',
    body: lines.join('\n'),
    key: pending[0].key,
    tag: 'red-days'
  };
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

/** Sends one message to every saved device. Removes devices that no longer exist. */
async function sendAll(state, message) {
  const webpush = await configure();
  const payload = JSON.stringify(message);
  let sent = 0, removed = 0, failed = 0;

  const survivors = [];
  await Promise.all(state.subs.map(async (sub) => {
    try {
      await webpush.sendNotification(sub, payload, { TTL: 6 * 3600, urgency: 'normal' });
      sent++; survivors.push(sub);
    } catch (error) {
      if (error && (error.statusCode === 404 || error.statusCode === 410)) removed++;
      else { failed++; survivors.push(sub); }
    }
  }));

  if (removed) { state.subs = survivors; }
  return { sent, removed, failed };
}

/**
 * One message for a device that was just turned on.
 * After 10:00 India time: the current list (the message of the slot that has passed).
 * Before 10:00: a short note that says when the first one comes.
 */
async function welcomeMessage() {
  if (hourIst() < 10) {
    return { title: 'Notifications are on', body: 'You get the red-days list at 10:00 and at 16:00.', key: '', tag: 'red-welcome' };
  }
  const result = await findParties();
  if (!result.pending.length) {
    return { title: 'Notifications are on', body: 'No red party is waiting for a remark now. Next list: ' + (hourIst() < 16 ? '16:00' : 'tomorrow 10:00') + '.', key: '', tag: 'red-welcome' };
  }
  return buildMessage(result);
}

async function status() {
  const state = await readState();
  return { devices: state.subs.length, last: state.last, serverTimeIst: new Date(Date.now() + 5.5 * 3600000).toISOString().replace('T', ' ').slice(0, 16) };
}

module.exports = {
  welcomeMessage, status,
  todayIst, hourIst, readState, writeState, addSubscription, removeSubscription,
  findParties, buildMessage, sendAll
};
