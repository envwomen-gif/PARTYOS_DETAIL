'use strict';

const { send } = require('./_lib');
const { statementFor, cachedRows } = require('./_statement');
const { readBody, callScript } = require('./_script');

// Sends one email through the Apps Script web app (it sends from the Google account of the script owner).
// Safety rules:
//  - a recipient must be an email address of that party in the Data tab (columns Email and MSME No),
//  - only the known user names can send,
//  - the web app must be version 4 or newer (it adds the PDF attachment).
const NAMES = ['Admin', 'Trisha', 'Namita', 'Sanika', 'Anisha'];
const MAIL_VERSION = 4;
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

let cache = { at: 0, map: null };

/** Party name (upper case) to the list of its email addresses. Kept for 60 seconds. */
async function partyEmails() {
  if (cache.map && Date.now() - cache.at < 60000) return cache.map;

  const map = new Map();
  (await cachedRows()).forEach((r) => {
    const key = clean(r.a).toUpperCase();
    const list = map.get(key) || new Set();
    [r.em, r.em2].forEach((text) => String(text || '').split(/[,;\s]+/).forEach((e) => {
      if (EMAIL.test(e)) list.add(e.toLowerCase());
    }));
    map.set(key, list);
  });

  cache = { at: Date.now(), map };
  return map;
}

async function quota(res) {
  const out = await callScript({ action: 'mail_quota' }, MAIL_VERSION);
  send(res, 200, { ok: true, remaining: out.remaining });
}

async function sendMail(req, res) {
  const b = await readBody(req);
  const party = clean(b.party).slice(0, 200);
  const by = clean(b.by);
  const subject = String(b.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const body = String(b.body || '').trim().slice(0, 8000);
  const to = (Array.isArray(b.to) ? b.to : []).map((e) => clean(e).toLowerCase()).filter(Boolean);

  if (!NAMES.includes(by)) return send(res, 400, { error: 'Choose your role at the top of the page first.' });
  if (!party || !subject || !body) return send(res, 400, { error: 'Party, subject and message are required.' });
  if (!to.length || to.length > 6) return send(res, 400, { error: 'Add 1 to 6 email addresses.' });

  const allowed = (await partyEmails()).get(party.toUpperCase());
  if (!allowed || !allowed.size) return send(res, 400, { error: 'This party has no email address in the Data tab.' });

  const bad = to.find((e) => !EMAIL.test(e) || !allowed.has(e));
  if (bad) return send(res, 400, { error: 'The address "' + bad + '" is not an email address of this party in the Data tab.' });

  // The statement PDF of the party is made here, from the same Data tab, and sent as an attachment.
  let attachment = null;
  if (b.attach !== false) {
    const pdf = await statementFor(party);
    if (!pdf) return send(res, 400, { error: 'This party has no bills in the Data tab.' });
    attachment = { name: pdf.filename, data: pdf.buffer.toString('base64') };
  }

  const out = await callScript({ action: 'send_mail', party, to: Array.from(new Set(to)), subject, body, by, attachment }, MAIL_VERSION);
  send(res, 200, { ok: true, remaining: out.remaining });
}

module.exports = async function handler(req, res) {
  try {
    if (!process.env.REMARKS_WEBHOOK_URL) {
      return send(res, 200, { ok: false, configured: false, error: 'Email sending is not connected. See README step 2.' });
    }
    if (req.method === 'GET') return await quota(res);
    if (req.method === 'POST') return await sendMail(req, res);
    res.setHeader('Allow', 'GET, POST');
    send(res, 405, { error: 'Method not allowed.' });
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
