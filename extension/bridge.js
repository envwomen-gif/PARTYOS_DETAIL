/**
 * bridge.js - passes messages between the "Pick an Account" dialog and the
 * extension storage. It runs in two places, because Google nests the dialog
 * in frames in different ways:
 *   1. inside the dialog frame itself (googleusercontent.com)
 *   2. in the main Sheets page (docs.google.com), which receives messages
 *      that the dialog sends with window.top.postMessage
 * It answers only after the dialog sends the ping { app: 'mis-overdue-wa' }.
 */
(function () {
  'use strict';

  var KEY = 'mis_wa';
  var MAX_ITEMS = 300;
  var MAX_PDF_B64 = 700000;            // about 500 KB of PDF per message
  var peers = [];                      // dialog windows that sent a ping

  function send(target, message) {
    message.mis = 'wa-ext';

    try { target.postMessage(message, '*'); } catch (ignore) {}
  }

  function cleanItems(items) {
    var out = [];

    (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS).forEach(function (item) {
      var phone = String((item && item.phone) || '').replace(/\D/g, '');
      var text = String((item && item.text) || '');

      if (!/^\d{11,15}$/.test(phone) || !text || text.length > 4000) return;

      var entry = {
        name: String(item.name || '').slice(0, 200),
        phone: phone,
        text: text,
        state: 'queued',
        note: ''
      };

      // Optional statement PDF: { name, data } with the file as base64 text.
      var pdf = item && item.pdf;

      if (pdf && typeof pdf.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(pdf.data) && pdf.data.length <= MAX_PDF_B64) {
        entry.pdf = { name: String(pdf.name || 'statement.pdf').replace(/[^\w.\- ]+/g, '_').slice(0, 100), data: pdf.data };
      }

      out.push(entry);
    });

    return out;
  }

  window.addEventListener('message', async function (event) {
    var data = event.data;
    if (!data || data.mis !== 'wa-bridge' || data.app !== 'mis-overdue-wa') return;

    var from = event.source;
    if (!from) return;

    try {
      if (data.type === 'ping') {
        if (peers.indexOf(from) === -1) peers.push(from);
        send(from, { type: 'ready', version: chrome.runtime.getManifest().version });
      } else if (peers.indexOf(from) === -1) {
        return;
      } else if (data.type === 'queue') {
        var items = cleanItems(data.items);

        if (items.length === 0) {
          send(from, { type: 'error', message: 'No valid numbers in the selection.' });
          return;
        }

        var record = {};
        record[KEY] = { status: 'pending', createdAt: Date.now(), index: 0, fails: 0, items: items };

        await chrome.storage.local.set(record);
        send(from, { type: 'queued', count: items.length });
      } else if (data.type === 'stop') {
        var stored = (await chrome.storage.local.get(KEY))[KEY];

        if (stored && (stored.status === 'running' || stored.status === 'pending')) {
          stored.status = 'stopped';
          stored.note = 'Stopped by the user.';
          var update = {};
          update[KEY] = stored;
          await chrome.storage.local.set(update);
        }
      } else if (data.type === 'status') {
        send(from, { type: 'progress', state: (await chrome.storage.local.get(KEY))[KEY] || null });
      }
    } catch (error) {
      send(from, { type: 'error', message: String((error && error.message) || error) });
    }
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local' || !changes[KEY]) return;

    peers = peers.filter(function (peer) {
      try { return !peer.closed; } catch (ignore) { return false; }
    });

    peers.forEach(function (peer) {
      send(peer, { type: 'progress', state: changes[KEY].newValue || null });
    });
  });
})();
