'use strict';

const crypto = require('crypto');
const { fetchTab, fetchSalesRemarks, send } = require('./_lib');
const { readBody, callScript, scriptStatus } = require('./_script');

// Remarks tab columns: Time | ID | Key | Account | Doc No | Status | Remark | Follow-up | By | Edited | Deleted
// Sales remarks: tab "Sales Remarks" (old name "Remarks"; column L = Assigned to). Accounts remarks: tab "Accounts Remarks" (same columns A-K).
const STATUSES = ['Note', 'Called', 'Promise to pay', 'No response', 'Dispute', 'Escalated', 'Payment received'];
const ACCOUNTS = ['Namita', 'Sanika', 'Anisha'];                       // accounts team
const SALES_BY = ['Trisha', 'Admin'];                                   // who may add a sales remark
const ACCOUNTS_BY = ACCOUNTS.concat(['Admin']);                         // who may add an accounts remark

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

function rows(table) {
  return table
    .filter((r) => clean(r[0]) && clean(r[0]).toLowerCase() !== 'time' && clean(r[2]) && !clean(r[10]))
    .map((r) => ({
      time: clean(r[0]), id: clean(r[1]), key: clean(r[2]), account: clean(r[3]),
      doc: clean(r[4]), status: clean(r[5]), remark: String(r[6] || '').trim(),
      followup: clean(r[7]), by: clean(r[8]), edited: clean(r[9]),
      assign: ACCOUNTS.includes(clean(r[11])) ? clean(r[11]) : '',
      assignedAt: clean(r[12])
    }))
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

async function list(res) {
  const items = rows(await fetchSalesRemarks());
  // The accounts tab can be empty or missing. That is not an error.
  let accounts = [];
  try {
    const table = await fetchTab('Accounts Remarks');
    // A missing tab returns the first tab of the sheet, so the header row is checked.
    if (table.length && clean(table[0][0]).toLowerCase() === 'time') accounts = rows(table).map((r) => Object.assign(r, { assign: '' }));
  } catch (e) { /* no accounts remarks yet */ }

  send(res, 200, { items, accounts, configured: !!process.env.REMARKS_WEBHOOK_URL });
}

const kindOf = (b) => (b && b.kind === 'accounts' ? 'accounts' : 'sales');

const NOT_CONNECTED = {
  ok: false, configured: false,
  error: 'Remark saving is not connected yet. See README step 2.'
};

function fields(b) {
  return {
    remark: String(b.remark || '').trim().slice(0, 1000),
    status: STATUSES.includes(b.status) ? b.status : 'Note',
    followup: /^\d{4}-\d{2}-\d{2}$/.test(b.followup || '') ? b.followup : '',
    by: clean(b.by).slice(0, 60),
    assign: ACCOUNTS.includes(b.assign) ? b.assign : ''
  };
}

async function add(req, res) {
  if (!process.env.REMARKS_WEBHOOK_URL) return send(res, 200, NOT_CONNECTED);

  const b = await readBody(req);
  const account = clean(b.account).slice(0, 200);
  const doc = clean(b.doc).slice(0, 100);
  const f = fields(b);
  const kind = kindOf(b);

  if (!account) return send(res, 400, { error: 'Account is required.' });
  if (!f.remark) return send(res, 400, { error: 'Write a remark first.' });
  if (!(kind === 'accounts' ? ACCOUNTS_BY : SALES_BY).includes(f.by)) {
    return send(res, 400, { error: 'Choose your role at the top of the page first.' });
  }
  if (kind === 'accounts') f.assign = '';

  const payload = Object.assign({
    action: 'add', kind,
    id: crypto.randomUUID(),
    key: account.toUpperCase() + '||' + doc.toUpperCase(),
    account, doc
  }, f);

  const out = await callScript(payload);

  // Sales named an accounts person: that person gets a popup at once. A failed popup never fails the save.
  if (kind === 'sales' && payload.assign) {
    try {
      await require('./_push').notifyAssigned({ assign: payload.assign, party: account, by: f.by, text: f.remark });
    } catch (error) {
      console.error('assign popup failed:', error.message);
    }
  }

  send(res, 200, { ok: true, item: Object.assign({ time: out.time }, payload) });
}

async function edit(req, res) {
  if (!process.env.REMARKS_WEBHOOK_URL) return send(res, 200, NOT_CONNECTED);

  const b = await readBody(req);
  const id = clean(b.id).slice(0, 80);
  const f = fields(b);

  if (!id) return send(res, 400, { error: 'Remark ID is required.' });
  if (!f.remark) return send(res, 400, { error: 'Write a remark first.' });

  // "Send to accounts" can be changed in an edit (sales remarks only). That needs the web app version 6.
  const kind = kindOf(b);
  const hasAssign = kind === 'sales' && Object.prototype.hasOwnProperty.call(b, 'assign');
  const payload = Object.assign({ action: 'edit', id, kind }, f);
  if (!hasAssign) delete payload.assign;

  const out = await callScript(payload, hasAssign ? 6 : undefined);

  if (hasAssign && f.assign) {
    try {
      await require('./_push').notifyAssigned({ assign: f.assign, party: clean(b.account) || 'a party', by: f.by, text: f.remark });
    } catch (error) {
      console.error('assign popup failed:', error.message);
    }
  }

  send(res, 200, { ok: true, item: Object.assign({ id, edited: out.edited }, f) });
}

async function remove(req, res) {
  if (!process.env.REMARKS_WEBHOOK_URL) return send(res, 200, NOT_CONNECTED);

  const b = await readBody(req);
  const id = clean(b.id).slice(0, 80);

  if (!id) return send(res, 400, { error: 'Remark ID is required.' });

  await callScript({ action: 'delete', id, kind: kindOf(b), by: clean(b.by).slice(0, 60) });
  send(res, 200, { ok: true, id });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      if (/[?&]check=1/.test(req.url || '')) return send(res, 200, await scriptStatus());
      return await list(res);
    }
    if (req.method === 'POST') return await add(req, res);
    if (req.method === 'PUT') return await edit(req, res);
    if (req.method === 'DELETE') return await remove(req, res);
    res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    send(res, 405, { error: 'Method not allowed.' });
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
