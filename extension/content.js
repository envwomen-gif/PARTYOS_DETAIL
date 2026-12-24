/**
 * content.js - runs inside WhatsApp Web.
 *
 * Batch mode: the dialog stores a queue. The user presses "Start sending"
 * in the panel. The script opens each chat (/send?phone=..&text=..), presses
 * Send, waits a random time, and goes to the next number.
 *
 * Single mode: a link with &autosend=1 sends one message at once.
 *
 * Safety:
 *  - A batch never starts without the user pressing Start in this tab.
 *  - A message is never sent twice (state "sending" is saved before the click).
 *  - The run stops after 2 failures in a row.
 *  - A run has at most MAX_PER_RUN messages.
 */
(function () {
  'use strict';

  var KEY = 'mis_wa';

  var CFG = {
    MIN_GAP: 10000,        // pause between two messages (ms)
    MAX_GAP: 25000,
    FIRST_WAIT: 2000,      // wait after the Send button appears
    OPEN_TIMEOUT: 45000,   // time to open a chat
    MAX_PER_RUN: 100,
    MAX_FAILS_IN_ROW: 2,
    SINGLE_GUARD: 20000    // ignore a reload of a single link for 20 s
  };

  // Do not let the page ask "Leave site?" when we go to the next chat.
  window.addEventListener('beforeunload', function (e) {
    e.stopImmediatePropagation();
  }, true);

  var busy = false;
  var extra = '';

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function load() {
    var r = await chrome.storage.local.get(KEY);
    return r[KEY] || null;
  }

  async function save(state) {
    var o = {};
    o[KEY] = state;
    await chrome.storage.local.set(o);
  }

  async function clearState() {
    await chrome.storage.local.remove(KEY);
  }

  async function isRunning() {
    var s = await load();
    return !!s && s.status === 'running';
  }

  function urlFor(item) {
    var base = 'https://web.whatsapp.com/send?phone=' + item.phone;
    // With a PDF the message is typed later as the caption of the file.
    return item.pdf ? base : base + '&text=' + encodeURIComponent(item.text);
  }

  /* ---------- page helpers ---------- */

  function findSendTarget() {
    var node = document.querySelector(
      'button[aria-label="Send" i], [role="button"][aria-label="Send" i], span[data-icon="send"]'
    );

    if (!node) {
      var titles = document.querySelectorAll('svg title');

      for (var i = 0; i < titles.length; i++) {
        if (/^ic-send/i.test(titles[i].textContent.trim())) {
          node = titles[i].closest('svg');
          break;
        }
      }
    }

    return node ? (node.closest('button, [role="button"]') || node.parentElement || node) : null;
  }

  function composeBox() {
    return document.querySelector('footer [contenteditable="true"], [contenteditable="true"][role="textbox"]');
  }

  function toFile(pdf) {
    var bin = atob(pdf.data), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], pdf.name || 'statement.pdf', { type: 'application/pdf' });
  }

  /** The caption field of the file preview: not the normal message box. */
  function captionBox() {
    var main = composeBox();
    var list = Array.prototype.slice.call(document.querySelectorAll('[contenteditable="true"]'))
      .filter(function (n) { return n !== main; });
    var labelled = list.filter(function (n) { return /caption/i.test(n.getAttribute('aria-label') || n.getAttribute('data-tab') || ''); });
    var inDialog = list.filter(function (n) { return n.closest('[role="dialog"]'); });
    return labelled[0] || inDialog[inDialog.length - 1] || list[list.length - 1] || null;
  }

  /**
   * Pastes the PDF into the chat, then types the message as the caption.
   * Returns null when the preview with the caption is ready, or a failure result.
   */
  async function attachPdf(item) {
    var t0 = Date.now(), box = null;

    while (Date.now() - t0 < CFG.OPEN_TIMEOUT) {
      if (!(await isRunning())) return { state: 'aborted' };
      if (invalidNumberShown()) return { state: 'invalid', note: 'Number is not on WhatsApp.' };

      box = composeBox();
      if (box) break;

      await sleep(500);
    }

    if (!box) return { state: 'failed', note: 'Message box not found. Is WhatsApp logged in?' };

    await sleep(CFG.FIRST_WAIT);
    box.focus();

    // 1st way: paste the file into the message box.
    var data = new DataTransfer();
    data.items.add(toFile(item.pdf));
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));

    // The preview shows a Send button when the file is accepted.
    var t1 = Date.now();
    while (Date.now() - t1 < 6000 && !findSendTarget()) await sleep(300);

    // 2nd way: the Attach menu and its hidden file field (like choosing a document by hand).
    if (!findSendTarget()) {
      var clip = document.querySelector('[aria-label="Attach" i], span[data-icon="plus"], span[data-icon="plus-rounded"], span[data-icon="attach-menu-plus"], span[data-icon="clip"]');
      if (clip) fullClick(clip.closest('button, [role="button"]') || clip);
      await sleep(900);

      var inputs = Array.prototype.slice.call(document.querySelectorAll('input[type="file"]'));
      var field = inputs.filter(function (i) { return !/^(image|video)/i.test(i.getAttribute('accept') || ''); })[0] || inputs[inputs.length - 1];

      if (field) {
        var data2 = new DataTransfer();
        data2.items.add(toFile(item.pdf));
        field.files = data2.files;
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }

      var t2 = Date.now();
      while (Date.now() - t2 < 15000 && !findSendTarget()) await sleep(300);
    }

    if (!findSendTarget()) return { state: 'failed', note: 'The PDF could not be attached. Nothing was sent.' };

    await sleep(800);
    var cap = captionBox();
    if (!cap) return { state: 'failed', note: 'Caption field not found. Nothing was sent.' };

    // Line breaks become separate blocks in the editor, so the check ignores all white space.
    var squash = function (t) { return String(t || '').replace(/\s+/g, ''); };
    var probe = squash(item.text).slice(0, 25);
    var typedOk = function () { return squash(cap.textContent).indexOf(probe) !== -1; };

    // 1st way: type the text like the user. 2nd way: paste the text.
    cap.focus();
    document.execCommand('selectAll', false, null);
    document.execCommand('insertText', false, item.text);
    await sleep(300);

    if (!typedOk()) {
      var plain = new DataTransfer();
      plain.setData('text/plain', item.text);
      cap.focus();
      cap.dispatchEvent(new ClipboardEvent('paste', { clipboardData: plain, bubbles: true, cancelable: true }));
      await sleep(300);
    }

    if (!typedOk()) return { state: 'failed', note: 'The message could not be typed. Nothing was sent.' };

    return null;
  }

  function invalidNumberShown() {
    var popup = document.querySelector('div[role="dialog"], [data-animate-modal-popup="true"]');
    return !!popup && /invalid|not on WhatsApp|not registered/i.test(popup.textContent);
  }

  function fullClick(el) {
    var rect = el.getBoundingClientRect();
    var opts = {
      bubbles: true, cancelable: true, view: window,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
    };

    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (type) {
      var Ctor = type.indexOf('pointer') === 0 && window.PointerEvent ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, opts));
    });
  }

  function pressEnter() {
    var box = document.querySelector(
      'footer [contenteditable="true"], [contenteditable="true"][role="textbox"]'
    );

    if (!box) return;
    box.focus();

    ['keydown', 'keypress', 'keyup'].forEach(function (type) {
      box.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
      }));
    });
  }

  async function waitGone(ms) {
    var t0 = Date.now();

    while (Date.now() - t0 < ms) {
      if (!findSendTarget()) return true;
      await sleep(300);
    }

    return false;
  }

  /* ---------- panel ---------- */

  var panel = null;
  var hideTimer = null;

  function el(tag, text, css) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    if (css) node.style.cssText = css;
    return node;
  }

  function button(label, onClick, primary) {
    var b = el('button', label,
      'padding:6px 12px;border-radius:8px;border:0;cursor:pointer;font:600 13px Arial,sans-serif;' +
      (primary ? 'background:#25d366;color:#0b1f14' : 'background:#3a3846;color:#fff'));
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function counts(s) {
    var c = { sent: 0, failed: 0, other: 0 };

    s.items.forEach(function (item) {
      if (item.state === 'sent') c.sent++;
      else if (item.state === 'failed' || item.state === 'invalid') c.failed++;
      else if (item.state === 'unknown') c.other++;
    });

    return c;
  }

  function showPanel(title, message, buttons, color) {
    clearTimeout(hideTimer);

    if (!panel) {
      panel = el('div', '',
        'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:310px;padding:12px 14px;' +
        'border-radius:12px;color:#fff;font:13px/1.45 Arial,sans-serif;' +
        'box-shadow:0 6px 24px rgba(0,0,0,.45)');
      document.documentElement.appendChild(panel);
    }

    panel.style.background = color || '#1f1d2b';
    panel.textContent = '';
    panel.appendChild(el('div', title, 'font-weight:700;margin-bottom:4px'));
    panel.appendChild(el('div', message, 'white-space:pre-line'));

    if (buttons && buttons.length) {
      var row = el('div', '', 'margin-top:10px;display:flex;gap:8px;justify-content:flex-end');
      buttons.forEach(function (b) { row.appendChild(b); });
      panel.appendChild(row);
    }
  }

  function hidePanel() {
    if (panel) { panel.remove(); panel = null; }
  }

  function render(s) {
    if (!s) return hidePanel();

    var c = counts(s);
    var total = s.items.length;

    if (s.single) {
      if (s.status === 'running') {
        showPanel('MIS auto-send', 'Sending...' + extra, [], '#5a4394');
      } else {
        var it = s.items[0];
        showPanel('MIS auto-send',
          it.state === 'sent' ? 'Sent.' : 'Not sent. ' + (it.note || 'Press Send yourself.'),
          [], it.state === 'sent' ? '#128c4a' : '#cf222e');
        clearState();
        hideTimer = setTimeout(hidePanel, 5000);
      }
      return;
    }

    if (s.status === 'pending') {
      var over = total > CFG.MAX_PER_RUN
        ? '\nOnly the first ' + CFG.MAX_PER_RUN + ' will be sent in one run.' : '';

      showPanel('MIS WhatsApp reminders',
        total + ' message(s) ready.\nOne message every ' + (CFG.MIN_GAP / 1000) + '-' +
        (CFG.MAX_GAP / 1000) + ' s. Keep this tab open.' + over,
        [button('Cancel', clearState), button('Start sending', startRun, true)]);
    } else if (s.status === 'running') {
      var current = s.items[s.index] || {};
      showPanel('Sending ' + (s.index + 1) + ' of ' + total,
        (current.name || current.phone || '') + '\nSent ' + c.sent + ' | Failed ' + c.failed + extra,
        [button('Stop', stopRun)], '#5a4394');
    } else {
      var failed = s.items.filter(function (i) { return i.state === 'failed' || i.state === 'invalid'; })
        .slice(0, 5).map(function (i) { return '- ' + (i.name || i.phone) + ': ' + (i.note || i.state); });

      showPanel(s.status === 'done' ? 'Finished' : 'Stopped',
        'Sent ' + c.sent + ' | Failed ' + c.failed + (c.other ? ' | Check ' + c.other : '') +
        (s.note ? '\n' + s.note : '') + (failed.length ? '\n' + failed.join('\n') : ''),
        [button('Close', clearState)],
        s.status === 'done' && !c.failed ? '#128c4a' : '#7a4b00');
    }
  }

  /* ---------- actions ---------- */

  async function startRun() {
    var s = await load();
    if (!s || s.status !== 'pending') return;

    s.items = s.items.slice(0, CFG.MAX_PER_RUN);
    s.status = 'running';
    s.index = 0;
    s.fails = 0;
    await save(s);
    resume();
  }

  async function stopRun() {
    var s = await load();

    if (s && s.status === 'running') {
      s.status = 'stopped';
      s.note = 'Stopped by the user.';
      await save(s);
    }
  }

  /* ---------- the run loop ---------- */

  async function openAndSend() {
    var target = null;
    var t0 = Date.now();

    // Item with a PDF: attach the file and set the caption first. Then the Send button of the preview is pressed below.
    var current = await load();
    var item = current && current.items[current.index];

    if (item && item.pdf) {
      var failure = await attachPdf(item);
      if (failure) return failure;
    }

    while (Date.now() - t0 < CFG.OPEN_TIMEOUT) {
      if (!(await isRunning())) return { state: 'aborted' };
      if (invalidNumberShown()) return { state: 'invalid', note: 'Number is not on WhatsApp.' };

      target = findSendTarget();
      if (target) break;

      await sleep(500);
    }

    if (!target) {
      return { state: 'failed', note: 'Send button not found. Is WhatsApp logged in?' };
    }

    await sleep(CFG.FIRST_WAIT);
    if (!(await isRunning())) return { state: 'aborted' };

    // Save "sending" BEFORE the click, so a reload can never cause a second send.
    var s = await load();
    s.items[s.index].state = 'sending';
    await save(s);

    target = findSendTarget() || target;
    target.click();
    await sleep(400);

    if (findSendTarget()) fullClick(findSendTarget());
    if (await waitGone(6000)) return { state: 'sent' };

    pressEnter();
    if (await waitGone(5000)) return { state: 'sent' };

    return { state: 'failed', note: 'WhatsApp ignored the click.' };
  }

  async function pause() {
    var s = await load();
    if (!s || s.status !== 'running') return false;

    var gap = CFG.MIN_GAP + Math.random() * (CFG.MAX_GAP - CFG.MIN_GAP);
    var until = Date.now() + gap;

    while (Date.now() < until) {
      s = await load();
      if (!s || s.status !== 'running') { extra = ''; return false; }

      extra = '\nNext message in ' + Math.ceil((until - Date.now()) / 1000) + ' s';
      render(s);
      await sleep(1000);
    }

    extra = '';
    return true;
  }

  async function resume() {
    if (busy) return;
    busy = true;

    try {
      for (;;) {
        var s = await load();
        if (!s || s.status !== 'running') break;

        var it = s.items[s.index];

        if (!it) { s.status = 'done'; await save(s); break; }

        if (it.state === 'queued') {
          it.state = 'opening';
          await save(s);
          location.href = urlFor(it);   // the page reloads here
          return;
        }

        if (it.state === 'opening') {
          var result = await openAndSend();
          if (result.state === 'aborted') break;

          s = await load();
          if (!s || s.status !== 'running') break;

          it = s.items[s.index];
          it.state = result.state;
          it.note = result.note || '';
          s.fails = result.state === 'failed' ? (s.fails || 0) + 1 : 0;

          if (s.fails >= CFG.MAX_FAILS_IN_ROW) {
            s.status = 'stopped';
            s.note = 'Stopped after ' + CFG.MAX_FAILS_IN_ROW + ' failures in a row.';
            await save(s);
            break;
          }

          if (s.index >= s.items.length - 1) { s.status = 'done'; await save(s); break; }

          await save(s);

          if (!(await pause())) break;

          s = await load();
          if (!s || s.status !== 'running') break;

          s.index++;
          await save(s);
          continue;
        }

        // The page reloaded while sending: never send again.
        if (it.state === 'sending') {
          it.state = 'unknown';
          it.note = 'Page reloaded while sending. Check the chat.';
        }

        if (s.index >= s.items.length - 1) { s.status = 'done'; await save(s); break; }

        s.index++;
        await save(s);
      }
    } finally {
      busy = false;
    }
  }

  /* ---------- single link (&autosend=1) ---------- */

  async function maybeSingle() {
    var p = new URLSearchParams(location.search);
    if (p.get('autosend') !== '1' || !p.get('phone') || !p.get('text')) return;

    var s = await load();
    if (s && (s.status === 'running' || s.status === 'pending')) return;

    try {
      var guard = JSON.parse(sessionStorage.getItem('mis_single') || 'null');
      if (guard && guard.href === location.href && Date.now() - guard.t < CFG.SINGLE_GUARD) return;
    } catch (ignore) {}

    sessionStorage.setItem('mis_single', JSON.stringify({ href: location.href, t: Date.now() }));

    await save({
      status: 'running', single: true, index: 0, fails: 0,
      items: [{ name: '', phone: p.get('phone').replace(/\D/g, ''), text: p.get('text'), state: 'opening', note: '' }]
    });
  }

  /* ---------- start ---------- */

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local' || !changes[KEY]) return;
    render(changes[KEY].newValue || null);
  });

  (async function init() {
    var s = await load();

    // Old single result: remove it without showing it again.
    if (s && s.single && s.status !== 'running') { await clearState(); s = null; }

    await maybeSingle();
    s = await load();

    render(s);
    if (s && s.status === 'running') resume();
  })();
})();
