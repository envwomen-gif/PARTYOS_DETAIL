'use strict';

const { send } = require('./_lib');
const { addSubscription, removeSubscription } = require('./_push');

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 10000) reject(new Error('Request too large.')); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(new Error('Invalid JSON.')); } });
    req.on('error', reject);
  });
}

/** GET: public key. POST: save a device. DELETE: remove a device. */
module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      return send(res, 200, { publicKey: process.env.VAPID_PUBLIC_KEY || '', enabled: !!process.env.VAPID_PRIVATE_KEY });
    }
    const body = await readBody(req);
    if (req.method === 'POST') {
      const count = await addSubscription(body.subscription);
      return send(res, 200, { ok: true, devices: count });
    }
    if (req.method === 'DELETE') {
      await removeSubscription(String(body.endpoint || ''));
      return send(res, 200, { ok: true });
    }
    send(res, 405, { ok: false, error: 'Method not allowed.' });
  } catch (error) {
    send(res, 400, { ok: false, error: error.message || String(error) });
  }
};
