(function () {
  'use strict';

  /* ---------- settings ---------- */
  var LOCAL_AGENT = 'UPENDRA SINGH';          // Local = this agent only. Other agents = Outstation.
  var PAGE_SIZE = 50;
  var MAX_BATCH = 100;                       // the extension sends at most 100 messages in one run
  var SIGNATURE = 'Accounts Department';
  var APP = 'mis-overdue-wa';
  var STATUSES = ['Note', 'Called', 'Promise to pay', 'No response', 'Dispute', 'Escalated', 'Payment received'];
  var DISCOUNT_REF = /^\s*(TD|DIS)/i;                       // Ref. No. that starts with TD or DIS
  var BUCKETS = [
    { id: 'notdue', label: '0 – 30 days', min: -Infinity, max: 30, tone: 'var(--green)' },   // also the parties with no overdue bill
    { id: 'b60', label: '31 – 60 days', min: 31, max: 60, tone: '#c9822b' },
    { id: 'b90', label: '61 – 90 days', min: 61, max: 90, tone: '#d4572f' },
    { id: 'b120', label: '91 – 120 days', min: 91, max: 120, tone: '#c4262e' },
    { id: 'b180', label: '121 – 180 days', min: 121, max: 180, tone: '#b41d27' },
    { id: 'b360', label: '181 – 360 days', min: 181, max: 360, tone: '#a3151f' },
    { id: 'b360p', label: 'Over 360 days', min: 361, max: Infinity, tone: '#6e0d14' }
  ];
  // Red rule (same as the Apps Script report): "TD" or "DIS" in Doc/Ref and Days >= 30, or Days >= 60.
  var RED_TOKEN = /TD|DIS/i, RED_DAYS_TOKEN = 30, RED_DAYS_OTHER = 60;

  /* ---------- state ---------- */
  var S = {
    rows: [], remarks: [], acc: [], role: localStorage.getItem('partyos.role') || '', configured: true, fetchedAt: 0,
    mode: 'work', card: '', seg: 'all', q: '', agent: '', state: '', city: '', bucket: '',
    overdueOnly: true, followOnly: false, noWa: false, noMail: false, noAgent: false,
    f: { doc: '', ref: '', dMin: '', dMax: '', dueFrom: '', dueTo: '', minOd: '', rstat: '', ract: '', acc: '' },
    sort: { key: 'overdue', dir: -1 }, page: 0, open: null, parties: [], today: 0,
    wa: {}, sel: {}, ext: false, extChecked: false, run: null, logged: {}
  };

  var $ = function (id) { return document.getElementById(id); };
  var DAY = 86400000;

  /* ---------- helpers ---------- */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function dayNum(iso) {
    if (!iso) return null;
    var p = iso.split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]) / DAY;
  }
  function todayNum() {
    // Today in India time, so it matches the sheet.
    var p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    return dayNum(p);
  }
  function istStamp() {
    var f = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date()).reduce(function (a, p) { a[p.type] = p.value; return a; }, {});
    return f.year + '-' + f.month + '-' + f.day + ' ' + f.hour + ':' + f.minute + ':' + f.second;
  }
  var inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
  function money(n) { return (n < 0 ? '-' : '') + '₹' + inr.format(Math.abs(Math.round(n))); }
  function compact(n) {
    var a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e7) return s + '₹' + (a / 1e7).toFixed(2) + ' Cr';
    if (a >= 1e5) return s + '₹' + (a / 1e5).toFixed(2) + ' L';
    return s + '₹' + inr.format(Math.round(a));
  }
  function showDate(iso) {
    if (!iso) return '';
    var p = iso.slice(0, 10).split('-');
    return p[2] + '-' + p[1] + '-' + p[0];
  }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function keyOf(account, doc) { return String(account).trim().toUpperCase() + '||' + String(doc || '').trim().toUpperCase(); }
  /** Numbers from the Phone, Mobile and C.Person columns (S, T, U). Each item has the digits and a label (the text next to the number). */
  function phoneItems(party) {
    var out = [];
    [party.ph, party.mo, party.cp].forEach(function (text) {
      String(text || '').split(/[,;]|\s\/\s/).forEach(function (part) {
        var m = part.match(/\d[\d\s-]{8,}\d/);
        if (!m) return;
        var d = m[0].replace(/\D/g, '').replace(/^0+/, '');
        if (d.length === 10) d = '91' + d;
        if (d.length < 11 || d.length > 15 || out.some(function (x) { return x.d === d; })) return;
        out.push({ d: d, label: part.replace(m[0], ' ').replace(/\s+/g, ' ').replace(/^[\s:.\-]+|[\s:.\-]+$/g, '') });
      });
    });
    return out;
  }
  function phones(party) { return phoneItems(party).map(function (x) { return x.d; }); }

  var EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
  /** Email addresses from the Email and MSME No columns (V, W). */
  function partyEmails(p) {
    var out = [];
    [p.em, p.em2].forEach(function (text) {
      String(text || '').split(/[,;\s]+/).forEach(function (e) { e = e.toLowerCase(); if (EMAIL_RE.test(e) && out.indexOf(e) === -1) out.push(e); });
    });
    return out;
  }
  function canMail(p) { return p.overdue > 0 && partyEmails(p).length > 0; }
  function isLocal(agent) { return String(agent || '').trim().toUpperCase() === LOCAL_AGENT; }

  /* ---------- derive ---------- */
  function prepare(rows) {
    S.today = todayNum();
    // Top days of a party = the Days of its oldest overdue bill. The age groups use this number for the whole party.
    var top = {};
    rows.forEach(function (r) {
      var d = dayNum(r.du);
      if (r.bal > 0 && d != null && S.today - d > 0) { var k = r.a.toUpperCase(); top[k] = Math.max(top[k] || 0, r.n || 0); }
    });
    rows.forEach(function (r) {
      var due = dayNum(r.du);
      r.od = due == null ? null : S.today - due;                   // overdue days
      r.overdue = r.bal > 0 && r.od != null && r.od > 0;
      r.credit = r.bal < 0;
      r.local = isLocal(r.ag);
      r.key = keyOf(r.a, r.d);
      r.red = r.overdue && ((RED_TOKEN.test(r.r) || RED_TOKEN.test(r.d)) ? r.n >= RED_DAYS_TOKEN : r.n >= RED_DAYS_OTHER);
      // One group per party. A party with an overdue bill: all its open bills go to the group of its top Days.
      // A party with no overdue bill: "Not yet due".
      var t = top[r.a.toUpperCase()];
      r.bucket = r.bal > 0 ? (t != null ? bucketOf(t) : 'notdue') : '';
    });
  }
  function bucketOf(days) {
    for (var i = 1; i < BUCKETS.length; i++) if (days >= BUCKETS[i].min && days <= BUCKETS[i].max) return BUCKETS[i].id;
    return 'notdue';
  }

  /* ---------- roles (the choice is kept in this browser, like a login) ---------- */
  var ACCOUNTS_TEAM = ['Namita', 'Sanika', 'Anisha'];
  function roleBy() { return S.role === 'admin' ? 'Admin' : S.role === 'sales' ? 'Trisha' : ACCOUNTS_TEAM.indexOf(S.role) !== -1 ? S.role : ''; }
  /** Default view: Admin opens the Standard view. Every other role (and no role) opens the Action queue. */
  function defaultMode() { return S.role === 'admin' ? 'normal' : 'work'; }
  /** "Overdue only" is ticked by default. Admin starts with all parties. */
  function defaultOverdueOnly() { return S.role !== 'admin'; }
  function setMode(mode) {
    S.mode = mode; S.page = 0;
    Array.prototype.forEach.call($('mode').children, function (x) { x.setAttribute('aria-checked', x.dataset.mode === mode ? 'true' : 'false'); });
  }
  function canSales() { return S.role === 'admin' || S.role === 'sales'; }
  function canAccounts() { return S.role === 'admin' || ACCOUNTS_TEAM.indexOf(S.role) !== -1; }
  function sameName(a, b) { return String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase(); }
  function canChange(r) {
    if (!S.role) return false;
    if (S.role === 'admin') return true;
    return r.kind === 'accounts' ? sameName(r.by, roleBy()) : canSales();
  }
  /** Sales remarks that name an accounts person. Waiting = that person has not added an accounts remark for the party since. */
  function requestsOf(pk) {
    var out = [];
    S.remarks.forEach(function (r) {
      if (!r.assign || r.account.trim().toUpperCase() !== pk) return;
      var since = r.assignedAt || r.time;                              // when the person was named
      var answered = S.acc.some(function (a) { return a.account.trim().toUpperCase() === pk && sameName(a.by, r.assign) && a.time >= since; });
      out.push({ req: r, assign: r.assign, waiting: !answered });
    });
    return out;
  }

  function latestRemarks() {
    var byParty = {}, byKey = {}, done = {}, today = todayIso();
    S.remarks.forEach(function (r) {            // sorted oldest first, so the last one wins
      byKey[r.key] = r;
      var pk = r.account.trim().toUpperCase();
      byParty[pk] = r;
      // "Done today": a remark was added or edited today.
      if (r.time.slice(0, 10) === today || (r.edited && r.edited.slice(0, 10) === today)) done[pk] = true;
    });
    return { byParty: byParty, byKey: byKey, done: done };
  }

  function segmentRows() {
    return S.rows.filter(function (r) {
      return S.seg === 'all' || (S.seg === 'local' ? r.local : !r.local);
    });
  }

  function buildParties(rows) {
    var map = {}, list = [];
    rows.forEach(function (r) {
      var k = r.a.toUpperCase();
      var p = map[k];
      if (!p) {
        p = map[k] = { name: r.a, k: k, bills: [], bal: 0, overdue: 0, credit: 0, count: 0, odCount: 0, open: 0,
          maxOd: 0, agent: '', city: '', state: '', area: '', mo: '', ph: '', cp: '', em: '', em2: '', ad: '', red: false };
        list.push(p);
      }
      p.bills.push(r);
      p.bal += r.bal;
      // Days = the Days column of the sheet, for every bill that still has a balance (not only overdue bills).
      if (r.bal > 0) { p.open++; p.maxOd = Math.max(p.maxOd, r.n || 0); }
      if (r.overdue) { p.overdue += r.bal; p.odCount++; if (r.red) p.red = true; }
      if (r.credit) p.credit += r.bal;
      p.count++;
      ['ag:agent', 'ci:city', 'st:state', 'ar:area', 'mo:mo', 'ph:ph', 'cp:cp', 'em:em', 'em2:em2', 'ad:ad'].forEach(function (pair) {
        var s = pair.split(':');
        if (!p[s[1]] && r[s[0]]) p[s[1]] = r[s[0]];
      });
    });
    return list;
  }

  function followDue(remark) {
    return !!(remark && remark.followup && remark.status !== 'Payment received' && dayNum(remark.followup) <= S.today);
  }

  function compute() {
    var seg = segmentRows();
    var rows = seg.filter(function (r) {
      return (!S.agent || (r.ag || '(No agent)') === S.agent) &&
        (!S.state || r.st === S.state) && (!S.city || r.ci === S.city);
    });
    var f = S.f;
    var dMin = f.dMin === '' ? null : Number(f.dMin), dMax = f.dMax === '' ? null : Number(f.dMax);
    rows = rows.filter(function (r) {
      if (f.doc && r.t !== f.doc) return false;
      if (f.ref) { var isD = DISCOUNT_REF.test(r.r || ''); if (f.ref === 'OTHER' ? isD : !isD) return false; }
      if (dMin != null && !(r.n >= dMin)) return false;
      if (dMax != null && !(r.n <= dMax)) return false;
      if (f.dueFrom && !(r.du && r.du >= f.dueFrom)) return false;
      if (f.dueTo && !(r.du && r.du <= f.dueTo)) return false;
      return true;
    });
    var byAge = function (r) { return !S.bucket || r.bucket === S.bucket; };
    var byCard = CARD_TESTS[S.card] || function () { return true; };
    S.baseRows = rows.filter(byCard);                              // age chart: card filter only
    S.kpiRows = rows.filter(byAge);                                // KPI cards: age filter only
    rows = rows.filter(function (r) { return byAge(r) && byCard(r); });
    S.scopeRows = rows;                                            // other charts and the list
    var latest = latestRemarks();
    S.latest = latest;

    // Accounts remarks of each party: any, and added today.
    var accInfo = {}, todayStr = todayIso();
    S.acc.forEach(function (r) {
      var k = r.account.trim().toUpperCase(), i = accInfo[k] || (accInfo[k] = {});
      i.has = true;
      if (r.time.slice(0, 10) === todayStr || (r.edited && r.edited.slice(0, 10) === todayStr)) i.today = true;
    });

    var q = S.q.trim().toLowerCase();
    var parties = buildParties(rows).filter(function (p) {
      if (S.overdueOnly && p.overdue <= 0) return false;
      if (S.followOnly && !followDue(latest.byParty[p.k])) return false;
      if (S.noWa && inWhatsappTab(p)) return false;                       // only parties with no number in the "Whatsapp" tab
      if (S.f.minOd !== '' && p.overdue < Number(S.f.minOd)) return false;
      var lr = latest.byParty[p.k];
      if (S.f.rstat === '__none' ? lr : (S.f.rstat && !(lr && lr.status === S.f.rstat))) return false;
      if (S.noMail && partyEmails(p).length) return false;                // only parties with no email address
      if (S.noAgent && String(p.agent || '').trim()) return false;        // only parties with no agent
      if (S.f.ract) {                                                      // sales remark and follow-up
        var lr2 = latest.byParty[p.k], fu = lr2 && lr2.followup ? dayNum(lr2.followup) : null;
        var okS = { none: !lr2, today: !!latest.done[p.k], notoday: !latest.done[p.k],
          due: followDue(lr2), later: fu != null && fu > S.today, nodate: !!lr2 && !lr2.followup }[S.f.ract];
        if (!okS) return false;
      }
      if (S.f.acc) {                                                       // accounts check and remark
        var reqs = requestsOf(p.k), wait = reqs.filter(function (x) { return x.waiting; }), pa = accInfo[p.k] || {};
        var okA = S.f.acc === 'any' ? wait.length > 0
          : S.f.acc === 'answered' ? reqs.length > 0 && !wait.length
          : S.f.acc === 'hasacc' ? !!pa.has
          : S.f.acc === 'accToday' ? !!pa.today
          : S.f.acc === 'noacc' ? !pa.has
          : wait.some(function (x) { return x.assign === S.f.acc; });
        if (!okA) return false;
      }
      if (q) {
        var hay = (p.name + ' ' + p.city + ' ' + p.state + ' ' + p.area + ' ' + p.agent).toLowerCase();
        if (hay.indexOf(q) === -1 && !p.bills.some(function (b) { return (b.d + ' ' + b.r).toLowerCase().indexOf(q) !== -1; })) return false;
      }
      return true;
    });
    var accLatest = {};
    S.acc.forEach(function (r) { accLatest[r.account.trim().toUpperCase()] = r; });            // sorted oldest first, the last one wins
    parties.forEach(function (p) { p.remark = latest.byParty[p.k] || null; p.accRemark = accLatest[p.k] || null; });
    sortParties(parties);
    // Action queue: parties with a remark today go to the bottom. The sort order stays the same inside each group.
    if (S.mode === 'work') {
      // Accounts person: parties that sales sent to this person come first. After the person adds an accounts remark, they leave the top.
      var mine = [], open = [], finished = [], me = ACCOUNTS_TEAM.indexOf(S.role) !== -1 ? S.role : '';
      parties.forEach(function (p) {
        p.waitMe = !!me && requestsOf(p.k).some(function (x) { return x.waiting && x.assign === me; });
        (p.waitMe ? mine : latest.done[p.k] ? finished : open).push(p);
      });
      parties = mine.concat(open, finished);
    }
    S.parties = parties;
  }

  var SORT = {
    name: function (p) { return p.name.toLowerCase(); },
    overdue: function (p) { return p.overdue; },
    bal: function (p) { return p.bal; },
    oldest: function (p) { return p.maxOd; },
    bills: function (p) { return p.odCount; },
    agent: function (p) { return (p.agent || '').toLowerCase(); },
    city: function (p) { return (p.city || '').toLowerCase(); },
    wa: function (p) { return partyNumbers(p).length; },
    follow: function (p) { return p.remark && p.remark.followup ? p.remark.followup : '9999'; },
    accrem: function (p) { return p.accRemark ? p.accRemark.time : ''; }
  };
  function sortParties(list) {
    var f = SORT[S.sort.key] || SORT.overdue, d = S.sort.dir;
    list.sort(function (a, b) {
      var x = f(a), y = f(b);
      if (x !== y) return (x < y ? -1 : 1) * d;
      // Same value (for example 0 overdue): the party with the older top Days comes first.
      return (b.maxOd - a.maxOd) || a.name.localeCompare(b.name);
    });
  }

  /* ---------- render: KPIs and charts ---------- */
  function renderKpis() {
    var rows = S.kpiRows;
    var od = 0, odBills = 0, notDue = 0, credit = 0, red = 0, parties = {}, oldest = 0, over60 = 0, net = 0, billed = 0, partPaid = 0;
    rows.forEach(function (r) {
      net += r.bal;
      if (r.bal > 0) { billed += r.tot; partPaid += r.adj; }          // Total AMT and Adjusted Amt of the open bills
      if (r.overdue) { od += r.bal; odBills++; parties[r.a.toUpperCase()] = 1; oldest = Math.max(oldest, r.n); if (r.n > 60) over60 += r.bal; if (r.red) red += r.bal; }
      else if (r.bal > 0) notDue += r.bal;
      if (r.credit) credit += r.bal;
    });
    var follow = 0;
    Object.keys(S.latest.byParty).forEach(function (k) { if (followDue(S.latest.byParty[k]) && rows.some(function (r) { return r.a.toUpperCase() === k && r.overdue; })) follow++; });

    var cards = [
      { id: 'net', c: '', l: 'Net outstanding', v: compact(net), t: 'Exactly ' + money(net) + '. This is the sum of the sheet column Bal. Amt (all rows).', s: 'After credit notes and receipts' },
      { id: 'overdue', c: 'red', l: 'Overdue', v: compact(od), t: 'Exactly ' + money(od), s: plural(odBills, 'bill') + ' · ' + Object.keys(parties).length + ' ' + (Object.keys(parties).length === 1 ? 'party' : 'parties') },
      { id: 'notdue', c: '', l: 'Not yet due', v: compact(notDue), t: 'Exactly ' + money(notDue), s: 'Bills with a future due date' },
      { id: 'total', c: '', l: 'Total outstanding', v: compact(od + notDue), s: 'Open bills, before credits · billed ' + compact(billed) + ' − part-paid ' + compact(partPaid),
        t: 'Total AMT of the open bills ' + money(billed) + ' − Adjusted Amt ' + money(partPaid) + ' = Bal. Amt ' + money(od + notDue) + '. The sheet column Total AMT shows the billed amount.' },
      { id: 'credit', c: 'green', l: 'Credits on account', v: compact(credit), t: 'Exactly ' + money(credit), s: 'Credit notes and unadjusted receipts' },
      { id: 'follow', c: '', l: 'Follow-ups due', v: String(follow), s: oldest ? 'Oldest bill: ' + oldest + ' days' : 'No overdue bills' }
    ];
    var box = $('kpis');
    box.textContent = '';
    cards.forEach(function (c) {
      var on = c.id === 'follow' ? S.followOnly : (c.id === 'total' || c.id === 'net') ? false : S.card === c.id;
      var k = el('button', 'kpi clickable ' + c.c + (on ? ' on' : ''));
      k.type = 'button'; k.setAttribute('aria-pressed', on ? 'true' : 'false');
      k.title = (c.t ? c.t + '\n' : '') + (on ? 'Click to remove this filter' : c.id === 'total' || c.id === 'net' ? 'Click to show all' : 'Click to show only these');
      k.addEventListener('click', function () { clickCard(c.id, on); });
      k.appendChild(el('div', 'label', c.l));
      k.appendChild(el('div', 'value', c.v));
      k.appendChild(el('div', 'sub', c.s));
      box.appendChild(k);
    });
  }

  function barRows(host, items, opts) {
    host.textContent = '';
    if (!items.length) { host.appendChild(el('div', 'empty', 'No overdue data.')); return; }
    var max = Math.max.apply(null, items.map(function (i) { return Math.abs(i.value); })) || 1;
    items.forEach(function (i) {
      var b = el('button', 'bar-row' + (i.on ? ' on' : ''));
      b.type = 'button';
      b.title = i.label + ': ' + money(i.value);
      b.setAttribute('aria-label', i.label + ', ' + money(i.value));
      b.appendChild(el('span', 'bar-label', i.label));
      var track = el('span', 'bar-track'), fill = el('span', 'bar-fill');
      fill.style.width = Math.max(1, Math.abs(i.value) / max * 100) + '%';
      if (i.tone) fill.style.background = i.tone;
      track.appendChild(fill);
      b.appendChild(track);
      b.appendChild(el('span', 'bar-val', compact(i.value)));
      b.addEventListener('click', function () { opts.onClick(i); });
      host.appendChild(b);
    });
  }

  function renderCharts() {
    var rows = S.scopeRows;
    var ageSum = {}, agent = {}, party = {};
    BUCKETS.forEach(function (b) { ageSum[b.id] = 0; });
    S.baseRows.forEach(function (r) { if (r.bal > 0) ageSum[r.bucket] = (ageSum[r.bucket] || 0) + r.bal; });
    var notDueView = S.bucket === 'notdue' || S.card === 'notdue';          // with "Not yet due" selected, the charts count the not-due bills
    $('titleParty').textContent = 'Top 10 parties by ' + (notDueView ? 'not-due amount' : 'overdue');
    $('titleAgent').textContent = (notDueView ? 'Not due' : 'Overdue') + ' by agent';
    rows.forEach(function (r) {
      if (notDueView ? (r.bal > 0 && !r.overdue) : r.overdue) {
        var ag = r.ag || '(No agent)';
        agent[ag] = (agent[ag] || 0) + r.bal;
        party[r.a] = (party[r.a] || 0) + r.bal;
      }
    });

    // A group that has no open bills in the whole sheet (for example "Up to 30 days") is not shown.
    var used = {};
    S.rows.forEach(function (r) { if (r.bal > 0) used[r.bucket] = 1; });
    barRows($('chartAge'), BUCKETS.filter(function (b) { return used[b.id] || S.bucket === b.id; }).map(function (b) {
      return { label: b.label, value: ageSum[b.id], tone: b.tone, id: b.id, on: S.bucket === b.id };
    }), { onClick: function (i) { setBucket(S.bucket === i.id ? '' : i.id); } });

    var topParties = Object.keys(party).map(function (k) { return { label: k, value: party[k] }; })
      .sort(function (a, b) { return b.value - a.value; }).slice(0, 10);
    barRows($('chartParty'), topParties, { onClick: function (i) { openParty(i.label.toUpperCase()); } });

    var agents = Object.keys(agent).map(function (k) { return { label: k, value: agent[k], on: S.agent === k }; })
      .sort(function (a, b) { return b.value - a.value; }).slice(0, 10);
    barRows($('chartAgent'), agents, { onClick: function (i) { S.agent = S.agent === i.label ? '' : i.label; $('fAgent').value = S.agent; S.page = 0; update(); } });
  }

  /* ---------- render: table ---------- */
  var COLS = [
    { k: 'name', l: 'Party' }, { k: 'overdue', l: 'Overdue', num: 1 }, { k: 'bal', l: 'Net balance', num: 1, sm: 1 },
    { k: 'oldest', l: 'Overdue days', num: 1 }, { k: 'agent', l: 'Agent', sm: 1 },
    { k: 'pdf', l: 'Statement PDF', nosort: 1, sm: 1 }, { k: 'follow', l: 'Sales latest remark' }, { k: 'accrem', l: 'Accounts latest remark' }
  ];

  function renderHead() {
    var tr = el('tr');
    var thSel = el('th'), all = document.createElement('input');
    all.type = 'checkbox'; all.id = 'selAll'; all.title = 'Select all parties in this list that have an overdue amount and a WhatsApp number';
    all.setAttribute('aria-label', 'Select all parties in the list');
    var eligible = S.parties.filter(canContact);
    var picked = eligible.filter(function (p) { return S.sel[p.k]; }).length;
    all.checked = eligible.length > 0 && picked === eligible.length;
    all.indeterminate = picked > 0 && picked < eligible.length;
    all.disabled = eligible.length === 0;
    all.addEventListener('change', function () {
      eligible.forEach(function (p) { if (all.checked) S.sel[p.k] = true; else delete S.sel[p.k]; });
      renderTable();
    });
    thSel.appendChild(all); tr.appendChild(thSel);
    COLS.forEach(function (c) {
      var th = el('th', (c.num ? 'num ' : '') + (c.sm ? 'hide-sm' : ''));
      th.setAttribute('aria-sort', S.sort.key === c.k ? (S.sort.dir > 0 ? 'ascending' : 'descending') : 'none');
      if (c.nosort) { th.appendChild(document.createTextNode(c.l)); tr.appendChild(th); return; }       // not sortable
      var b = el('button', '', c.l + (S.sort.key === c.k ? (S.sort.dir > 0 ? ' ▲' : ' ▼') : ''));
      b.type = 'button';
      b.addEventListener('click', function () {
        S.sort = { key: c.k, dir: S.sort.key === c.k ? -S.sort.dir : (c.k === 'name' || c.k === 'agent' || c.k === 'city' || c.k === 'follow' ? 1 : -1) };
        S.page = 0; compute(); renderTable();
      });
      th.appendChild(b);
      tr.appendChild(th);
    });
    var h = $('table').tHead; h.textContent = ''; h.appendChild(tr);
  }

  function remarkBadge(r) {
    if (!r) return null;
    var tone = r.status === 'Payment received' ? 'green' : r.status === 'Dispute' || r.status === 'Escalated' ? 'red' : r.status === 'Promise to pay' ? 'amber' : '';
    return el('span', 'badge ' + tone, r.status);
  }

  function renderTable() {
    renderHead();
    var body = $('table').tBodies[0];
    body.textContent = '';
    var total = S.parties.length, pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    S.page = Math.min(S.page, pages - 1);
    var slice = S.parties.slice(S.page * PAGE_SIZE, (S.page + 1) * PAGE_SIZE);

    if (!slice.length) {
      var tr0 = el('tr'), td0 = el('td', 'empty', S.rows.length ? 'No party matches these filters.' : 'No data.');
      td0.colSpan = COLS.length + 1; tr0.appendChild(td0); body.appendChild(tr0);
    }

    slice.forEach(function (p) {
      var doneToday = S.mode === 'work' && S.latest.done[p.k];
      var tr = el('tr', (p.red ? 'critical' : '') + (doneToday ? ' done-today' : ''));
      tr.tabIndex = 0;
      tr.title = 'Open ' + p.name;
      var tdSel = el('td'), box = document.createElement('input');
      box.type = 'checkbox'; box.checked = !!S.sel[p.k]; box.disabled = !canContact(p);
      box.title = box.disabled ? (p.overdue > 0 ? 'No WhatsApp number' : 'No overdue amount') : 'Select for WhatsApp';
      box.setAttribute('aria-label', 'Select ' + p.name);
      box.addEventListener('click', function (e) { e.stopPropagation(); });
      box.addEventListener('change', function () { if (box.checked) S.sel[p.k] = true; else delete S.sel[p.k]; updateSelBar(); renderHeadOnly(); });
      tdSel.appendChild(box); tr.appendChild(tdSel);
      var td = el('td'); td.appendChild(el('div', 'name', p.name));
      td.appendChild(el('div', 'sub', [p.area, p.state].filter(Boolean).join(', ')));
      if (doneToday) td.appendChild(el('span', 'badge green', '✓ Remark added today'));
      tr.appendChild(td);
      tr.appendChild(el('td', 'num', p.overdue > 0 ? money(p.overdue) : '–'));
      tr.appendChild(el('td', 'num hide-sm' + (p.bal < 0 ? ' neg' : ''), money(p.bal)));
      tr.appendChild(el('td', 'num' + (p.red ? ' red-text' : ''), p.open ? p.maxOd + ' d' : '–'));
      tr.appendChild(el('td', 'hide-sm', p.agent || '(No agent)'));
      var pt = el('td', 'hide-sm'), pa = el('a', 'pdf-link', 'PDF');
      // Same as the button in the party panel: the PDF opens in a new tab (in the installed app, in an app window).
      pa.href = '/statement.html?party=' + encodeURIComponent(p.name); pa.target = '_blank';
      pa.title = 'Open the statement PDF of ' + p.name + ' (with Share)'; pa.setAttribute('aria-label', 'Open statement PDF of ' + p.name);
      pa.addEventListener('click', function (e) { e.stopPropagation(); });              // do not open the party panel
      pa.addEventListener('keydown', function (e) { e.stopPropagation(); });
      pt.appendChild(pa); tr.appendChild(pt);
      var rc = el('td');
      if (p.remark) {
        var line = el('div'); line.appendChild(remarkBadge(p.remark));
        if (p.remark.followup) {
          var fb = el('span', 'badge ' + (followDue(p.remark) ? 'red' : ''), ' Follow-up ' + showDate(p.remark.followup));
          fb.textContent = 'Follow-up ' + showDate(p.remark.followup); fb.style.marginLeft = '6px'; line.appendChild(fb);
        }
        rc.appendChild(line);
        rc.appendChild(el('div', 'remark-cell', p.remark.remark));
        if (p.remark.by) rc.appendChild(el('div', 'muted small', p.remark.by + ' · ' + p.remark.time.slice(0, 10)));
      } else {
        rc.appendChild(el('span', 'muted small', 'No remark'));
      }
      tr.appendChild(rc);
      var ac = el('td');
      if (p.accRemark) {
        var al = el('div'); al.appendChild(remarkBadge(p.accRemark));
        if (p.accRemark.followup) { var af = el('span', 'badge ' + (followDue(p.accRemark) ? 'red' : ''), 'Follow-up ' + showDate(p.accRemark.followup)); af.style.marginLeft = '6px'; al.appendChild(af); }
        ac.appendChild(al); ac.appendChild(el('div', 'remark-cell', p.accRemark.remark));
        ac.appendChild(el('div', 'muted small', p.accRemark.by + ' · ' + p.accRemark.time.slice(0, 10)));
      } else {
        ac.appendChild(el('span', 'muted small', 'No remark'));
      }
      var waiting = requestsOf(p.k).filter(function (x) { return x.waiting; }).map(function (x) { return x.assign; });
      if (waiting.length) { var wb = el('div'); wb.appendChild(el('span', 'badge amber', 'Waiting for ' + waiting.filter(function (n, i) { return waiting.indexOf(n) === i; }).join(', '))); ac.appendChild(wb); }
      tr.appendChild(ac);
      // The phone shows each row as a card. The cells are placed by these names.
      ['sel', 'name', 'overdue', 'bal', 'oldest', 'agent', 'pdf', 'follow', 'accrem'].forEach(function (k, i) { if (tr.children[i]) tr.children[i].dataset.c = k; });
      tr.addEventListener('click', function () { openParty(p.k); });
      tr.addEventListener('keydown', function (e) { if (e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openParty(p.k); } });
      body.appendChild(tr);
    });

    $('pageInfo').textContent = total ? 'Showing ' + (S.page * PAGE_SIZE + 1) + '–' + (S.page * PAGE_SIZE + slice.length) + ' of ' + plural(total, 'party').replace('partys', 'parties') : '';
    var zb = $('zipBtn'); if (zb && !S.zipRun) zb.textContent = (CAN_FOLDER ? 'Save PDFs in a folder' : 'Download PDFs (ZIP)') + (total ? ' · ' + plural(total, 'party').replace('partys', 'parties') : '');
    var ab = $('agentBtn'); if (ab && !S.agentRun) ab.textContent = S.agent ? 'Download agent PDF · ' + S.agent : (CAN_FOLDER ? 'Save all agents in a folder' : 'Download all agents (ZIP)');
    var done = $('sideDone'); if (done) done.textContent = total ? 'Show ' + plural(total, 'party').replace('partys', 'parties') : 'No party matches';
    var ms = $('mSort'); if (ms && [].some.call(ms.options, function (o) { return o.value === S.sort.key; })) ms.value = S.sort.key;
    $('prev').disabled = S.page === 0;
    $('next').disabled = S.page >= pages - 1;

    var notes = [];
    if (S.agent) notes.push('Agent: ' + S.agent);
    if (S.mode === 'work') {
      var waitMe = S.parties.filter(function (p) { return p.waitMe; }).length;
      var doneCount = S.parties.filter(function (p) { return !p.waitMe && S.latest.done[p.k]; }).length;
      notes.unshift('Action queue: ' + (waitMe ? waitMe + ' waiting for you (on top), ' : '') + (S.parties.length - doneCount - waitMe) + ' to do, ' + doneCount + ' done today (done parties move to the bottom)');
    }
    $('filterNote').textContent = notes.join(' · ');
    updateSelBar();
  }

  function renderHeadOnly() { var all = $('selAll'); if (!all) return; var el2 = S.parties.filter(canContact); var n = el2.filter(function (p) { return S.sel[p.k]; }).length; all.checked = el2.length > 0 && n === el2.length; all.indeterminate = n > 0 && n < el2.length; }

  /* ---------- drawer ---------- */
  var lastFocus = null;
  function findParty(k) {
    var rows = segmentRows().filter(function (r) { return r.a.toUpperCase() === k; });
    if (!rows.length) rows = S.rows.filter(function (r) { return r.a.toUpperCase() === k; });
    return rows.length ? buildParties(rows)[0] : null;
  }

  function openParty(k) {
    var p = findParty(k);
    if (!p) return;
    S.open = k;
    lastFocus = document.activeElement;
    renderDrawer(p);
    $('scrim').hidden = false; $('drawer').hidden = false;
    $('dClose').focus();
  }
  function closeParty() {
    S.open = null; S.editId = null; $('scrim').hidden = true; $('drawer').hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function renderDrawer(p) {
    $('dTitle').textContent = p.name;
    $('dSub').textContent = [p.area, p.city, p.state].filter(Boolean).join(', ') + (p.agent ? ' · Agent: ' + p.agent : '');
    var body = $('dBody'), keepScroll = body.scrollTop; body.textContent = '';

    // Contacts: row 1 = phone numbers (columns S, T, U), row 2 = emails (columns V, W)
    var contact = el('div', 'contact');
    phoneItems(p).slice(0, 4).forEach(function (x) {
      var tel = el('a', '', 'Call +' + x.d + (x.label ? ' · ' + x.label : '')); tel.href = 'tel:+' + x.d; contact.appendChild(tel);
    });
    if (!contact.childNodes.length) contact.appendChild(el('span', 'muted small', 'No phone number in the sheet.'));
    body.appendChild(contact);
    body.appendChild(buildMailRow(p));
    body.appendChild(buildStatementRow(p));
    body.appendChild(buildWaRow(p));
    if (p.ad) body.appendChild(el('p', 'muted small', p.ad));

    // Stats
    var stats = el('div', 'stats');
    [['Overdue', money(p.overdue)], ['Net balance', money(p.bal)], ['Overdue bills', p.odCount + ' of ' + p.open + ' open'], ['Oldest (Days)', p.open ? p.maxOd + ' days' : '–']]
      .forEach(function (s) { var d = el('div'); d.appendChild(el('span', 'muted small', s[0])); d.appendChild(el('b', s[0] === 'Oldest (Days)' && p.red ? 'red-text' : '', s[1])); stats.appendChild(d); });
    body.appendChild(stats);

    // Remark forms: sales on the left, accounts on the right. Each role sees only its own form.
    var forms = el('div', 'rem-grid');
    if (!S.role) {
      forms.appendChild(el('p', 'role-note', 'Choose your role at the top of the page to add a remark.'));
    } else {
      if (canSales()) {
        var cs = el('section', 'rem-col'); cs.appendChild(el('h3', '', 'Add sales remark'));
        cs.appendChild(buildForm(p, 'sales')); forms.appendChild(cs);
      }
      if (canAccounts()) {
        var ca = el('section', 'rem-col'); ca.appendChild(el('h3', '', 'Add accounts remark'));
        var mineWait = requestsOf(p.k).filter(function (x) { return x.waiting && (S.role === 'admin' || x.assign === S.role); });
        mineWait.forEach(function (x) {
          var n = el('div', 'req'); n.appendChild(el('b', '', 'Sales asks ' + x.assign + ' to check'));
          n.appendChild(el('span', 'muted small', ' · ' + x.req.time + (x.req.by ? ' · ' + x.req.by : '')));
          n.appendChild(el('p', '', x.req.remark)); ca.appendChild(n);
        });
        ca.appendChild(buildForm(p, 'accounts')); forms.appendChild(ca);
      }
      if (forms.children.length === 1) forms.classList.add('one');
    }
    body.appendChild(forms);

    // Bills
    var bills = p.bills.slice().sort(function (a, b) { return (b.n || 0) - (a.n || 0); });
    var wrap = el('div', 'table-wrap'), t = el('table', 'bills'), th = el('thead'), htr = el('tr');
    ['Bill', 'Date', 'Due', 'Days', 'Balance', 'Remark'].forEach(function (h, i) { htr.appendChild(el('th', i === 3 || i === 4 ? 'num' : '', h)); });
    th.appendChild(htr); t.appendChild(th);
    var tb = el('tbody');
    bills.forEach(function (b) {
      var tr = el('tr'); tr.style.cursor = 'default';
      var c1 = el('td'); c1.appendChild(el('div', 'name', b.d));
      c1.appendChild(el('div', 'sub', b.t + (b.r ? ' · ref ' + b.r : ''))); tr.appendChild(c1);
      tr.appendChild(el('td', '', showDate(b.dt)));
      tr.appendChild(el('td', '', showDate(b.du)));
      var odc = el('td', 'num');
      if (b.bal > 0) { odc.appendChild(el('span', 'badge ' + (b.red ? 'red' : b.overdue ? 'amber' : ''), b.n + ' d')); } else odc.textContent = '–';
      tr.appendChild(odc);
      tr.appendChild(el('td', 'num' + (b.bal < 0 ? ' neg' : ''), money(b.bal)));
      var rc = el('td'), last = S.latest.byKey[b.key];
      if (last) { rc.appendChild(remarkBadge(last)); }
      var add = el('button', 'btn mini', 'Remark'); add.type = 'button';
      add.addEventListener('click', function () { var sel = $('fTarget'); if (sel) { sel.value = b.d; $('fText').focus(); sel.scrollIntoView({ block: 'center' }); } });
      add.style.marginLeft = last ? '6px' : '0'; rc.appendChild(add);
      tr.appendChild(rc);
      ['bill', 'date', 'due', 'days', 'bal', 'rem'].forEach(function (k, i) { tr.children[i].dataset.c = k; });      // the phone shows each bill as a card
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    // Total row, like the "Total for ..." row of the sheet. It stays visible while the list scrolls.
    var tf = el('tfoot'), ftr = el('tr'), fl = el('td', '', 'Total for ' + p.name + ' (' + plural(bills.length, 'bill') + ')');
    fl.colSpan = 4;
    ftr.appendChild(fl);
    ftr.appendChild(el('td', 'num' + (p.bal < 0 ? ' neg' : ''), money(p.bal)));
    ftr.appendChild(el('td', '', ''));
    fl.dataset.c = 'tlabel'; ftr.children[1].dataset.c = 'tbal'; ftr.children[2].dataset.c = 'tx';
    tf.appendChild(ftr); t.appendChild(tf);
    wrap.appendChild(t);
    body.appendChild(el('h3', '', 'Bills (' + bills.length + ')'));
    body.appendChild(el('p', 'muted small', 'Red days: bill with TD or DIS in Doc/Ref and 30+ days, or any other bill with 60+ days.'));
    body.appendChild(wrap);

    // History: sales on the left, accounts on the right.
    var hist = el('div', 'rem-grid');
    var key = p.k, onlyMine = function (r) { return r.account.trim().toUpperCase() === key; };
    var sales = S.remarks.filter(onlyMine).reverse(), accs = S.acc.filter(onlyMine).reverse();
    var hs = el('section', 'rem-col'); hs.appendChild(el('h3', '', 'Sales remark history (' + sales.length + ')'));
    hs.appendChild(buildTimeline(p, sales, 'No sales remarks yet.'));
    var ha = el('section', 'rem-col'); ha.appendChild(el('h3', '', 'Accounts remark history (' + accs.length + ')'));
    requestsOf(p.k).filter(function (x) { return x.waiting; }).forEach(function (x) {
      var n = el('div', 'req'); n.appendChild(el('span', 'badge amber', 'Waiting for ' + x.assign));
      n.appendChild(el('span', 'muted small', ' Sales remark · ' + x.req.time)); n.appendChild(el('p', '', x.req.remark)); ha.appendChild(n);
    });
    ha.appendChild(buildTimeline(p, accs, 'No accounts remarks yet.'));
    hist.appendChild(hs); hist.appendChild(ha); body.appendChild(hist);

    // Keep the scroll position when the panel is drawn again (after a save, edit or delete).
    if (keepScroll != null && body.dataset.party === p.k) body.scrollTop = keepScroll;
    body.dataset.party = p.k;
  }


  function buildTimeline(p, list, emptyText) {
    var tl = el('div', 'timeline');
    if (!list.length) tl.appendChild(el('div', 'empty', emptyText));
    list.forEach(function (r) {
      if (S.editId === r.id) { tl.appendChild(buildEditForm(p, r)); return; }
      var d = el('div', 'tl' + (r.kind === 'accounts' ? ' acc' : '')), meta = el('div', 'meta');
      meta.appendChild(remarkBadge(r));
      meta.appendChild(el('span', '', r.time + (r.by ? ' · ' + r.by : '')));
      meta.appendChild(el('span', '', r.doc ? 'Bill ' + r.doc : 'Whole account'));
      if (r.followup) meta.appendChild(el('span', 'badge ' + (followDue(r) ? 'red' : ''), 'Follow-up ' + showDate(r.followup)));
      if (r.assign) {
        var w = requestsOf(p.k).filter(function (x) { return x.req.id === r.id; })[0];
        meta.appendChild(el('span', 'badge ' + (w && w.waiting ? 'amber' : 'green'), (w && w.waiting ? 'Waiting for ' : 'Checked by ') + r.assign));
      }
      if (r.edited) meta.appendChild(el('span', 'muted', 'Edited ' + r.edited));
      if (r.local) meta.appendChild(el('span', 'badge amber', 'This browser only'));
      d.appendChild(meta); d.appendChild(el('p', '', r.remark));
      if (canChange(r)) {
        var acts = el('div', 'acts');
        var eb = el('button', 'btn mini', 'Edit'); eb.type = 'button';
        eb.addEventListener('click', function () { S.editId = r.id; renderDrawer(p); });
        var db = el('button', 'btn mini danger', 'Delete'); db.type = 'button';
        db.addEventListener('click', function () { deleteRemark(p, r, db); });
        acts.appendChild(eb); acts.appendChild(db); d.appendChild(acts);
      }
      tl.appendChild(d);
    });
    return tl;
  }

  function buildEditForm(p, r) {
    var f = el('form', 'form tl-edit');
    f.innerHTML =
      '<div class="row">' +
      '<label>Status<select class="eStatus"></select></label>' +
      '<label>Follow-up date<input type="date" class="eDate"></label>' +
      (r.kind === 'accounts' ? '' : '<label>Send to accounts<select class="eAssign"><option value="">No one</option></select></label>') +
      '</div>' +
      '<label>Remark<textarea class="eText" maxlength="1000" required></textarea></label>' +
      '<div><button class="btn primary mini" type="submit">Save changes</button> ' +
      '<button class="btn mini" type="button" data-cancel>Cancel</button> <span class="muted small eMsg" role="status"></span></div>';
    var st = f.querySelector('.eStatus');
    STATUSES.forEach(function (x) { var o = document.createElement('option'); o.textContent = x; st.appendChild(o); });
    st.value = r.status; f.querySelector('.eDate').value = r.followup || ''; f.querySelector('.eText').value = r.remark;
    var ea = f.querySelector('.eAssign');
    if (ea) { ACCOUNTS_TEAM.forEach(function (n) { var o = document.createElement('option'); o.value = n; o.textContent = n; ea.appendChild(o); }); ea.value = r.assign || ''; }
    f.querySelector('[data-cancel]').addEventListener('click', function () { S.editId = null; renderDrawer(p); });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = f.querySelector('.eText').value.trim(), msg = f.querySelector('.eMsg'), btn = f.querySelector('button[type=submit]');
      if (!text) { msg.textContent = 'Write a remark first.'; return; }
      var ch = { status: st.value, followup: f.querySelector('.eDate').value, remark: text, by: roleBy(), account: p.name };
      var newAssign = ea ? ea.value : (r.assign || '');
      if (ea && newAssign !== (r.assign || '')) ch.assign = newAssign;            // sent only when it changed
      btn.disabled = true; msg.textContent = 'Saving…';
      changeRemark(r, 'PUT', Object.assign({ id: r.id }, ch)).then(function (item) {
        r.status = ch.status; r.followup = ch.followup; r.remark = text;
        if (Object.prototype.hasOwnProperty.call(ch, 'assign')) { r.assign = ch.assign; r.assignedAt = ch.assign ? istStamp() : ''; }
        r.edited = (item && item.edited) || (istStamp() + (ch.by ? ' · ' + ch.by : ''));
        S.editId = null; afterSave(p);
      }).catch(function (err) { btn.disabled = false; msg.textContent = 'Not saved: ' + err.message; });
    });
    return f;
  }

  function deleteRemark(p, r, btn) {
    if (!confirm('Delete this remark?\n\n"' + r.remark.slice(0, 120) + '"')) return;
    btn.disabled = true; btn.textContent = 'Deleting…';
    changeRemark(r, 'DELETE', { id: r.id, by: roleBy() }).then(function () {
      S.remarks = S.remarks.filter(function (x) { return x.id !== r.id; }); S.acc = S.acc.filter(function (x) { return x.id !== r.id; });
      afterSave(p);
    }).catch(function (err) { btn.disabled = false; btn.textContent = 'Delete'; alert('Not deleted: ' + err.message); });
  }

  /** Edit or delete one remark. A browser-only remark changes in this browser only. */
  function changeRemark(r, method, payload) {
    payload.kind = r.kind === 'accounts' ? 'accounts' : 'sales';
    if (r.local) {
      var list = loadLocal();
      list = method === 'DELETE'
        ? list.filter(function (x) { return x.id !== r.id; })
        : list.map(function (x) { return x.id === r.id ? Object.assign(x, payload, { id: r.id }) : x; });
      localStorage.setItem('partyos.local', JSON.stringify(list));
      return Promise.resolve(null);
    }
    return fetch('/api/remarks', { method: method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (res) { return res.json().then(function (j) { return { ok: res.ok, j: j }; }); })
      .then(function (res) {
        if (res.j && res.j.ok) return res.j.item || null;
        throw new Error((res.j && res.j.error) || 'Request failed.');
      });
  }

  var inr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function todayIso() { return new Date(S.today * DAY).toISOString().slice(0, 10); }

  /** Same message as the Apps Script report: oldest bill first, at most 10 bills. */
  function reminderText(part, withPdf, link) {
    var p = findParty(part.k) || part;
    var bills = p.bills.filter(function (b) { return b.overdue; }).sort(function (a, b) { return b.n - a.n; });
    var total = bills.reduce(function (t, b) { return t + b.bal; }, 0);
    var lines = ['Dear ' + p.name + ',', '',
      'Your payment of Rs. ' + inr2.format(total) + ' is overdue (' + plural(bills.length, 'bill') + ', oldest ' + (bills[0] ? bills[0].n : 0) + ' days).'];
    if (link) {
      lines.push('Statement (PDF): ' + link);
    } else if (withPdf) {
      lines.push('Please see the attached statement.');
    } else {
      // No PDF: the three oldest bills are in the text.
      bills.slice(0, 3).forEach(function (b) { lines.push('- Bill ' + b.d + ' | Due ' + showDate(b.du) + ' | ' + b.n + ' days | Rs. ' + inr2.format(b.bal)); });
      if (bills.length > 3) lines.push('...and ' + (bills.length - 3) + ' more bill(s).');
    }
    lines.push(p.red ? 'Please pay today. We may hold further supply.' : 'Please pay at the earliest.',
      'After payment, send the details (UTR / cheque no.) here. If you already paid, please ignore this message.');
    if (SIGNATURE) lines.push('', 'Thank you,', SIGNATURE);
    return lines.join('\n');
  }

  /**
   * No extension: the PDF is saved in Google Drive and the message holds a link to it.
   * The WhatsApp tab is opened first (inside the click), because a browser blocks a window that opens later.
   */
  function sendWithLink(p, c) {
    var win = window.open('about:blank', 'whatsapp_web');
    var open = function (text) { var url = waLink(c.d, text); if (win) win.location.href = url; else window.location.href = url; };

    if (!roleBy()) { banner('Choose your role at the top of the page first. The message was opened without the PDF link.', true); open(reminderText(p, false)); return; }
    banner('Preparing the statement link…', false);

    fetch('/api/statement-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ party: p.name, by: roleBy() }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.j || !res.j.ok) throw new Error((res.j && res.j.error) || 'The link could not be made.');
        open(reminderText(p, false, res.j.url));
        banner('The message has a link to the statement PDF. The link works for ' + res.j.days + ' days. Press Send in WhatsApp. For the PDF as a file, install the extension 2.4 (/wa-extension.zip).', false);
      })
      .catch(function (err) { open(reminderText(p, false)); banner('The PDF link was not made, so the text has the three oldest bills. ' + err.message, true); });
  }

  /** The extension can attach the PDF from version 2.4. */
  function pdfCapable() {
    var v = String(S.extVersion || '0').split('.').map(Number);
    return !!S.ext && (v[0] > 2 || (v[0] === 2 && (v[1] || 0) >= 4));
  }

  /** Loads the statement PDF of a party as { name, data } (base64). */
  function loadPdf(name) {
    return fetch('/api/statement?party=' + encodeURIComponent(name)).then(function (r) {
      if (!r.ok) throw new Error('The statement of ' + name + ' could not be made.');
      var file = (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || 'statement.pdf';
      return r.arrayBuffer().then(function (buf) {
        var bytes = new Uint8Array(buf), bin = '';
        for (var i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        return { name: file, data: btoa(bin) };
      });
    });
  }

  /* ---------- WhatsApp numbers ---------- */
  function normPhone(raw) {
    var first = String(raw == null ? '' : raw).split(/[,;/\n]/)[0];
    var d = first.replace(/\D/g, '').replace(/^0+/, '');
    if (d.length === 10) d = '91' + d;
    return d.length >= 11 && d.length <= 15 ? d : '';
  }
  function showPhone(d) { return d.length === 12 && d.slice(0, 2) === '91' ? d.slice(2, 7) + ' ' + d.slice(7) : '+' + d; }

  /** Numbers of a party: the "Whatsapp" tab first (up to 10). If the party is not there, the Data tab. */
  function partyContacts(p) {
    var out = [], seen = {}, raw = S.wa[p.k];
    if (raw) raw.forEach(function (c) { var d = normPhone(c.num); if (d && !seen[d]) { seen[d] = 1; out.push({ name: c.name || '', d: d, num: c.num }); } });
    if (!out.length) phones(p).forEach(function (d) { if (!seen[d]) { seen[d] = 1; out.push({ name: '', d: d, num: showPhone(d) }); } });
    return out.slice(0, 10);
  }
  /** True when the "Whatsapp" tab has a valid number for the party (the Data columns S, T, U do not count). */
  function inWhatsappTab(p) { return (S.wa[p.k] || []).some(function (c) { return !!normPhone(c.num); }); }
  function partyNumbers(p) { return partyContacts(p).map(function (c) { return c.d; }); }

  /* An edit is kept for 3 minutes in this browser, because the sheet feed can be a few seconds late. */
  function waLocal() { try { return JSON.parse(sessionStorage.getItem('partyos.waLocal') || '{}'); } catch (e) { return {}; } }
  function applyWaLocal() {
    var m = waLocal(), now = Date.now(), keep = {};
    Object.keys(m).forEach(function (k) { if (now - m[k].t < 180000) { keep[k] = m[k]; S.wa[k] = m[k].c; } });
    try { sessionStorage.setItem('partyos.waLocal', JSON.stringify(keep)); } catch (e) { /* private mode */ }
  }
  function rememberWa(key, contacts) {
    var m = waLocal(); m[key] = { t: Date.now(), c: contacts };
    try { sessionStorage.setItem('partyos.waLocal', JSON.stringify(m)); } catch (e) { /* private mode */ }
  }
  function canRemind(p) { return p.overdue > 0 && partyNumbers(p).length > 0; }
  function canContact(p) { return canRemind(p) || canMail(p); }
  function waLink(phone, text) {
    return 'https://web.whatsapp.com/send?phone=' + phone + '&autosend=1&text=' + encodeURIComponent(text);
  }

  /* ---------- bulk sending with the Chrome extension ---------- */
  function toExt(message) {
    message.mis = 'wa-bridge'; message.app = APP;
    try { window.postMessage(message, '*'); } catch (ignore) {}
  }

  function sendQueue(items) {
    if (!items.length) return;
    if (!S.ext) {
      banner('The MIS WhatsApp extension (version 2.4) was not found in this browser. Download it, install it in Chrome, reload this page and try again: /wa-extension.zip', true);
      return;
    }
    var list = items.slice(0, MAX_BATCH);
    var names = []; list.forEach(function (it) { if (it.pdfParty && names.indexOf(it.pdfParty) === -1) names.push(it.pdfParty); });
    if (names.length) banner('Preparing ' + plural(names.length, 'statement') + '…', false);

    // Statement PDFs are made one party at a time (one PDF per party, shared by its numbers).
    var pdfs = {};
    names.reduce(function (chain, name) { return chain.then(function () { return loadPdf(name).then(function (f) { pdfs[name] = f; }); }); }, Promise.resolve())
      .then(function () {
        var out = list.map(function (it) { var c = { name: it.name, phone: it.phone, text: it.text }; if (it.pdfParty) c.pdf = pdfs[it.pdfParty]; return c; });
        // Open (or reuse) the WhatsApp Web tab. The panel there asks you to press "Start sending".
        window.open('https://web.whatsapp.com/', 'whatsapp_web');
        toExt({ type: 'queue', items: out });
        banner('Go to the WhatsApp tab and press "Start sending". ' + list.length + ' message(s) are ready' +
          (names.length ? ' with the statement PDF' : '') +
          (items.length > list.length ? ' (maximum ' + MAX_BATCH + ' per run; run again for the rest).' : '.'), false);
      })
      .catch(function (err) { banner('Nothing was queued. ' + err.message, true); });
  }

  function itemsFor(parties) {
    var out = [], pdf = pdfCapable();
    parties.forEach(function (part) {
      var p = findParty(part.k) || part;      // the full party, not only the bills in the age filter
      var text = reminderText(p, pdf), nums = partyNumbers(p);
      nums.forEach(function (d, i) {
        var it = { name: p.name + (nums.length > 1 ? ' (' + (i + 1) + ')' : ''), phone: d, text: text };
        if (pdf) it.pdfParty = p.name;
        out.push(it);
      });
    });
    return out;
  }

  function onRunState(run) {
    S.run = run;
    var box = $('runbar');
    if (!run || run.single) { box.hidden = true; return; }
    var total = run.items.length, sent = 0, failed = 0;
    run.items.forEach(function (it) { if (it.state === 'sent') sent++; else if (it.state === 'failed' || it.state === 'invalid') failed++; });
    var label = { pending: 'Waiting for "Start sending" in the WhatsApp tab', running: 'Sending', done: 'Finished', stopped: 'Stopped' }[run.status] || run.status;
    $('runText').textContent = label + ' – sent ' + sent + ' of ' + total + (failed ? ', failed ' + failed : '') + (run.note ? '. ' + run.note : '');
    $('runBar').style.width = Math.round((sent + failed) / Math.max(total, 1) * 100) + '%';
    $('runStop').hidden = !(run.status === 'running' || run.status === 'pending');
    box.hidden = false;
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.mis !== 'wa-ext') return;
    if (d.type === 'ready') { S.ext = true; S.extVersion = d.version; S.extChecked = true; toExt({ type: 'status' }); }
    else if (d.type === 'progress') onRunState(d.state);
    else if (d.type === 'error') banner(d.message, true);
  });

  /* ---------- selection (main page) ---------- */
  function selectedParties() {
    return S.parties.filter(function (p) { return S.sel[p.k] && canRemind(p); });
  }
  function selectedAny() { return S.parties.filter(function (p) { return S.sel[p.k] && canContact(p); }); }
  function selectedMail() { return S.parties.filter(function (p) { return S.sel[p.k] && canMail(p); }); }
  function updateSelBar() {
    var all = selectedAny(), parties = selectedParties(), mailParties = selectedMail();
    var numbers = parties.reduce(function (t, p) { return t + partyNumbers(p).length; }, 0);
    var mails = mailParties.reduce(function (t, p) { return t + partyEmails(p).length; }, 0);
    var bar = $('selbar');
    bar.hidden = all.length === 0;
    if (!all.length) return;
    $('selCount').textContent = plural(all.length, 'party').replace('partys', 'parties') + ' selected · ' + plural(numbers, 'number') + ' · ' + plural(mails, 'email');
    $('selHint').textContent = numbers > MAX_BATCH ? 'WhatsApp: maximum ' + MAX_BATCH + ' messages per run. The first ' + MAX_BATCH + ' are sent. Run again for the rest.' :
      (S.ext ? 'WhatsApp is sent one by one with a pause between messages.' : S.extChecked ? 'WhatsApp extension not found. Install version 2.4 to send in bulk.' : 'Checking the WhatsApp extension…') +
      (S.ext && !pdfCapable() ? ' Your extension is version ' + S.extVersion + '. Install version 2.4 to send the PDF too.' : '');
    $('selSend').hidden = !parties.length;
    $('selSend').textContent = 'WhatsApp selected (' + Math.min(numbers, MAX_BATCH) + ')';
    $('selMail').hidden = !mailParties.length;
    $('selMail').textContent = 'Email selected (' + mailParties.length + ')';
  }

  function buildWaRow(p) {
    var box = el('div', 'wa-box'), row = el('div', 'wa-row'), contacts = partyContacts(p);
    row.appendChild(el('span', 'wa-title', 'WhatsApp'));
    box.appendChild(row);
    var edit = el('button', 'btn small wa-edit', contacts.length ? 'Edit names and numbers' : 'Add number'); edit.type = 'button';
    edit.setAttribute('aria-expanded', 'false');
    var editor = null;
    edit.addEventListener('click', function () {
      if (editor) { editor.remove(); editor = null; edit.setAttribute('aria-expanded', 'false'); return; }
      editor = buildWaEditor(p, contacts, function () { if (editor) { editor.remove(); editor = null; } edit.setAttribute('aria-expanded', 'false'); });
      box.appendChild(editor); edit.setAttribute('aria-expanded', 'true');
      var first = editor.querySelector('input'); if (first) first.focus();
    });

    if (!contacts.length) row.appendChild(el('span', 'muted small', 'No WhatsApp number yet.'));
    else if (p.overdue <= 0) row.appendChild(el('span', 'muted small', 'No overdue bills, so no reminder.'));
    else {
      var text = reminderText(p, false);
      contacts.forEach(function (c, i) {
        var a = el('a', 'wa-chip'); a.href = waLink(c.d, text); a.target = 'whatsapp_web'; a.rel = 'noopener noreferrer';
        a.title = 'Send the reminder to ' + (c.name ? c.name + ' ' : '') + '+' + c.d;
        a.setAttribute('aria-label', 'WhatsApp ' + (c.name ? c.name + ', ' : 'number ' + (i + 1) + ': ') + showPhone(c.d));
        a.appendChild(el('b', '', String(i + 1)));
        if (c.name) a.appendChild(el('span', 'wa-name', c.name));
        a.appendChild(el('span', '', showPhone(c.d)));
        // With the extension (2.4) the click sends the short message and the PDF. Without it, the link sends the text only.
        a.addEventListener('click', function (e) {
          e.preventDefault();
          if (!pdfCapable()) { sendWithLink(p, c); return; }
          sendQueue(itemsFor([p]).filter(function (it) { return it.phone === c.d; }));
        });
        row.appendChild(a);
      });
      if (!pdfCapable()) {
        var warn = el('span', 'wa-warn');
        warn.appendChild(document.createTextNode((S.ext ? 'Your extension is version ' + S.extVersion + '. ' : 'No extension. ') + 'The message gets a link to the PDF. To send the PDF as a file: '));
        var dl = el('a', '', 'install extension 2.4'); dl.href = '/wa-extension.zip'; dl.download = 'wa-extension.zip';
        warn.appendChild(dl); row.appendChild(warn);
      }
      if (contacts.length > 1) {
        var all = el('button', 'btn wa-all', 'WhatsApp all (' + contacts.length + ')'); all.type = 'button';
        all.title = 'Send the reminder to all ' + contacts.length + ' numbers, one by one';
        all.addEventListener('click', function () { sendQueue(itemsFor([p])); });
        row.appendChild(all);
      }
    }
    row.appendChild(edit);
    if (S.waNote === p.k) { S.waNote = null; var ok = el('span', 'wa-saved', '✓ Saved in the sheet'); ok.setAttribute('role', 'status'); row.appendChild(ok); }
    return box;
  }

  /** Inline editor: a name and a number per line. Save writes the "Whatsapp" tab of the sheet. */
  function buildWaEditor(p, contacts, close) {
    var f = el('form', 'wa-editor'), list = el('div', 'wa-lines');
    var MAX = 10;
    f.setAttribute('aria-label', 'Edit WhatsApp names and numbers of ' + p.name);
    f.appendChild(el('div', 'wa-hint muted small', 'Name and number are saved in the "Whatsapp" tab of the sheet. All users see the change.'));
    f.appendChild(list);

    function addLine(name, num) {
      var line = el('div', 'wa-line');
      var n = el('input'); n.type = 'text'; n.maxLength = 60; n.placeholder = 'Name (for example: Rahul, owner)'; n.value = name || '';
      n.setAttribute('aria-label', 'Name'); n.autocomplete = 'off';
      var t = el('input'); t.type = 'tel'; t.maxLength = 30; t.placeholder = 'WhatsApp number'; t.value = num || '';
      t.setAttribute('aria-label', 'WhatsApp number'); t.inputMode = 'tel'; t.autocomplete = 'off';
      var x = el('button', 'btn icon wa-remove', '✕'); x.type = 'button'; x.title = 'Remove this number'; x.setAttribute('aria-label', 'Remove this number');
      x.addEventListener('click', function () { line.remove(); sync(); });
      line.appendChild(n); line.appendChild(t); line.appendChild(x); list.appendChild(line);
      sync();
      return n;
    }
    function sync() { add.disabled = list.children.length >= MAX; add.textContent = list.children.length >= MAX ? 'Maximum ' + MAX + ' numbers' : '+ Add number'; }

    var add = el('button', 'btn small', '+ Add number'); add.type = 'button';
    add.addEventListener('click', function () { addLine('', '').focus(); });
    var save = el('button', 'btn primary', 'Save'); save.type = 'submit';
    var cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', close);
    var msg = el('span', 'muted small'); msg.setAttribute('role', 'status');
    var actions = el('div', 'wa-actions'); [add, save, cancel, msg].forEach(function (n) { actions.appendChild(n); });
    f.appendChild(actions);

    (S.wa[p.k] && S.wa[p.k].length ? S.wa[p.k] : contacts.map(function (c) { return { name: c.name, num: c.num }; }))
      .forEach(function (c) { addLine(c.name, c.num); });
    if (!list.children.length) addLine('', '');

    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var rows = [].slice.call(list.children).map(function (line) {
        var i = line.querySelectorAll('input'); return { name: i[0].value.trim(), num: i[1].value.trim() };
      }).filter(function (c) { return c.name || c.num; });
      for (var i = 0; i < rows.length; i++) {
        if (!rows[i].num) { msg.textContent = 'Add a number for "' + rows[i].name + '".'; return; }
        if (!normPhone(rows[i].num)) { msg.textContent = 'Check the number "' + rows[i].num + '". Use 10 digits, or add the country code.'; return; }
      }
      save.disabled = true; msg.textContent = 'Saving…';
      fetch('/api/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ party: p.name, contacts: rows }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (!res.j || !res.j.ok) throw new Error((res.j && res.j.error) || 'Save failed.');
          S.wa[p.k] = res.j.item.c; rememberWa(p.k, res.j.item.c);
          S.waNote = p.k; compute(); renderTable(); var np = findParty(p.k); if (np) renderDrawer(np);
        })
        .catch(function (err) { save.disabled = false; msg.textContent = 'Not saved: ' + err.message; });
    });
    return f;
  }

  /* ---------- email ---------- */
  var MAX_MAIL = 100;                    // one run; the Google account also has a daily limit

  /** The email draft of a party. The same facts as the WhatsApp message: oldest bill first, at most 15 bills. */
  var ATTACH_LINE = 'The outstanding statement (PDF) is attached.';
  function emailDraft(part, extra) {
    var p = findParty(part.k) || part;
    var bills = p.bills.filter(function (b) { return b.overdue; }).sort(function (a, b) { return b.n - a.n; });
    var shown = bills.slice(0, 15), hidden = bills.slice(15);
    var total = bills.reduce(function (t, b) { return t + b.bal; }, 0);
    var lines = ['Dear Sir / Madam,', '', 'This is a reminder about overdue payments on the account of ' + p.name + '.', '', 'Overdue bills (' + bills.length + '):'];
    shown.forEach(function (b, i) {
      lines.push((i + 1) + '. Bill ' + b.d + ' | Date ' + showDate(b.dt) + ' | Due ' + showDate(b.du) + ' | ' + b.n + ' days | Rs. ' + inr2.format(b.bal));
    });
    if (hidden.length) lines.push('...and ' + hidden.length + ' more bill(s): Rs. ' + inr2.format(hidden.reduce(function (t, b) { return t + b.bal; }, 0)));
    lines.push('', 'Total overdue: Rs. ' + inr2.format(total), '(as on ' + showDate(todayIso()) + ')', '');
    if (p.red) lines.push('Some of these bills are long overdue. Please treat this as urgent. We may hold further supply if we do not receive the payment.', '');
    if (extra) lines.push(extra, '');
    lines.push(ATTACH_LINE, '', 'Please pay at the earliest and send us the payment details (UTR / cheque no.).',
      'If you already paid, please ignore this email and send us the details, so we can update your account.', '', 'Thank you,', SIGNATURE);
    return { subject: 'Payment reminder: ' + p.name + ' - overdue Rs. ' + inr2.format(total), body: lines.join('\n') };
  }

  /** Panel row: the email addresses of the party (columns V and W) and the button that opens the email window. */
  function buildMailRow(p) {
    var row = el('div', 'contact mail-row'), list = partyEmails(p);
    row.appendChild(el('span', 'wa-title', 'Email'));
    if (!list.length) { row.appendChild(el('span', 'muted small', 'No email address in the sheet.')); return row; }
    list.slice(0, 4).forEach(function (e) { var a = el('a', '', e); a.href = 'mailto:' + e; row.appendChild(a); });
    var btn = el('button', 'btn small mail-btn', p.overdue > 0 ? 'Write reminder email' : 'Write email'); btn.type = 'button';
    btn.addEventListener('click', function () { openMailDialog([p]); });
    row.appendChild(btn);
    return row;
  }

  /** Panel row: the outstanding statement of the party as a PDF (made from the Data tab when you click). */
  function buildStatementRow(p) {
    var row = el('div', 'contact'), a = el('a', 'btn small', 'Open statement (PDF)');
    row.appendChild(el('span', 'wa-title', 'Statement'));
    a.href = '/statement.html?party=' + encodeURIComponent(p.name); a.target = '_blank';
    a.title = 'The outstanding report of ' + p.name + ' as a PDF';
    row.appendChild(a);
    return row;
  }

  function mailLinks(to, d) {
    var q = 'to=' + encodeURIComponent(to) + '&su=' + encodeURIComponent(d.subject) + '&body=' + encodeURIComponent(d.body);
    return { gmail: 'https://mail.google.com/mail/?view=cm&fs=1&' + q, app: 'mailto:' + encodeURIComponent(to) + '?subject=' + encodeURIComponent(d.subject) + '&body=' + encodeURIComponent(d.body) };
  }

  /** One window for one party (edit and send) or many parties (preview, send one by one). */
  function openMailDialog(list) {
    if (!list.length) return;
    var bulk = list.length > 1, dlg = $('mailDlg'), box = $('mailBox'), stop = false, running = false, remaining = null;
    box.textContent = '';
    box.appendChild(el('h2', '', bulk ? 'Email ' + plural(list.length, 'party').replace('partys', 'parties') : 'Email: ' + list[0].name));
    var info = el('p', 'muted small'); box.appendChild(info);
    var f = el('form', 'mail-form'); box.appendChild(f);
    var to, subject, text, extra, attach = { checked: true };

    function field(label, node) { var l = el('label', '', label); l.appendChild(node); f.appendChild(l); return node; }
    if (!bulk) {
      var d0 = emailDraft(list[0]);
      to = field('To', el('input')); to.type = 'text'; to.value = partyEmails(list[0]).join(', ');
      subject = field('Subject', el('input')); subject.type = 'text'; subject.maxLength = 200; subject.value = d0.subject;
      text = field('Message', el('textarea')); text.rows = 16; text.maxLength = 8000; text.value = d0.body;
      var pl = el('label', 'check'); attach = el('input'); attach.type = 'checkbox'; attach.checked = true;
      pl.appendChild(attach); pl.appendChild(document.createTextNode(' Attach the statement PDF')); f.appendChild(pl);
      // The sentence "The outstanding statement (PDF) is attached." follows the box.
      attach.addEventListener('change', function () {
        var has = text.value.indexOf(ATTACH_LINE) !== -1;
        if (attach.checked && !has) text.value = text.value.replace(/\n(Please pay at the earliest)/, '\n' + ATTACH_LINE + '\n\n$1');
        if (!attach.checked && has) text.value = text.value.replace(ATTACH_LINE + '\n\n', '').replace(ATTACH_LINE, '');
        text.dispatchEvent(new Event('input'));
      });
    } else {
      extra = field('Extra line for every email (optional)', el('textarea')); extra.rows = 2; extra.maxLength = 500;
      extra.placeholder = 'Example: Please contact us if you need a statement.';
      var prev = field('Preview: first party', el('textarea')); prev.rows = 12; prev.readOnly = true;
      var showPrev = function () { var d = emailDraft(list[0], extra.value.trim()); prev.value = 'To: ' + partyEmails(list[0]).join(', ') + '\nSubject: ' + d.subject + '\n\n' + d.body; };
      extra.addEventListener('input', showPrev); showPrev();
    }

    var status = el('div', 'mail-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); f.appendChild(status);
    var acts = el('div', 'mail-actions'); f.appendChild(acts);
    var send = el('button', 'btn primary', bulk ? 'Send ' + Math.min(list.length, MAX_MAIL) + ' emails' : 'Send now'); send.type = 'submit';
    var cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button';
    acts.appendChild(send);
    if (!bulk) {
      var g = el('a', 'btn', 'Open in Gmail'); g.target = '_blank'; g.rel = 'noopener noreferrer';
      var m = el('a', 'btn', 'Open in mail app');
      var refresh = function () { var l = mailLinks(to.value.trim(), { subject: subject.value, body: text.value }); g.href = l.gmail; m.href = l.app; };
      [to, subject, text].forEach(function (n) { n.addEventListener('input', refresh); }); refresh();
      acts.appendChild(g); acts.appendChild(m);
    }
    acts.appendChild(cancel);
    var fail = el('ul', 'mail-fail'); f.appendChild(fail);

    function finish() { dlg.close(); }
    cancel.addEventListener('click', function () { if (running) { stop = true; status.textContent = 'Stopping after the current email…'; } else finish(); });
    dlg.onclose = function () { stop = true; };

    // Quota: how many emails the Google account can still send today.
    info.textContent = 'Checking the mail limit…'; send.disabled = true;
    var okRole = !!roleBy();
    fetch('/api/email').then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) throw new Error(j.error || 'Email sending is not ready.');
      remaining = j.remaining;
      info.textContent = 'Each email has the statement PDF attached. Sent from the company Google account. Emails left today: ' + remaining + '.' + (bulk && list.length > Math.min(MAX_MAIL, remaining) ? ' Only the first ' + Math.min(MAX_MAIL, remaining) + ' are sent in this run.' : '');
      send.disabled = !okRole || remaining < 1;
      if (!okRole) status.textContent = 'Choose your role at the top of the page first.';
    }).catch(function (err) { info.textContent = 'Send now is not available: ' + err.message + (bulk ? '' : ' You can still open the draft in Gmail.'); });

    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (running) return;
      var jobs = bulk
        ? list.slice(0, Math.min(MAX_MAIL, remaining || 0)).map(function (p) { var d = emailDraft(p, extra.value.trim()); return { party: p.name, to: partyEmails(p), subject: d.subject, body: d.body, attach: true }; })
        : [{ party: list[0].name, to: to.value.split(/[,;\s]+/).filter(Boolean), subject: subject.value.trim(), body: text.value.trim(), attach: attach.checked }];
      if (!jobs.length) return;
      if (bulk && !confirm('Send ' + jobs.length + ' emails now? You cannot take them back.')) return;
      running = true; stop = false; send.disabled = true; fail.textContent = ''; cancel.textContent = 'Stop';
      var done = 0, failed = 0;
      var next = function (i) {
        if (i >= jobs.length || stop) {
          running = false; cancel.textContent = 'Close';
          status.textContent = (stop && i < jobs.length ? 'Stopped. ' : 'Finished. ') + done + ' sent' + (failed ? ', ' + failed + ' failed' : '') + '.';
          return;
        }
        status.textContent = 'Sending ' + (i + 1) + ' of ' + jobs.length + '…';
        fetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ by: roleBy() }, jobs[i])) })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (res) {
            if (!res.j || !res.j.ok) throw new Error((res.j && res.j.error) || 'Send failed.');
            done++; if (res.j.remaining != null) remaining = res.j.remaining;
          })
          .catch(function (err) { failed++; fail.appendChild(el('li', '', jobs[i].party + ': ' + err.message)); if (/old version|daily mail limit/i.test(err.message)) stop = true; })
          .then(function () { setTimeout(function () { next(i + 1); }, 400); });      // a short pause between emails
      };
      next(0);
    });

    dlg.showModal();
  }

  function buildForm(p, kind) {
    var acc = kind === 'accounts';
    var f = el('form', 'form');
    f.innerHTML =
      '<div class="row">' +
      '<label>For<select class="fTarget"><option value="">Whole account</option></select></label>' +
      '<label>Status<select class="fStatus"></select></label>' +
      '<label>Follow-up date<input type="date" class="fDate"></label>' +
      (acc ? '' : '<label>Send to accounts<select class="fAssign"><option value="">No one</option></select></label>') +
      '</div>' +
      '<label>Remark<textarea class="fText" maxlength="1000" required placeholder="' + (acc ? 'Example: Checked. Receipt is in the bank. Posted today.' : 'Example: Called Rahul. He will pay Rs. 50,000 on Friday.') + '"></textarea></label>' +
      '<div><button class="btn primary fSave" type="submit">Save ' + (acc ? 'accounts' : 'sales') + ' remark</button> <span class="muted small fMsg" role="status"></span></div>' +
      '<div class="muted small">Saved as ' + roleBy() + '.</div>';
    var sel = f.querySelector('.fTarget');
    p.bills.forEach(function (b) { var o = document.createElement('option'); o.value = b.d; o.textContent = 'Bill ' + b.d; sel.appendChild(o); });
    var st = f.querySelector('.fStatus');
    STATUSES.forEach(function (x) { var o = document.createElement('option'); o.textContent = x; st.appendChild(o); });
    if (!acc) { var as = f.querySelector('.fAssign'); ACCOUNTS_TEAM.forEach(function (n) { var o = document.createElement('option'); o.value = n; o.textContent = n; as.appendChild(o); }); }
    // The follow-up date starts as today (India time). The user can change it or clear it.
    f.querySelector('.fDate').value = new Date(todayNum() * DAY).toISOString().slice(0, 10);
    f.addEventListener('submit', function (e) { e.preventDefault(); saveRemark(p, f, kind); });
    return f;
  }

  function saveRemark(p, f, kind) {
    var text = f.querySelector('.fText').value.trim();
    var msg = f.querySelector('.fMsg'), btn = f.querySelector('.fSave');
    if (!text) { msg.textContent = 'Write a remark first.'; return; }
    if (!roleBy()) { msg.textContent = 'Choose your role at the top of the page first.'; return; }
    var as = f.querySelector('.fAssign');
    var payload = {
      kind: kind, account: p.name, doc: f.querySelector('.fTarget').value, status: f.querySelector('.fStatus').value,
      followup: f.querySelector('.fDate').value, remark: text, by: roleBy(), assign: as ? as.value : ''
    };
    btn.disabled = true; msg.textContent = 'Saving…';
    var target = function () { return kind === 'accounts' ? S.acc : S.remarks; };

    fetch('/api/remarks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (res.j && res.j.ok) {
          var it = res.j.item;
          target().push({ time: it.time || istStamp(), id: it.id, key: it.key, account: it.account, doc: it.doc, kind: kind,
            status: it.status, remark: it.remark, followup: it.followup, by: it.by, assign: it.assign || '' });
          afterSave(p);
        } else if (res.j && res.j.configured === false) {
          // Not connected: keep the remark in this browser only.
          var local = loadLocal();
          var item = { time: istStamp(), id: 'local-' + Date.now(), key: keyOf(payload.account, payload.doc), account: payload.account, kind: kind,
            doc: payload.doc, status: payload.status, remark: payload.remark, followup: payload.followup, by: payload.by, assign: payload.assign, local: true };
          local.push(item); localStorage.setItem('partyos.local', JSON.stringify(local));
          target().push(item); target().sort(byTime);
          afterSave(p);
          banner('Remarks are saved only in this browser. Connect the Apps Script web app to save them in the sheet (README, step 2).', false);
        } else {
          throw new Error((res.j && res.j.error) || 'Save failed.');
        }
      })
      .catch(function (err) { btn.disabled = false; msg.textContent = 'Not saved: ' + err.message; });
  }
  function afterSave(p) { compute(); renderKpis(); renderTable(); renderCharts(); refreshAlertList(); var np = findParty(p.k); if (np) renderDrawer(np); }
  function byTime(a, b) { return a.time < b.time ? -1 : a.time > b.time ? 1 : 0; }
  function loadLocal() { try { return JSON.parse(localStorage.getItem('partyos.local') || '[]'); } catch (e) { return []; } }

  /* ---------- export ---------- */
  function exportCsv() {
    var head = ['Party', 'Agent', 'City', 'State', 'Overdue', 'Net balance', 'Overdue bills', 'Oldest days (sheet Days column)', 'Sales latest status', 'Sales latest remark', 'Sales follow-up', 'Accounts latest remark', 'Accounts by'];
    var lines = [head];
    S.parties.forEach(function (p) {
      lines.push([p.name, p.agent, p.city, p.state, Math.round(p.overdue), Math.round(p.bal), p.odCount, p.maxOd,
        p.remark ? p.remark.status : '', p.remark ? p.remark.remark : '', p.remark ? p.remark.followup : '',
        p.accRemark ? p.accRemark.remark : '', p.accRemark ? p.accRemark.by : '']);
    });
    var csv = lines.map(function (r) {
      return r.map(function (v) {
        var s = String(v == null ? '' : v);
        if (/^[=+\-@\t\r]/.test(s) && isNaN(Number(s))) s = "'" + s;       // stop formulas in Excel
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'party-outstanding-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  /* ---------- filters ---------- */
  function fillSelect(id, values, current, all) {
    var s = $(id); s.textContent = '';
    var o = document.createElement('option'); o.value = ''; o.textContent = all; s.appendChild(o);
    values.forEach(function (v) { var x = document.createElement('option'); x.value = v; x.textContent = v; s.appendChild(x); });
    s.value = values.indexOf(current) !== -1 ? current : '';
  }
  function uniq(rows, f) {
    var m = {}; rows.forEach(function (r) { var v = f(r); if (v) m[v] = 1; });
    return Object.keys(m).sort(function (a, b) { return a.localeCompare(b); });
  }
  function fillFilters() {
    var seg = segmentRows();
    fillSelect('fAgent', uniq(seg, function (r) { return r.ag || '(No agent)'; }), S.agent, 'All agents');
    fillSelect('fState', uniq(seg, function (r) { return r.st; }), S.state, 'All states');
    fillSelect('fCity', uniq(seg.filter(function (r) { return !S.state || r.st === S.state; }), function (r) { return r.ci; }), S.city, 'All cities');
    S.agent = $('fAgent').value; S.state = $('fState').value; S.city = $('fCity').value;
    fillSelect('fDoc', uniq(seg, function (r) { return r.t; }), S.f.doc, 'All types'); S.f.doc = $('fDoc').value;
    var usedB = {}; S.rows.forEach(function (r) { if (r.bal > 0) usedB[r.bucket] = 1; });
    var ag = $('fAge'); ag.textContent = '';
    ag.appendChild(new Option('All ages', ''));
    BUCKETS.forEach(function (b) { if (usedB[b.id]) ag.appendChild(new Option(b.label, b.id)); });
    ag.value = S.bucket;
    var rs = $('fRstat'); rs.textContent = '';
    rs.appendChild(new Option('Any', '')); rs.appendChild(new Option('No remark yet', '__none'));
    STATUSES.forEach(function (x) { rs.appendChild(new Option(x, x)); });
    rs.value = S.f.rstat;
  }

  /** Put every control back to the state that S holds. */
  function syncControls() {
    $('q').value = S.q; $('fOverdue').checked = S.overdueOnly; $('fWa').checked = S.noWa; $('fMail').checked = S.noMail; $('fNoAgent').checked = S.noAgent;
    $('fAge').value = S.bucket;
    $('fDaysMin').value = S.f.dMin; $('fDaysMax').value = S.f.dMax; $('fDueFrom').value = S.f.dueFrom; $('fDueTo').value = S.f.dueTo;
    $('fMinOd').value = S.f.minOd; $('fRact').value = S.f.ract; $('fAcc').value = S.f.acc; $('fRef').value = S.f.ref;
  }
  function resetFilters() {
    S.q = ''; S.agent = ''; S.state = ''; S.city = ''; S.bucket = ''; S.card = ''; S.savedOverdueOnly = null;
    S.overdueOnly = defaultOverdueOnly(); S.followOnly = false; S.noWa = false; S.noMail = false; S.noAgent = false; S.page = 0;
    S.f = { doc: '', ref: '', dMin: '', dMax: '', dueFrom: '', dueTo: '', minOd: '', rstat: '', ract: '', acc: '' };
    fillFilters(); syncControls(); update();
  }

  /* ---------- main ---------- */
  function banner(text, isError) {
    var b = $('banner');
    b.hidden = !text; b.textContent = text || ''; b.className = 'banner' + (isError ? ' error' : '');
  }

  var CARD_LABELS = { overdue: 'Overdue bills', notdue: 'Not yet due', credit: 'Credits on account' };
  var CARD_TESTS = {
    overdue: function (r) { return r.overdue; },
    notdue: function (r) { return r.bal > 0 && !r.overdue; },
    credit: function (r) { return r.credit; }
  };

  /** Some filters need bills that are not overdue. Then "Overdue only" is off, and it comes back after. */
  function syncOverdueOnly() {
    var needAll = S.bucket === 'notdue' || S.card === 'notdue' || S.card === 'credit';
    if (needAll && S.savedOverdueOnly == null) { S.savedOverdueOnly = S.overdueOnly; S.overdueOnly = false; }
    else if (!needAll && S.savedOverdueOnly != null) { S.overdueOnly = S.savedOverdueOnly; S.savedOverdueOnly = null; }
    $('fOverdue').checked = S.overdueOnly;
  }

  function clickCard(id, wasOn) {
    S.page = 0;
    if (id === 'follow') { S.followOnly = !wasOn; }
    else if (id === 'total' || id === 'net') { S.card = ''; }
    else S.card = wasOn ? '' : id;
    syncOverdueOnly();
    update();
  }

  /** Age filter. It changes the KPI cards, the charts and the party list together. */
  function setBucket(id) {
    S.bucket = id; S.page = 0;
    syncOverdueOnly();
    update();
  }

  function renderScope() {
    var box = $('scope'), parts = [];
    if (S.bucket) parts.push('Age: ' + BUCKETS.filter(function (b) { return b.id === S.bucket; })[0].label);
    if (S.card) parts.push('Card: ' + CARD_LABELS[S.card]);
    if (S.agent) parts.push('Agent: ' + S.agent);
    if (S.state) parts.push('State: ' + S.state);
    if (S.city) parts.push('City: ' + S.city);
    var f = S.f;
    if (f.doc) parts.push('Type: ' + f.doc);
    if (f.ref) parts.push('Ref: ' + (f.ref === 'OTHER' ? 'Other' : 'TD / DIS'));
    if (f.dMin !== '' || f.dMax !== '') parts.push('Days: ' + (f.dMin !== '' ? f.dMin : '0') + '–' + (f.dMax !== '' ? f.dMax : 'any'));
    if (f.dueFrom || f.dueTo) parts.push('Due: ' + (f.dueFrom || '…') + ' to ' + (f.dueTo || '…'));
    if (f.minOd !== '') parts.push('Overdue ≥ ₹' + f.minOd);
    if (f.rstat) parts.push('Remark: ' + (f.rstat === '__none' ? 'none yet' : f.rstat));
    if (f.acc) parts.push('Accounts: ' + ({ any: 'waiting (all)', answered: 'sent and answered', hasacc: 'remark added', accToday: 'remark added today', noacc: 'no remark yet' }[f.acc] || 'waiting for ' + f.acc));
    if (f.ract) parts.push('Sales: ' + { none: 'no remark yet', today: 'remark added today', notoday: 'no remark today', due: 'follow-up due', later: 'follow-up in the future', nodate: 'remark without follow-up date' }[f.ract]);
    if (S.followOnly) parts.push('Follow-up due');
    if (S.noMail) parts.push('No email address');
    if (S.noAgent) parts.push('No agent');
    if (S.noWa) parts.push('No number in the Whatsapp tab');
    $('fAge').value = S.bucket;
    box.hidden = parts.length === 0;
    box.textContent = '';
    if (!parts.length) return;
    box.appendChild(el('span', '', 'Showing only → ' + parts.join(' · ')));
    var b = el('button', 'btn mini', 'Show all'); b.type = 'button';
    b.addEventListener('click', resetFilters);
    box.appendChild(b);
  }

  /** Keep the bell list current after a remark is saved, edited or deleted. */
  function refreshAlertList() {
    if (!S.alerts || !S.rows.length) return;
    var all = redParties();
    S.alerts.list = all.filter(function (p) { return !p.done; });
    S.alerts.doneCount = all.length - S.alerts.list.length;
    var keep = {}; S.alerts.list.forEach(function (p) { if (S.alerts.fresh[p.k]) keep[p.k] = 1; });
    S.alerts.fresh = keep;
    renderBell();
  }

  function update() { compute(); renderScope(); renderKpis(); renderCharts(); renderTable(); refreshAlertList(); }

  function load(force) {
    $('updated').textContent = 'Loading data…';
    var url = '/api/data' + (force ? '?t=' + Date.now() : '');
    return Promise.all([
      fetch(url).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Cannot load data.'); return j; }); }),
      fetch('/api/remarks' + (force ? '?t=' + Date.now() : '')).then(function (r) { return r.json(); }).catch(function () { return { items: [], configured: false, failed: true }; }),
      fetch('/api/whatsapp' + (force ? '?t=' + Date.now() : '')).then(function (r) { return r.json(); }).catch(function () { return { items: [] }; })
    ]).then(function (res) {
      S.wa = {};
      (res[2].items || []).forEach(function (it) {
        S.wa[String(it.n).replace(/\s+/g, ' ').trim().toUpperCase()] = it.c || (it.p || []).map(function (n) { return { name: '', num: n }; });
      });
      S.waConfigured = res[2].configured !== false;
      applyWaLocal();                                              // keep a fresh edit visible while the sheet catches up
      S.rows = res[0].rows; S.fetchedAt = res[0].fetchedAt;
      prepare(S.rows);
      var server = (res[1].items || []);
      S.configured = res[1].configured !== false;
      var ids = {}; server.forEach(function (r) { ids[r.id] = 1; });
      var loc = loadLocal().filter(function (r) { return !ids[r.id]; });
      S.remarks = server.map(function (r) { r.kind = 'sales'; return r; }).concat(loc.filter(function (r) { return r.kind !== 'accounts'; })).sort(byTime);
      S.acc = (res[1].accounts || []).map(function (r) { r.kind = 'accounts'; return r; }).concat(loc.filter(function (r) { return r.kind === 'accounts'; })).sort(byTime);
      if (res[1].failed || res[1].error) banner('Remarks could not be read: ' + (res[1].error || 'check the sheet sharing.'), true);
      else if (!S.configured) banner('Remark saving is not connected to the sheet yet. Remarks stay in this browser only. See README step 2.', false);
      else banner('');
      $('updated').textContent = S.rows.length + ' bills · updated ' + new Date(S.fetchedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) + ' · as on ' + showDate(new Date(S.today * DAY).toISOString().slice(0, 10));
      fillFilters(); update();
      if (S.open) { var p = findParty(S.open); if (p) renderDrawer(p); }
      checkAlerts();
      if (!S.pushTried) { S.pushTried = true; subscribePush(false); }
      if (S.pendingAlert !== undefined) { var pk = S.pendingAlert; S.pendingAlert = undefined; showAlert(pk); }
    }).catch(function (e) {
      $('updated').textContent = 'Could not load data.';
      banner(e.message || String(e), true);
    });
  }

  function bind() {
    $('segment').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-seg]'); if (!b) return;
      S.seg = b.dataset.seg; S.page = 0;
      Array.prototype.forEach.call($('segment').children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
      fillFilters(); update();
    });
    $('mode').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]'); if (!b) return;
      S.mode = b.dataset.mode; S.page = 0;
      Array.prototype.forEach.call($('mode').children, function (x) { x.setAttribute('aria-checked', x === b ? 'true' : 'false'); });
      compute(); renderTable();
    });
    // A page left open over midnight: when the date changes, load the new day.
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && S.rows.length && todayNum() !== S.today) { prepare(S.rows); update(); }
    });
    var t; $('q').addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { S.q = $('q').value; S.page = 0; compute(); renderTable(); }, 150); });
    $('fAgent').addEventListener('change', function () { S.agent = this.value; S.page = 0; update(); });
    $('fState').addEventListener('change', function () { S.state = this.value; S.city = ''; S.page = 0; fillFilters(); update(); });
    $('fCity').addEventListener('change', function () { S.city = this.value; S.page = 0; update(); });
    $('fOverdue').addEventListener('change', function () { S.overdueOnly = this.checked; S.page = 0; compute(); renderTable(); });
    $('fMail').addEventListener('change', function () { S.noMail = this.checked; S.page = 0; update(); });
    $('zipBtn').addEventListener('click', downloadZip);
    $('agentBtn').addEventListener('click', downloadAgents);
    $('fNoAgent').addEventListener('change', function () { S.noAgent = this.checked; S.page = 0; update(); });
    $('clear').addEventListener('click', resetFilters);
    $('fWa').addEventListener('change', function () { S.noWa = this.checked; S.page = 0; update(); });
    $('fAge').addEventListener('change', function () { setBucket(this.value); });
    var bindF = function (id, key, ev) {
      $(id).addEventListener(ev || 'change', function () { S.f[key] = this.value; S.page = 0; update(); });
    };
    bindF('fDoc', 'doc'); bindF('fRef', 'ref'); bindF('fDaysMin', 'dMin', 'input'); bindF('fDaysMax', 'dMax', 'input');
    bindF('fDueFrom', 'dueFrom'); bindF('fDueTo', 'dueTo'); bindF('fMinOd', 'minOd', 'input'); bindF('fRstat', 'rstat'); bindF('fRact', 'ract'); bindF('fAcc', 'acc');
    var roleSel = $('role'); roleSel.value = S.role; if (roleSel.value !== S.role) S.role = '';
    roleSel.classList.toggle('unset', !S.role);
    setMode(defaultMode());
    S.overdueOnly = defaultOverdueOnly(); $('fOverdue').checked = S.overdueOnly;
    roleSel.addEventListener('change', function () {
      S.role = this.value; localStorage.setItem('partyos.role', S.role); this.classList.toggle('unset', !S.role);
      S.editId = null; setMode(defaultMode());
      S.savedOverdueOnly = null; S.card = ''; S.bucket = '';                           // the default view of the role starts clean
      S.overdueOnly = defaultOverdueOnly(); $('fOverdue').checked = S.overdueOnly;
      // The bell, the corner popups and the desktop popups follow the role.
      try { localStorage.removeItem(ALERT_KEY); } catch (err) { /* storage blocked */ }
      checkAlerts();
      if (desktopOk() && !pushOff()) subscribePush(false);
      var op = S.open && findParty(S.open); if (op) renderDrawer(op);
      update();
    });
    // Filters: on a phone the panel is a full-screen sheet, so it is visible wherever the page is scrolled.
    var setSheet = function (open) {
      $('side').classList.toggle('open', open);
      $('filtersToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
      document.body.classList.toggle('sheet-open', open && window.innerWidth <= 1000);
      if (open) $('side').scrollTop = 0;
    };
    $('filtersToggle').addEventListener('click', function () { setSheet(!$('side').classList.contains('open')); });
    $('fabFilters').addEventListener('click', function () { setSheet(true); });
    $('sideClose').addEventListener('click', function () { setSheet(false); });
    $('sideDone').addEventListener('click', function () { setSheet(false); window.scrollTo({ top: $('parties').offsetTop - 8, behavior: 'smooth' }); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('side').classList.contains('open') && window.innerWidth <= 1000) setSheet(false); });
    window.addEventListener('resize', function () { if (window.innerWidth > 1000) document.body.classList.remove('sheet-open'); });
    $('mSort').addEventListener('change', function () {
      var k = this.value; S.sort = { key: k, dir: (k === 'name' || k === 'follow') ? 1 : -1 }; S.page = 0; compute(); renderTable();
    });
    $('export').addEventListener('click', exportCsv);
    $('selSend').addEventListener('click', function () { sendQueue(itemsFor(selectedParties())); });
    $('selClear').addEventListener('click', function () { S.sel = {}; renderTable(); });
    $('selMail').addEventListener('click', function () { openMailDialog(selectedMail()); });
    $('runStop').addEventListener('click', function () { toExt({ type: 'stop' }); });
    $('refresh').addEventListener('click', function () { load(true); });
    $('prev').addEventListener('click', function () { S.page--; renderTable(); $('parties').scrollIntoView(); });
    $('next').addEventListener('click', function () { S.page++; renderTable(); $('parties').scrollIntoView(); });
    $('dClose').addEventListener('click', closeParty);
    $('scrim').addEventListener('click', closeParty);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('drawer').hidden) closeParty();
      if (e.key === 'Tab' && !$('drawer').hidden) {                      // keep focus inside the drawer
        var f = $('drawer').querySelectorAll('button, a[href], input, select, textarea');
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    $('theme').addEventListener('click', function () {
      var cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      var next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next; localStorage.setItem('partyos.theme', next);
    });
  }


  /* ---------- red-days alerts: bell panel, toasts, desktop notifications, install ---------- */
  var ALERT_KEY = 'partyos.alerts', CHECK_EVERY = 15 * 60 * 1000;
  var swReg = null, installEvent = null;

  function isAccountsRole() { return ACCOUNTS_TEAM.indexOf(S.role) !== -1; }

  /**
   * The list for the bell and the popups.
   * Sales and Admin: parties with red days (TD / DIS 30+ days, other 60+ days) or a follow-up due.
   * An accounts person: only the parties that sales sent to that person and that are still waiting.
   */
  function redParties() {
    var parties = buildParties(S.rows);
    if (isAccountsRole()) {
      return parties.map(function (p) {
        var w = requestsOf(p.k).filter(function (x) { return x.waiting && x.assign === S.role; });
        if (!w.length) return null;
        return { k: p.k, name: p.name, count: w.length, days: p.maxOd, amount: p.overdue, done: false, asked: w[0].req.by, text: w[0].req.remark, accounts: true };
      }).filter(Boolean).sort(function (a, b) { return b.days - a.days; });
    }
    return parties.map(function (p) {
      var fu = p.overdue > 0 && followDue(S.latest && S.latest.byParty[p.k]);
      if (!p.red && !fu) return null;
      var reds = p.bills.filter(function (b) { return b.red; });
      return {
        k: p.k, name: p.name, count: reds.length, fu: fu,
        days: reds.length ? reds.reduce(function (m, b) { return Math.max(m, b.n || 0); }, 0) : p.maxOd,
        amount: reds.length ? reds.reduce(function (t, b) { return t + b.bal; }, 0) : p.overdue,
        done: !!(S.latest && S.latest.done[p.k])          // a remark was added today
      };
    }).filter(Boolean).sort(function (a, b) { return b.days - a.days; });
  }
  function readAlertState() { try { return JSON.parse(localStorage.getItem(ALERT_KEY)) || null; } catch (e) { return null; } }
  function writeAlertState(v) { try { localStorage.setItem(ALERT_KEY, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }

  function toast(title, body, key) {
    var box = $('toasts'), t = el('div', 'toast');
    t.setAttribute('role', 'status');
    var x = el('button', 'toast-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close notification');
    var main = el('button', 'toast-main'); main.type = 'button';
    main.appendChild(el('strong', '', title)); main.appendChild(el('span', '', body));
    var done = function () { if (t.parentNode) t.parentNode.removeChild(t); };
    x.addEventListener('click', done);
    main.addEventListener('click', function () { done(); showAlert(key); });
    t.appendChild(main); t.appendChild(x);
    box.appendChild(t);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(done, 12000);
  }

  function desktopOk() { return 'Notification' in window && Notification.permission === 'granted'; }
  function desktopNotify(title, body, key, tag) {
    if (!desktopOk()) return;
    var opt = { body: body, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', tag: tag, renotify: true, data: { key: key || '' } };
    if (swReg && swReg.showNotification) swReg.showNotification(title, opt).catch(function () { });
    else { try { var n = new Notification(title, opt); n.onclick = function () { window.focus(); showAlert(key); n.close(); }; } catch (e) { /* not allowed here */ } }
  }
  // In the page: a pop-up in the corner only. The desktop notification comes from the server at 10:00 and 16:00.
  function announce(title, body, key) { toast(title, body, key); }

  function names(list, n) {
    var t = list.slice(0, n).map(function (p) { return p.name + ' (' + p.days + ' d)'; }).join(', ');
    return t + (list.length > n ? ' and ' + (list.length - n) + ' more' : '');
  }

  /** Runs after each data load. It finds the parties that are red now and tells the user about new ones. */
  function checkAlerts() {
    var all = redParties(), store = readAlertState(), today = todayIso();
    // New red parties are found among all red parties. The list and the messages show only parties without a remark today.
    var cur = all.filter(function (p) { return !p.done; });
    var curKeys = {}; all.forEach(function (p) { curKeys[p.k] = 1; });
    var prev = store && store.keys ? store.keys : null;
    var added = prev ? cur.filter(function (p) { return !prev[p.k]; }) : [];
    var fresh = {};
    ((store && store.fresh) || []).forEach(function (k) { if (curKeys[k]) fresh[k] = 1; });
    added.forEach(function (p) { fresh[p.k] = 1; });

    if (cur.length && (!store || store.summary !== today)) {
      announce(isAccountsRole() ? plural(cur.length, 'party').replace('partys', 'parties') + ' wait for your check' : 'Follow-up: ' + plural(cur.length, 'party').replace('partys', 'parties'),
        isAccountsRole() ? names(cur, 3) + '.' : 'Overdue: ' + compact(cur.reduce(function (t, p) { return t + p.amount; }, 0)) + '. Oldest: ' + names(cur, 3) + '.',
        cur[0].k, 'red-summary');
    } else if (added.length) {
      announce(plural(added.length, 'party').replace('partys', 'parties') + (isAccountsRole() ? ' now wait for your check' : ' now need a follow-up'), names(added, 4) + '.', added[0].k, 'red-new');
    }
    S.alerts = { list: cur, doneCount: all.length - cur.length, fresh: fresh };
    writeAlertState({ keys: curKeys, summary: cur.length ? today : (store && store.summary) || '', fresh: Object.keys(fresh) });
    renderBell();
  }

  function renderBell() {
    var a = S.alerts || { list: [], fresh: {} }, n = Object.keys(a.fresh).length, b = $('bellBadge');
    b.hidden = n === 0; b.textContent = n > 9 ? '9+' : String(n);
    $('bell').title = a.list.length + (isAccountsRole() ? ' parties wait for your check' : ' parties to follow up') + (n ? ' (' + n + ' new)' : '');
    if (!$('alerts').hidden) renderAlertsPanel();
  }

  function renderAlertsPanel() {
    var a = S.alerts || { list: [], fresh: {} };
    var acc = isAccountsRole();
    $('alertsTitle').textContent = (acc ? 'Waiting for you · ' : 'Follow-up · ') + a.list.length + (a.list.length === 1 ? ' party' : ' parties');
    $('alertsRule').textContent = !S.role ? 'Choose your role at the top of the page. Without a role you get no popups.'
      : acc ? 'Sales asked you to check these parties. A party leaves the list after you add an accounts remark.'
      : 'Red days (TD or DIS bill 30+ days, other bill 60+ days) or a follow-up that is due.' + (a.doneCount ? ' Hidden: ' + a.doneCount + (a.doneCount === 1 ? ' party that has' : ' parties that have') + ' a remark today.' : '');
    var desk = $('alertsDesk'); desk.textContent = '';
    if (!('Notification' in window)) desk.appendChild(el('p', 'muted small', 'This browser cannot show desktop notifications.'));
    else if (Notification.permission === 'granted') {
      if (pushOff()) {
        desk.appendChild(el('p', 'muted small', 'Desktop notifications are off on this device.'));
        var on = el('button', 'btn primary mini', 'Turn on'); on.type = 'button';
        on.addEventListener('click', function () { setPushOff(false); subscribePush(true).then(renderAlertsPanel); });
        desk.appendChild(on);
      } else {
        desk.appendChild(el('p', 'small ' + (S.pushState === 'fail' ? 'muted' : 'ok'),
          S.pushState === 'ok' ? (!S.role ? 'Desktop popups are on, but you chose no role. Choose your role at the top to get your list.'
              : isAccountsRole() ? '✓ Popups are on for ' + S.role + '. You get one when sales asks you to check a party, and your list at 10:00 and 16:00.'
              : '✓ Popups are on. You get your follow-up list at 10:00 and 16:00.')
            : S.pushState === 'fail' ? 'Allowed, but this device could not register. Close and open the app, then try again.'
            : '✓ Allowed. Registering this device…'));
        var off = el('button', 'btn mini', 'Turn off'); off.type = 'button';
        off.addEventListener('click', function () { unsubscribePush().then(renderAlertsPanel); });
        desk.appendChild(off);
      }
    }
    else if (Notification.permission === 'denied') desk.appendChild(el('p', 'muted small', 'Desktop notifications are blocked. Allow them in the site settings of the browser.'));
    else {
      var b = el('button', 'btn primary mini', 'Turn on desktop notifications'); b.type = 'button';
      b.addEventListener('click', function () {
        Notification.requestPermission().then(function () {
          setPushOff(false);
          return desktopOk() ? subscribePush(true) : null;
        }).then(function () { renderAlertsPanel(); });
      });
      desk.appendChild(b);
    }
    var list = $('alertsList'); list.textContent = '';
    if (!a.list.length) list.appendChild(el('p', 'muted', isAccountsRole() ? 'No party waits for your check.' : a.doneCount ? 'Every party on the list has a remark today.' : 'No party needs a follow-up now.'));
    a.list.forEach(function (p) {
      var row = el('button', 'alert-row' + (a.fresh[p.k] ? ' new' : '')); row.type = 'button';
      var l = el('span', 'alert-name', p.name);
      if (a.fresh[p.k]) l.appendChild(el('span', 'badge red', 'New'));
      row.appendChild(l);
      row.appendChild(el('span', 'alert-meta', p.accounts ? 'Asked by ' + (p.asked || 'sales') + ' · ' + String(p.text || '').slice(0, 60)
        : (p.count ? plural(p.count, 'red bill') + ' · ' : '') + (p.fu ? 'follow-up due · ' : '') + money(p.amount)));
      row.appendChild(el('span', 'alert-days red-text', p.days + ' d'));
      row.addEventListener('click', function () { closeAlerts(); openParty(p.k); });
      list.appendChild(row);
    });
  }
  function openAlerts() {
    renderAlertsPanel(); $('alerts').hidden = false; $('bell').setAttribute('aria-expanded', 'true');
    if (S.alerts && Object.keys(S.alerts.fresh).length) {          // the user has seen the new ones
      var seen = S.alerts.fresh; S.alerts.fresh = {};
      var st = readAlertState() || {}; st.fresh = []; writeAlertState(st);
      $('bellBadge').hidden = true; S.alerts.seen = seen;
    }
  }
  function closeAlerts() { $('alerts').hidden = true; $('bell').setAttribute('aria-expanded', 'false'); }
  /** Open the party of a notification. With no known party, open the panel. */
  function showAlert(key) {
    if (key && findParty(key)) openParty(key); else openAlerts();
  }

  /** The user turned notifications off on this device. */
  function pushOff() { try { return localStorage.getItem('partyos.pushOff') === '1'; } catch (e) { return false; } }
  function setPushOff(v) { try { if (v) localStorage.setItem('partyos.pushOff', '1'); else localStorage.removeItem('partyos.pushOff'); } catch (e) { /* storage blocked */ } }

  /** Stop the push messages on this device and remove the device from the server list. */
  function unsubscribePush() {
    setPushOff(true); S.pushState = 'off';
    if (!('serviceWorker' in navigator)) return Promise.resolve();
    return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      if (!sub) return null;
      var endpoint = sub.endpoint;
      return fetch('/api/push', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: endpoint }) })
        .catch(function () { /* the server also removes dead devices by itself */ })
        .then(function () { return sub.unsubscribe(); });
    }).catch(function () { });
  }

  /** Register this device for the 10:00 and 16:00 push messages. */
  function subscribePush(verbose) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !desktopOk() || (!verbose && pushOff())) return Promise.resolve();
    var b64 = function (t) {
      var p = (t + '='.repeat((4 - t.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'), raw = atob(p), out = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      return out;
    };
    return Promise.all([navigator.serviceWorker.ready, fetch('/api/push').then(function (r) { return r.json(); })]).then(function (res) {
      var reg = res[0], cfg = res[1];
      if (!cfg.publicKey) throw new Error('Push is not set up on the server.');
      return reg.pushManager.getSubscription().then(function (sub) {
        return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(cfg.publicKey) });
      });
    }).then(function (sub) {
      return fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), role: S.role }) })
        .then(function (r) { if (!r.ok) throw new Error('The server did not save this device.'); S.pushState = 'ok'; });
    }).catch(function (e) {
      S.pushState = 'fail';
      if (verbose) toast('Notifications', e.message || 'This device could not be registered.', '');
    });
  }

  /* ---------- ZIP of statement PDFs ---------- */
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) { CRC_TABLE = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; } }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  /** A ZIP file with the files stored as they are (PDF files are already small). files: [{ name, data: Uint8Array }]. */
  function makeZip(files) {
    var enc = new TextEncoder(), parts = [], central = [], offset = 0, now = new Date();
    var dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    files.forEach(function (f) {
      var name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      var local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
      local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true); local.setUint32(14, crc, true);
      local.setUint32(18, size, true); local.setUint32(22, size, true); local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
      parts.push(local.buffer, name, f.data);
      var cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true); cen.setUint16(10, 0, true);
      cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true); cen.setUint32(16, crc, true);
      cen.setUint32(20, size, true); cen.setUint32(24, size, true); cen.setUint16(28, name.length, true);
      cen.setUint32(42, offset, true);
      central.push(cen.buffer, name);
      offset += 30 + name.length + size;
    });
    var cdSize = central.reduce(function (t, p) { return t + (p.byteLength != null ? p.byteLength : p.length); }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [end.buffer]), { type: 'application/zip' });
  }

  /**
   * Where the PDFs go. On a computer with Chrome or Edge the user chooses a folder, and the PDFs are saved there as normal files.
   * Other browsers (phone, Firefox, Safari) cannot write into a folder, so they get one ZIP file.
   * The folder window must open straight from the click, so this is called before anything else is awaited.
   */
  var CAN_FOLDER = typeof window.showDirectoryPicker === 'function';
  function openSink(folderName) {
    if (!CAN_FOLDER) {
      var files = [];
      return Promise.resolve({
        add: function (name, data) { files.push({ name: name, data: data }); return Promise.resolve(); },
        finish: function (zipName) { files.sort(function (x, y) { return x.name < y.name ? -1 : 1; }); saveFile(makeZip(files), zipName); return 'in the ZIP file ' + zipName + ' (this browser cannot save into a folder)'; }
      });
    }
    return window.showDirectoryPicker({ id: 'partyos-pdfs', mode: 'readwrite' }).then(function (dir) {
      return dir.getDirectoryHandle(folderName, { create: true }).then(function (sub) {
        return {
          add: function (name, data) {
            return sub.getFileHandle(name, { create: true }).then(function (fh) { return fh.createWritable(); })
              .then(function (w) { return w.write(data).then(function () { return w.close(); }); });
          },
          finish: function () { return 'in the folder "' + dir.name + ' / ' + folderName + '"'; }
        };
      });
    });
  }

  /**
   * Makes many PDFs and saves them (folder or ZIP). o: { key, btn, note, jobs: [{ url, label }], parallel, folderName, zipName,
   * fallbackFile, missingText }. A second click on the button stops the run.
   */
  function runBatch(o) {
    var btn = $(o.btn), note = $(o.note), runKey = o.key + 'Run', stopKey = o.key + 'Stop';
    if (S[runKey]) { S[stopKey] = true; note.textContent = 'Stopping…'; return; }
    S[runKey] = true; S[stopKey] = false;
    btn.textContent = CAN_FOLDER ? 'Choose a folder…' : 'Starting…'; note.textContent = '';
    var finishRun = function () { S[runKey] = false; S[stopKey] = false; renderTable(); };

    openSink(o.folderName).then(function (sink) {
      var failed = [], used = {}, next = 0, done = 0, saved = 0, writeError = null;
      var setBtn = function () { btn.textContent = 'Stop (' + done + ' of ' + o.jobs.length + ')'; note.textContent = 'Making the PDFs… keep this page open.'; };
      setBtn();

      var worker = function () {
        if (S[stopKey] || writeError || next >= o.jobs.length) return Promise.resolve();
        var job = o.jobs[next++];
        return fetch(job.url).then(function (r) {
          if (!r.ok) throw new Error('failed');
          var file = fileNameOf(r, o.fallbackFile);
          return r.arrayBuffer().then(function (buf) {
            var base = file.replace(/\.pdf$/i, ''), unique = base, i = 2;
            while (used[unique.toLowerCase()]) unique = base + '_' + i++;
            used[unique.toLowerCase()] = 1;
            return sink.add(unique + '.pdf', new Uint8Array(buf)).then(function () { saved++; }, function (e) { writeError = e; });
          });
        }).catch(function () { failed.push(job.label); }).then(function () { done++; setBtn(); return worker(); });
      };

      var workers = []; for (var w = 0; w < o.parallel; w++) workers.push(worker());
      return Promise.all(workers).then(function () {
        var stopped = S[stopKey];
        if (writeError) throw writeError;
        if (!saved) { note.textContent = stopped ? 'Stopped. No file was made.' : 'No PDF could be made.'; return; }
        var extra = failed.length ? sink.add('_not_made.txt', new TextEncoder().encode(o.missingText + '\r\n' + failed.join('\r\n') + '\r\n')) : Promise.resolve();
        return extra.then(function () {
          var where = sink.finish(o.zipName);
          note.textContent = (stopped ? 'Stopped. ' : '') + saved + ' PDF files saved ' + where + '.' + (failed.length ? ' ' + failed.length + ' failed (see _not_made.txt).' : '');
        });
      });
    }).catch(function (err) {
      note.textContent = err && err.name === 'AbortError' ? 'Cancelled.'
        : 'The PDFs could not be saved: ' + ((err && err.message) || err) + ' Choose another folder, for example a new folder on the Desktop.';
    }).then(finishRun);
  }

  function downloadZip() {
    var note = $('zipNote');
    var names = S.parties.map(function (p) { return p.name; });
    if (!S.zipRun) {
      if (!names.length) { note.textContent = 'No party in the list.'; return; }
      if (names.length > 600 && !confirm('This makes ' + names.length + ' PDFs. It can take some minutes. Continue?')) return;
    }
    var part = [S.agent, S.state, S.city].filter(Boolean).join('_').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'all';
    var base = 'statements_' + part + '_' + new Date().toISOString().slice(0, 10);
    runBatch({
      key: 'zip', btn: 'zipBtn', note: 'zipNote', parallel: 5, folderName: base, zipName: base + '.zip',
      jobs: names.map(function (n) { return { url: '/api/statement?party=' + encodeURIComponent(n), label: n }; }),
      fallbackFile: 'statement.pdf', missingText: 'These parties have no statement:'
    });
  }

  /* ---------- agent report (all parties of one agent in one PDF) ---------- */
  function saveFile(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }
  function fileNameOf(response, fallback) { return (/filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '') || [])[1] || fallback; }

  /**
   * With an agent chosen: one PDF with all parties of that agent (same layout as the accounts software: contact block, bills,
   * "Total (INR)" for each party, then SUB TOTAL and GRAND TOTAL).
   * With no agent chosen: one PDF for each agent and one PDF with all agents (a SUB TOTAL for each agent, and one GRAND TOTAL), saved in a folder.
   */
  function downloadAgents() {
    var btn = $('agentBtn'), note = $('agentNote');
    if (S.agentRun) { S.agentStop = true; note.textContent = 'Stopping…'; return; }

    if (S.agent) {
      S.agentRun = true; btn.disabled = true; btn.textContent = 'Making the PDF…'; note.textContent = '';
      fetch('/api/agent-statement?agent=' + encodeURIComponent(S.agent === '(No agent)' ? '__none' : S.agent)).then(function (r) {
        if (!r.ok) return r.json().then(function (j) { throw new Error(j.error || 'The PDF could not be made.'); });
        var name = fileNameOf(r, 'agent_outstanding.pdf');
        return r.blob().then(function (b) { saveFile(b, name); note.textContent = 'Saved ' + name + '.'; });
      }).catch(function (e) { note.textContent = 'Not made: ' + e.message; })
        .then(function () { S.agentRun = false; btn.disabled = false; renderTable(); });
      return;
    }

    // No agent chosen: the agents of the chosen agent group (All, Local or Outstation): one PDF for each agent, and one PDF with all of them.
    var seen = {}, agents = [], hasNone = false;
    S.rows.forEach(function (r) {
      if (S.seg === 'local' && !r.local) return;
      if (S.seg === 'out' && r.local) return;
      var a = String(r.ag || '').trim();
      if (!a) { hasNone = true; return; }
      if (!seen[a.toUpperCase()]) { seen[a.toUpperCase()] = 1; agents.push(a); }
    });
    agents.sort(); if (hasNone) agents.push('__none');
    if (!agents.length) { note.textContent = 'No agent in the data.'; return; }
    var base = 'agent_reports_' + new Date().toISOString().slice(0, 10);
    var jobs = agents.map(function (j) { return { url: '/api/agent-statement?agent=' + encodeURIComponent(j), label: j === '__none' ? '(No agent)' : j }; });
    jobs.push({ url: '/api/agent-statement?agent=__all&seg=' + encodeURIComponent(S.seg || 'all'), label: 'All agents' });
    runBatch({ key: 'agent', btn: 'agentBtn', note: 'agentNote', parallel: 3, folderName: base, zipName: base + '.zip', jobs: jobs, fallbackFile: 'agent.pdf', missingText: 'These agents have no report:' });
  }

  /* ---------- install ---------- */
  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }
  function isIosDevice() { return /iPhone|iPad|iPod/i.test(navigator.userAgent || ''); }

  function setupApp() {
    $('bell').addEventListener('click', function () { if ($('alerts').hidden) openAlerts(); else closeAlerts(); });
    $('alertsClose').addEventListener('click', closeAlerts);
    document.addEventListener('click', function (e) { if (!$('alerts').hidden && !e.target.closest('.bell-wrap')) closeAlerts(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('alerts').hidden) { closeAlerts(); $('bell').focus(); } });

    // One "Install app" button. It shows when the browser can install the app, and on an iPhone (where the steps are shown).
    var refreshInstall = function () {
      $('install').hidden = isStandalone() || !(installEvent || isIosDevice());
    };
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvent = e; refreshInstall(); });
    window.addEventListener('appinstalled', function () { installEvent = null; refreshInstall(); });
    $('install').addEventListener('click', function () {
      if (installEvent) {
        installEvent.prompt();
        installEvent.userChoice.then(function () { installEvent = null; refreshInstall(); });
      } else {
        banner('On iPhone: open this page in Safari, tap the Share button, then "Add to Home Screen". Notifications work after this step.', false);
      }
    });
    refreshInstall();

    // The installed app on a computer opens in a small window. Make it big once, so the normal page layout shows.
    try {
      if (isStandalone() && !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') && window.outerWidth < 1100 && !localStorage.getItem('partyos.sized')) {
        localStorage.setItem('partyos.sized', '1');
        window.resizeTo(Math.min(1366, screen.availWidth), Math.min(860, screen.availHeight));
      }
    } catch (e) { /* the window cannot be resized here */ }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').then(function (r) { swReg = r; }).catch(function () { });
      navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.type === 'open-alert') showAlert(e.data.key); });
    }
    // Check the sheet again while the app is open. Then new red parties are found without a click.
    setInterval(function () { if (S.rows.length) load(true); }, CHECK_EVERY);
    var q = new URLSearchParams(location.search).get('alert');
    if (q) S.pendingAlert = q === '1' ? '' : q;
  }

  var saved = localStorage.getItem('partyos.theme');
  if (saved) document.documentElement.dataset.theme = saved;
  else if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark';

  bind();
  setupApp();
  // Look for the extension. It answers within a moment when it is installed.
  toExt({ type: 'ping' });
  setTimeout(function () { if (!S.ext) toExt({ type: 'ping' }); }, 700);
  setTimeout(function () { S.extChecked = true; updateSelBar(); }, 1600);
  load(false);
})();
