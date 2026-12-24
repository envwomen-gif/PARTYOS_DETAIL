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

module.exports = { readBody, callScript };
