'use strict';

const { send } = require('./_lib');
const { agentReportFor } = require('./_statement');

// GET /api/agent-statement?agent=NAME   all parties of one agent in one PDF (agent report). agent=__all: all agents in one PDF.
module.exports = async function handler(req, res) {
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'Method not allowed.' });
    }

    const agent = new URL(req.url, 'http://x').searchParams.get('agent') || '';
    if (!agent.trim()) return send(res, 400, { error: 'Agent is required.' });

    const out = await agentReportFor(agent);
    if (!out) return send(res, 404, { error: 'This agent has no party in the Data tab.' });

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="' + out.filename + '"');
    res.setHeader('Cache-Control', 'no-store');
    res.end(out.buffer);
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
