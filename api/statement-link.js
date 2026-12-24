'use strict';

const { send } = require('./_lib');
const { statementFor } = require('./_statement');
const { readBody, callScript } = require('./_script');

// POST /api/statement-link  { party, by }
// Saves the statement PDF of the party in Google Drive (through the Apps Script) and returns a link that
// anyone with the link can open. It is used for WhatsApp messages when the extension is not installed.
const NAMES = ['Admin', 'Trisha', 'Namita', 'Sanika', 'Anisha'];
const LINK_VERSION = 5;

module.exports = async function handler(req, res) {
  try {
    if (!process.env.REMARKS_WEBHOOK_URL) {
      return send(res, 200, { ok: false, configured: false, error: 'Statement links are not connected. See README step 2.' });
    }

    // GET ?test=1 : makes a tiny dummy PDF in Drive, to check the permissions of the Apps Script.
    if (req.method === 'GET') {
      const dummy = Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF').toString('base64');
      try {
        const out = await callScript({ action: 'statement_link', party: 'TEST', by: 'Admin', attachment: { name: 'connection-test.pdf', data: dummy } }, LINK_VERSION);
        return send(res, 200, { ok: true, url: out.url, days: out.days });
      } catch (error) {
        console.error('statement-link test failed:', error.message);
        return send(res, 200, { ok: false, error: error.message || String(error) });
      }
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return send(res, 405, { error: 'Method not allowed.' });
    }

    const b = await readBody(req);
    const party = String(b.party || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!NAMES.includes(String(b.by || ''))) return send(res, 400, { error: 'Choose your role at the top of the page first.' });
    if (!party) return send(res, 400, { error: 'Party is required.' });

    const pdf = await statementFor(party);
    if (!pdf) return send(res, 404, { error: 'This party has no bills in the Data tab.' });

    const out = await callScript({
      action: 'statement_link', party, by: b.by,
      attachment: { name: pdf.filename, data: pdf.buffer.toString('base64') }
    }, LINK_VERSION);

    send(res, 200, { ok: true, url: out.url, days: out.days });
  } catch (error) {
    console.error('statement-link failed:', error.message);
    send(res, 502, { error: error.message || String(error) });
  }
};
