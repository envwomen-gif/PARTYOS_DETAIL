'use strict';

const crypto = require('crypto');
const { fetchTab, send } = require('./_lib');

// Remarks tab columns: Time | ID | Key | Account | Doc No | Status | Remark | Follow-up | By
const STATUSES = ['Note', 'Called', 'Promise to pay', 'No response', 'Dispute', 'Escalated', 'Payment received'];

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 20000) reject(new Error('Request too large.')); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(new Error('Invalid JSON.')); } });
    req.on('error', reject);
  });
}

async function list(res) {
  const table = await fetchTab('Remarks');
  const items = table
    .filter((r) => clean(r[0]) && clean(r[0]).toLowerCase() !== 'time' && clean(r[2]))
    .map((r) => ({
      time: clean(r[0]), id: clean(r[1]), key: clean(r[2]), account: clean(r[3]),
      doc: clean(r[4]), status: clean(r[5]), remark: String(r[6] || '').trim(),
      followup: clean(r[7]), by: clean(r[8])
    }))
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));

  send(res, 200, { items, configured: !!process.env.REMARKS_WEBHOOK_URL });
}

async function add(req, res) {
  const url = process.env.REMARKS_WEBHOOK_URL;
  if (!url) {
    return send(res, 200, {
      ok: false, configured: false,
      error: 'Remark saving is not connected yet. See README step 2.'
    });
  }

  const b = await readBody(req);
  const account = clean(b.account).slice(0, 200);
  const doc = clean(b.doc).slice(0, 100);
  const remark = String(b.remark || '').trim().slice(0, 1000);
  const status = STATUSES.includes(b.status) ? b.status : 'Note';
  const followup = /^\d{4}-\d{2}-\d{2}$/.test(b.followup || '') ? b.followup : '';
  const by = clean(b.by).slice(0, 60);

  if (!account) return send(res, 400, { error: 'Account is required.' });
  if (!remark) return send(res, 400, { error: 'Write a remark first.' });

  const payload = {
    secret: process.env.REMARKS_SECRET || '',
    id: crypto.randomUUID(),
    key: account.toUpperCase() + '||' + doc.toUpperCase(),
    account, doc, status, remark, followup, by
  };

  const response = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });

  const text = await response.text();
  let out;
  try { out = JSON.parse(text); } catch (e) { out = null; }

  if (!response.ok || !out || !out.ok) {
    return send(res, 502, {
      error: (out && out.error) || 'The Apps Script web app did not accept the remark. Check the web app URL and access.'
    });
  }

  send(res, 200, { ok: true, item: Object.assign({ time: out.time, id: payload.id }, payload, { secret: undefined }) });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') return await list(res);
    if (req.method === 'POST') return await add(req, res);
    res.setHeader('Allow', 'GET, POST');
    send(res, 405, { error: 'Method not allowed.' });
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
