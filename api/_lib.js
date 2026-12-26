'use strict';

const SHEET_ID =
  process.env.SHEET_ID || '1QTHhzktQStScpIAFVREGRqywSPsPhea8nKxcZQxodrM';

/** Parses CSV text into an array of rows. Handles quotes, commas and line breaks in cells. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; }
      } else {
        cell += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(cell); cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else {
      cell += c;
    }
  }

  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Reads one tab of the public sheet as rows of text. */
async function fetchTab(tab) {
  const url =
    'https://docs.google.com/spreadsheets/d/' + SHEET_ID +
    '/gviz/tq?tqx=out:csv&headers=1&sheet=' + encodeURIComponent(tab);

  const response = await fetch(url, { redirect: 'follow' });
  const text = await response.text();

  if (!response.ok || /^\s*<(!doctype|html)/i.test(text)) {
    throw new Error(
      'Cannot read tab "' + tab + '". Make sure the sheet is shared as ' +
      '"Anyone with the link can view".'
    );
  }

  return parseCsv(text);
}

/**
 * Reads a tab by its gid with the "export" address. The feed of fetchTab shows only the rows that a filter of the sheet
 * leaves visible. This address can give more rows, so it is the second try.
 */
async function fetchTabExport(gid) {
  const url = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/export?format=csv&gid=' + encodeURIComponent(gid);
  const response = await fetch(url, { redirect: 'follow' });
  const text = await response.text();
  if (!response.ok || /^\s*<(!doctype|html)/i.test(text)) throw new Error('The export address is not available.');
  return parseCsv(text);
}

/**
 * Reads the sales remarks. The tab is "Sales Remarks" (old name: "Remarks").
 * Google answers with the FIRST tab when a name does not exist, so the header row ("Time") is checked.
 */
async function fetchSalesRemarks() {
  let failure = null;

  for (const tab of ['Sales Remarks', 'Remarks']) {
    try {
      const table = await fetchTab(tab);
      if (!table.length || String((table[0] || [])[0]).trim().toLowerCase() === 'time') return table;
    } catch (error) {
      failure = error;
    }
  }

  if (failure) throw failure;
  return [];
}

/** The accounts remarks. Google answers with the FIRST tab when a tab does not exist, so the header row ("Time") is checked. */
async function fetchAccountsRemarks() {
  try {
    const table = await fetchTab('Accounts Remarks');
    return table.length && String((table[0] || [])[0]).trim().toLowerCase() === 'time' ? table : [];
  } catch (error) {
    return [];
  }
}

function send(res, status, body, cache) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache || 'no-store');
  res.end(JSON.stringify(body));
}

module.exports = { SHEET_ID, parseCsv, fetchTab, fetchTabExport, fetchSalesRemarks, fetchAccountsRemarks, send };
