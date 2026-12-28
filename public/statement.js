/* Statement viewer: shows the statement PDF of one party and lets the user share it. */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var party = (params.get('party') || '').trim();
  var $ = function (id) { return document.getElementById(id); };
  var state = { file: null, objectUrl: '', link: '', reader: false, blob: null };

  // Same theme as the dashboard.
  try {
    var theme = localStorage.getItem('partyos.theme');
    if (theme) document.documentElement.dataset.theme = theme;
    else if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark';
  } catch (e) { /* storage blocked */ }

  function say(text, kind) { var s = $('status'); s.textContent = text || ''; s.className = kind || ''; }

  /** Name saved on the log of the link: the role chosen on the dashboard. */
  function by() {
    var role = '';
    try { role = localStorage.getItem('partyos.role') || ''; } catch (e) { /* storage blocked */ }
    return role === 'admin' ? 'Admin' : role === 'sales' ? 'Trisha' : ['Namita', 'Sanika', 'Anisha'].indexOf(role) !== -1 ? role : '';
  }

  function intro() { return 'Outstanding statement of ' + party; }

  /** A link that anyone can open for 7 days (the PDF is saved in Google Drive by the Apps Script). */
  function ensureLink() {
    if (state.link) return Promise.resolve(state.link);
    if (!by()) return Promise.reject(new Error('Choose your role on the dashboard first (the box at the top of the main page).'));
    say('Making a link…');
    return fetch('/api/statement-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ party: party, by: by() }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.j || !res.j.ok) throw new Error((res.j && res.j.error) || 'The link could not be made.');
        state.link = res.j.url; say('');
        return state.link;
      });
  }

  function fail(err) { say(err && err.message ? err.message : String(err), 'bad'); }

  function load() {
    if (!party) { say('No party was given.', 'bad'); return; }
    document.title = 'Statement · ' + party;
    $('title').firstChild.textContent = party;
    $('sub').textContent = 'Outstanding statement';
    say('Loading the statement…');

    fetch('/api/statement?party=' + encodeURIComponent(party)).then(function (r) {
      if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || 'The statement could not be made.'); });
      var name = (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || 'statement.pdf';
      return r.blob().then(function (blob) { return { blob: blob, name: name }; });
    }).then(function (res) {
      state.file = new File([res.blob], res.name, { type: 'application/pdf' });
      state.blob = res.blob;
      state.objectUrl = URL.createObjectURL(res.blob);
      if (needReader()) showWithReader(); else $('frame').src = state.objectUrl;
      var d = $('download'); d.href = state.objectUrl; d.setAttribute('download', res.name);
      say('');
      // Native sharing of the file: phones, and Windows with the share window. Not every computer browser has it.
      if (navigator.canShare && navigator.canShare({ files: [state.file] })) $('share').hidden = false;
    }).catch(fail);
  }

  $('share').addEventListener('click', function () {
    if (!state.file) return;
    navigator.share({ files: [state.file], title: intro(), text: intro() }).catch(function (e) {
      if (e && e.name !== 'AbortError') fail(e);                       // closing the share window is not an error
    });
  });

  $('wa').addEventListener('click', function () {
    var win = window.open('about:blank', '_blank');                    // opened inside the click, so the browser allows it
    ensureLink().then(function (link) {
      var url = 'https://wa.me/?text=' + encodeURIComponent(intro() + '\n' + link);
      if (win) win.location.href = url; else location.href = url;
    }).catch(function (e) { if (win) win.close(); fail(e); });
  });

  $('mail').addEventListener('click', function () {
    ensureLink().then(function (link) {
      location.href = 'mailto:?subject=' + encodeURIComponent(intro()) + '&body=' + encodeURIComponent(intro() + '\n' + link + '\n\nThe link works for 7 days.');
    }).catch(fail);
  });

  $('copy').addEventListener('click', function () {
    ensureLink().then(function (link) {
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(link).then(function () { say('Link copied.', 'ok'); });
      window.prompt('Copy this link:', link);
    }).catch(fail);
  });

  /**
   * Phones (and browsers that have no PDF viewer in a page) cannot show a PDF in a frame.
   * Then the pages are drawn by pdf.js (Mozilla, Apache 2.0), a reader that is part of the app.
   */
  function needReader() {
    return navigator.pdfViewerEnabled !== true || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  }

  function drawPages() {
    var box = $('pages');
    return import('/vendor/pdfjs/pdf.min.mjs').then(function (pdfjs) {
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      return state.blob.arrayBuffer().then(function (buf) {
        return pdfjs.getDocument({ data: new Uint8Array(buf), standardFontDataUrl: '/vendor/pdfjs/standard_fonts/' }).promise;
      });
    }).then(function (doc) {
      var width = Math.max(box.clientWidth - 16, 260), dpr = Math.min(window.devicePixelRatio || 1, 3);
      box.textContent = '';
      var chain = Promise.resolve();
      for (var i = 1; i <= doc.numPages; i++) {
        (function (n) {
          chain = chain.then(function () { return doc.getPage(n); }).then(function (page) {
            var base = page.getViewport({ scale: 1 }), css = width / base.width, vp = page.getViewport({ scale: css * dpr });
            var canvas = document.createElement('canvas');
            canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
            canvas.style.width = Math.floor(width) + 'px'; canvas.style.height = Math.floor(vp.height / dpr) + 'px';
            canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', 'Statement page ' + n);
            box.appendChild(canvas);
            return page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
          });
        })(i);
      }
      return chain;
    });
  }

  function showWithReader() {
    state.reader = true;
    $('frame').hidden = true; $('pages').hidden = false;
    var box = $('pages'); box.textContent = ''; var note = document.createElement('p'); note.className = 'note'; note.textContent = 'Loading the pages…'; box.appendChild(note);
    drawPages().catch(function () {
      box.textContent = '';
      var p = document.createElement('p'); p.className = 'note'; p.textContent = 'This browser cannot show the pages here. ';
      var a = document.createElement('a'); a.className = 'btn primary'; a.textContent = 'Open the PDF'; a.href = state.objectUrl; a.target = '_blank'; p.appendChild(a); box.appendChild(p);
    });
    var timer = null, lastWidth = window.innerWidth;                       // draw again when the phone turns
    window.addEventListener('resize', function () {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth; clearTimeout(timer); timer = setTimeout(function () { drawPages().catch(function () { }); }, 250);
    });
  }

  $('print').addEventListener('click', function () {
    if (state.reader) { if (state.objectUrl) window.open(state.objectUrl, '_blank'); return; }
    try { $('frame').contentWindow.focus(); $('frame').contentWindow.print(); }
    catch (e) { if (state.objectUrl) window.open(state.objectUrl, '_blank'); }
  });

  $('back').addEventListener('click', function (e) {
    if (window.opener && !window.opener.closed) { e.preventDefault(); window.close(); }   // a tab opened from the dashboard just closes
  });

  load();
})();
