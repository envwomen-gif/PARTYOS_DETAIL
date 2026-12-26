'use strict';

const { send } = require('./_lib');
const { statementFor } = require('./_statement');

// GET /api/statement?party=NAME   returns the outstanding statement of the party as a PDF.
module.exports = async function handler(req, res) {
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'Method not allowed.' });
    }

    const party = new URL(req.url, 'http://x').searchParams.get('party') || '';
    if (!party.trim()) return send(res, 400, { error: 'Party is required.' });

    const out = await statementFor(party);
    if (!out) return send(res, 404, { error: 'This party has no bills in the Data tab.' });

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/pdf');
    const download = new URL(req.url, 'http://x').searchParams.get('download') === '1';
    res.setHeader('Content-Disposition', (download ? 'attachment' : 'inline') + '; filename="' + out.filename + '"');
    res.setHeader('Cache-Control', 'no-store');
    res.end(out.buffer);
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
