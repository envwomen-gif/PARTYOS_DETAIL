'use strict';

const { fetchTab, send } = require('./_lib');
const { readBody, callScript } = require('./_script');

// Tab "Whatsapp": Party | Name 1 | Whatsapp 1 | Name 2 | Whatsapp 2 | ... (up to 10 pairs).
// An old tab with only "Whatsapp 1..n" columns also works (names stay empty).
const MAX_CONTACTS = 10;
const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

/** Reads the header row: which column holds which Name n / Whatsapp n. */
function layout(header) {
  const slots = {};
  header.forEach((h, i) => {
    const t = clean(h);
    let m = /^name\s*(\d+)$/i.exec(t);
    if (m) (slots[+m[1]] = slots[+m[1]] || {}).name = i;
    m = /^(?:whatsapp|whats\s*app|mobile|phone)\s*(\d+)$/i.exec(t);
    if (m) (slots[+m[1]] = slots[+m[1]] || {}).num = i;
  });
  return Object.keys(slots).map(Number).sort((a, b) => a - b)
    .filter((n) => slots[n].num != null).slice(0, MAX_CONTACTS).map((n) => slots[n]);
}

async function list(res) {
  const table = await fetchTab('Whatsapp');
  const slots = layout(table[0] || []);
  const byName = new Map();

  table.slice(1).forEach((r) => {
    const name = clean(r[0]);
    if (!name) return;

    const key = name.toUpperCase();
    const entry = byName.get(key) || { n: name, c: [] };

    slots.forEach((s) => {
      const num = clean(r[s.num]);
      if (!num) return;
      if (entry.c.some((c) => c.num === num)) return;
      entry.c.push({ name: s.name == null ? '' : clean(r[s.name]), num });
    });
    byName.set(key, entry);
  });

  const items = Array.from(byName.values()).filter((e) => e.c.length)
    .map((e) => ({ n: e.n, c: e.c, p: e.c.map((c) => c.num) }));

  send(res, 200, { items, configured: !!process.env.REMARKS_WEBHOOK_URL, fetchedAt: Date.now() },
    'public, s-maxage=15, stale-while-revalidate=60');
}

/** A number is valid when it has 10 digits (India) or 11 to 15 digits with the country code. */
function validNumber(text) {
  if (!/^[+\d\s\-()]+$/.test(text)) return false;
  const d = text.replace(/\D/g, '').replace(/^0+/, '');
  return d.length >= 10 && d.length <= 15;
}

/** Saves all contacts of one party in the "Whatsapp" tab (through the Apps Script web app). */
async function save(req, res) {
  if (!process.env.REMARKS_WEBHOOK_URL) {
    return send(res, 200, { ok: false, configured: false, error: 'Saving is not connected to the sheet yet. See README step 2.' });
  }

  const b = await readBody(req);
  const party = clean(b.party).slice(0, 200);
  if (!party) return send(res, 400, { error: 'Party is required.' });
  if (!Array.isArray(b.contacts)) return send(res, 400, { error: 'Contacts are required.' });

  const contacts = [];
  for (const row of b.contacts) {
    const name = clean(row && row.name).slice(0, 60);
    const num = clean(row && row.num).slice(0, 30);
    if (!name && !num) continue;                                     // empty row
    if (!num) return send(res, 400, { error: 'Add a number for "' + name + '".' });
    if (!validNumber(num)) return send(res, 400, { error: 'Check the number "' + num + '". Use 10 digits, or add the country code.' });
    if (/^[=+\-@]/.test(name)) return send(res, 400, { error: 'A name cannot start with = + - or @.' });
    if (contacts.some((c) => c.num.replace(/\D/g, '') === num.replace(/\D/g, ''))) continue;   // same number twice
    contacts.push({ name, num });
  }
  if (contacts.length > MAX_CONTACTS) return send(res, 400, { error: 'Maximum ' + MAX_CONTACTS + ' numbers per party.' });

  await callScript({ action: 'wa_save', party, contacts });
  send(res, 200, { ok: true, item: { n: party, c: contacts, p: contacts.map((c) => c.num) } });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') return await list(res);
    if (req.method === 'POST') return await save(req, res);
    res.setHeader('Allow', 'GET, POST');
    send(res, 405, { error: 'Method not allowed.' });
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
