'use strict';

const crypto = require('crypto');
const { fetchTab, send } = require('./_lib');

// Remarks tab columns: Time | ID | Key | Account | Doc No | Status | Remark | Follow-up | By | Edited | Deleted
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
    .filter((r) => clean(r[0]) && clean(r[0]).toLowerCase() !== 'time' && clean(r[2]) && !clean(r[10]))
    .map((r) => ({
      time: clean(r[0]), id: clean(r[1]), key: clean(r[2]), account: clean(r[3]),
      doc: clean(r[4]), status: clean(r[5]), remark: String(r[6] || '').trim(),
      followup: clean(r[7]), by: clean(r[8]), edited: clean(r[9])
    }))
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));

  send(res, 200, { items, configured: !!process.env.REMARKS_WEBHOOK_URL });
}

const NOT_CONNECTED = {
  ok: false, configured: false,
  error: 'Remark saving is not connected yet. See README step 2.'
};

/** Sends one action to the Apps Script web app. Returns its JSON answer. */
async function callScript(payload) {
  const response = await fetch(process.env.REMARKS_WEBHOOK_URL, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ secret: process.env.REMARKS_SECRET || '' }, payload))
  });

  const text = await response.text();
  let out = null;
  try { out = JSON.parse(text); } catch (e) { /* not JSON */ }

  if (!response.ok || !out || !out.ok) {
    throw new Error(
      (out && out.error) ||
      'The Apps Script web app did not accept the request. Check the web app URL and access.'
    );
  }

  return out;
}

function fields(b) {
  return {
    remark: String(b.remark || '').trim().slice(0, 1000),
    status: STATUSES.includes(b.status) ? b.status : 'Note',
    followup: /^\d{4}-\d{2}-\d{2}$/.test(b.followup || '') ? b.followup : '',
    by: clean(b.by).slice(0, 60)
  };
}

async function add(req, res) {
  if (!process.env.REMARKS_WEBHOOK_URL) return send(res, 200, NOT_CONNECTED);

  const b = await readBody(req);
  const account = clean(b.account).slice(0, 200);
  const doc = clean(b.doc).slice(0, 100);
  const f = fields(b);

  if (!account) return send(res, 400, { error: 'Account is required.' });
  if (!f.remark) return send(res, 400, { error: 'Write a remark first.' });

  const payload = Object.assign({
    action: 'add',
    id: crypto.randomUUID(),
    key: account.toUpperCase() + '||' + doc.toUpperCase(),
    account, doc
  }, f);

  const out = await callScript(payload);
  send(res, 200, { ok: true, item: Object.assign({ time: out.time }, payload) });
}

async function edit(req, res) {
  if (!process.env.REMARKS_WEBHOOK_URL) return send(res, 200, NOT_CONNECTED);

  const b = await readBody(req);
  const id = clean(b.id).slice(0, 80);
  const f = fields(b);

  if (!id) return send(res, 400, { error: 'Remark ID is required.' });
  if (!f.remark) return send(res, 400, { error: 'Write a remark first.' });

  const out = await callScript(Object.assign({ action: 'edit', id }, f));
  send(res, 200, { ok: true, item: Object.assign({ id, edited: out.edited }, f) });
}

async function remove(req, res) {
  if (!process.env.REMARKS_WEBHOOK_URL) return send(res, 200, NOT_CONNECTED);

  const b = await readBody(req);
  const id = clean(b.id).slice(0, 80);

  if (!id) return send(res, 400, { error: 'Remark ID is required.' });

  await callScript({ action: 'delete', id, by: clean(b.by).slice(0, 60) });
  send(res, 200, { ok: true, id });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') return await list(res);
    if (req.method === 'POST') return await add(req, res);
    if (req.method === 'PUT') return await edit(req, res);
    if (req.method === 'DELETE') return await remove(req, res);
    res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    send(res, 405, { error: 'Method not allowed.' });
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
