'use strict';

const crypto = require('crypto');
const { fetchTab, send } = require('./_lib');
const { readBody, callScript } = require('./_script');

// Remarks tab columns: Time | ID | Key | Account | Doc No | Status | Remark | Follow-up | By | Edited | Deleted
const STATUSES = ['Note', 'Called', 'Promise to pay', 'No response', 'Dispute', 'Escalated', 'Payment received'];

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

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
