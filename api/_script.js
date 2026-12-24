'use strict';

// Shared by the remarks API and the WhatsApp API: read a JSON body and call the Apps Script web app.

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 20000) reject(new Error('Request too large.')); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(new Error('Invalid JSON.')); } });
    req.on('error', reject);
  });
}

const MIN_VERSION = 2;
let checkedAt = 0;

/**
 * The old script saves remarks in the wrong tab and ignores new fields. So before a save the web app is asked for its version
 * (a GET). A good answer is remembered for 10 minutes.
 */
async function ensureScriptVersion() {
  if (Date.now() - checkedAt < 600000) return;

  const response = await fetch(process.env.REMARKS_WEBHOOK_URL, { redirect: 'follow' });
  let out = null;
  try { out = JSON.parse(await response.text()); } catch (e) { /* not JSON */ }

  if (!out || !(out.v >= MIN_VERSION)) {
    throw new Error('The Apps Script is an old version. Nothing was saved. Paste the new Remarks.gs and deploy a New version (see README).');
  }

  checkedAt = Date.now();
}

/** Sends one action to the Apps Script web app. Returns its JSON answer. */
async function callScript(payload) {
  await ensureScriptVersion();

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

module.exports = { readBody, callScript };
