'use strict';

const crypto = require('crypto');
const { send } = require('./_lib');
const push = require('./_push');

function authorized(req) {
  const secret = process.env.CRON_SECRET || '';
  const given = String(req.headers.authorization || '');
  const want = 'Bearer ' + secret;
  if (!secret || given.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want));
}

/**
 * Called by the Vercel timer at 10:00 and 16:00 India time.
 * Query: ?dry=1 shows the message and sends nothing. ?force=1 ignores the "already sent" check.
 */
module.exports = async function handler(req, res) {
  if (!authorized(req)) return send(res, 401, { ok: false, error: 'Not allowed.' });

  try {
    const url = new URL(req.url, 'http://x');
    const dry = url.searchParams.get('dry') === '1';
    const force = url.searchParams.get('force') === '1';

    console.log('notify start', new Date().toISOString());
    const ctx = await push.loadContext();
    const state = await push.readState();
    const slot = ctx.today + (push.hourIst() < 13 ? ' am' : ' pm');
    const sales = await push.findParties(null, ctx);
    const waiting = push.findWaiting(ctx);
    const info = {
      slot, devices: state.subs.length,
      withRole: state.subs.filter((s) => s.role).length,
      salesPending: sales.pending.length,
      accountsWaiting: Object.fromEntries(push.ACCOUNTS.map((n) => [n, waiting[n].length]))
    };

    console.log('notify info', JSON.stringify(info));
    if (dry) {
      const messages = {};
      push.ROLES.forEach((r) => { messages[r] = push.messageFor(r, ctx, sales, waiting); });
      return send(res, 200, Object.assign({ ok: true, sent: false, dry: true, messages }, info));
    }
    if (!state.subs.length) return send(res, 200, Object.assign({ ok: true, sent: false, reason: 'No device has turned on notifications.' }, info));
    if (!info.withRole) return send(res, 200, Object.assign({ ok: true, sent: false, reason: 'No device has chosen a role yet.' }, info));
    if (!force && state.last[slot]) return send(res, 200, Object.assign({ ok: true, sent: false, reason: 'Already sent in this time slot.' }, info));

    const out = await push.sendByRole(state, ctx);
    state.last = { [slot]: new Date().toISOString() };
    await push.writeState(state);
    console.log('notify sent', JSON.stringify(Object.assign({ summary: out.summary }, info)));
    send(res, 200, Object.assign({ ok: true, sent: true, summary: out.summary }, info));
  } catch (error) {
    send(res, 500, { ok: false, error: error.message || String(error) });
  }
};
