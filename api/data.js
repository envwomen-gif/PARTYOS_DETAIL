'use strict';

const { fetchTab, fetchTabExport, send } = require('./_lib');

// Header names of the Data tab. The code finds columns by name,
// so a new column in the sheet does not break it.
const FIELDS = {
  account: 'account', type: 'type', doc: 'doc. no#', date: 'date',
  ref: 'ref. no.', due: 'due dt', days: 'days', total: 'total amt',
  adjusted: 'adjusted amt', balance: 'bal. amt', agent: 'agent',
  add1: 'add1', add2: 'add2', area: 'area', city: 'city', state: 'state',
  phone: 'phone', mobile: 'mobile', person: 'c.person', email: 'email', email2: 'msme no'
};

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

function amount(v) {
  let t = clean(v).replace(/[,\s₹]/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  const n = Number(t);
  if (!t || !isFinite(n)) return 0;
  return neg ? -Math.abs(n) : n;
}

/** dd-MM-yyyy, d-M-yy or yyyy-MM-dd to "yyyy-MM-dd". Other text gives "". */
function isoDate(v) {
  const t = clean(v);
  let y, m, d, x;
  if ((x = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) {
    d = +x[1]; m = +x[2]; y = x[3].length === 2 ? 2000 + +x[3] : +x[3];
  } else if ((x = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    y = +x[1]; m = +x[2]; d = +x[3];
  } else {
    return '';
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return dt.toISOString().slice(0, 10);
}

/** True when at least one row has an account and a document number that is not a "Total for ..." line. */
function hasBills(table) {
  if (!table || table.length < 2) return false;
  const header = table[0].map((h) => clean(h).toLowerCase());
  const a = header.indexOf('account'), d = header.indexOf('doc. no#');
  if (a < 0 || d < 0) return false;
  return table.slice(1).some((r) => clean(r[a]) && clean(r[d]) && !/^total\s+for\b/i.test(clean(r[a])));
}

/** A phone number that the sheet shows with thousand separators ("9,810,006,997") is the number "9810006997". */
function plainNumber(text) {
  return /^\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text;
}

/** Reads the Data tab and returns the bill rows. */
async function loadRows() {
    let table = await fetchTab('Data');

    // A filter in the Data tab hides rows from the feed. Without any bill row, the other address is tried.
    if (!hasBills(table)) {
      try {
        const alt = await fetchTabExport(0);                           // the Data tab has the gid 0
        if (hasBills(alt)) table = alt;
      } catch (error) { /* the second address is not available */ }
    }

    if (!hasBills(table)) {
      if (table.length > 1) {
        throw new Error('The Data tab shows no bills. A filter is probably active in the sheet and hides the parties. ' +
          'In Google Sheets open the Data tab and click Data > Remove filter. Then press Refresh here.');
      }
      return [];
    }

    const header = table[0].map((h) => clean(h).toLowerCase());
    const col = {};
    Object.keys(FIELDS).forEach((k) => { col[k] = header.indexOf(FIELDS[k]); });

    if (col.account < 0 || col.doc < 0 || col.balance < 0) {
      throw new Error('The Data tab must have the columns Account, Doc. No# and Bal. Amt.');
    }

    const get = (r, k) => (col[k] >= 0 ? clean(r[col[k]]) : '');
    const rows = [];

    table.slice(1).forEach((r) => {
      const account = get(r, 'account');
      const doc = get(r, 'doc');

      // Skip blank rows and the "Total for ..." rows of the report.
      if (!account || !doc || /^(total\s+(for|records)\b|grand\s+total\b|sub\s*total\b)/i.test(account)) return;

      rows.push({
        a: account,
        t: get(r, 'type'),
        d: doc,
        dt: isoDate(get(r, 'date')),
        r: get(r, 'ref'),
        du: isoDate(get(r, 'due')),
        n: Math.round(amount(get(r, 'days'))),
        tot: amount(get(r, 'total')),
        adj: amount(get(r, 'adjusted')),
        bal: amount(get(r, 'balance')),
        ag: get(r, 'agent'),
        ad: [get(r, 'add1'), get(r, 'add2')].filter(Boolean).join(', '),
        ar: get(r, 'area'),
        ci: get(r, 'city'),
        st: get(r, 'state'),
        ph: plainNumber(get(r, 'phone')),
        mo: plainNumber(get(r, 'mobile')),
        cp: get(r, 'person'),
        em: get(r, 'email'),
        // Column W is named "MSME No" but it can hold a second email. Only a value with "@" is used.
        em2: /@/.test(get(r, 'email2')) ? get(r, 'email2') : ''
      });
    });

    return rows;
}

async function handler(req, res) {
  try {
    const rows = await loadRows();
    send(res, 200, { rows, fetchedAt: Date.now() }, 'public, s-maxage=60, stale-while-revalidate=300');
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
}

module.exports = handler;
module.exports.loadRows = loadRows;
