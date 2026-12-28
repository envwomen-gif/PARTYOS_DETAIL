'use strict';

// Outstanding statement of one party as a PDF (same layout as the "OUTSTANDING REPORT" of the accounts software).
const PDFDocument = require('pdfkit');
const { loadRows } = require('./data');

// Header of the statement. Change here when the company details change.
const COMPANY = {
  name: 'ENVWOMEN FASHIONS LLP',
  address: 'GALA No 162,, GURU GOBIND SINGH INDL. ESTATE , JAY-COACH,OFF W.E. HIGHWAY , GOREGAON (E),MUMBAI-63',
  contact: 'Phone: 9322335161,02240037156, Email: sales.envwomenfashion@gmail.com',
  // The bank line is not kept in the code. Set the Vercel variable STATEMENT_BANK (text under the title). Empty = no line.
  bank: String(process.env.STATEMENT_BANK || '').trim()
};

const RED_TOKEN = /TD|DIS/i;
const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const money = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let cache = { at: 0, rows: null, pending: null };

/** The Data tab rows. Kept for 60 seconds, so a bulk run reads the sheet once (parallel calls share one read). */
async function cachedRows() {
  if (cache.rows && Date.now() - cache.at < 60000) return cache.rows;
  if (!cache.pending) {
    cache.pending = loadRows().then((rows) => { cache = { at: Date.now(), rows, pending: null }; return rows; },
      (error) => { cache.pending = null; throw error; });
  }
  return cache.pending;
}

const istNow = () => new Date(Date.now() + 5.5 * 3600 * 1000);
const istDate = () => istNow().toISOString().slice(0, 10);

/** yyyy-mm-dd to dd/mm/yy */
function shortDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? m[3] + '/' + m[2] + '/' + m[1].slice(2) : '';
}

function printStamp() {
  const t = istNow().toISOString();
  return t.slice(8, 10) + '-' + t.slice(5, 7) + '-' + t.slice(0, 4) + ' ' + t.slice(11, 19);
}

const amount = (n) => (n < 0 ? '- ' + money.format(-n) : money.format(n));

/** Draws the page header. Returns the y position where the table starts. With an agent, his name is shown on every page. */
function header(doc, agent) {
  doc.font('Times-Bold').fontSize(15).fillColor('#000').text(COMPANY.name, 30, 28);
  doc.font('Times-Roman').fontSize(8.5).text(COMPANY.address, 30, 49, { width: 535 });
  doc.text(COMPANY.contact, 30, 62, { width: 535 });
  doc.font('Times-Bold').fontSize(10).text('OUTSTANDING REPORT', 30, 78);
  if (COMPANY.bank) doc.font('Helvetica-Bold').fontSize(7.5).text(COMPANY.bank, 30, 93);
  columnHeads(doc, 110);
  if (agent) {
    doc.font('Times-Bold').fontSize(10.5).fillColor('#000').text(agent, 30, 138, { underline: true });
    return 164;
  }
  return 134;
}

const COLS = { date: 30, type: 80, doc: 112, ref: 190, due: 250, tot: 292, adj: 362, bal: 432, days: 507 };

function columnHeads(doc, y) {
  doc.moveTo(30, y).lineTo(565, y).lineWidth(0.7).strokeColor('#000').stroke();
  doc.font('Times-Roman').fontSize(8.5).fillColor('#000');
  doc.text('Date', COLS.date, y + 5);
  doc.text('Document No.', COLS.doc, y + 5);
  doc.text('Ref. No', COLS.ref, y + 5);
  doc.text('Due Date', COLS.due, y + 5);
  doc.text('Total Amt', COLS.tot, y + 5, { width: 62, align: 'right' });
  doc.text('Adjusted Amt', COLS.adj, y + 5, { width: 62, align: 'right' });
  doc.text('Balance', COLS.bal, y + 5, { width: 62, align: 'right' });
  doc.text('Days', COLS.days, y + 5, { width: 40, align: 'center' });
  doc.moveTo(30, y + 18).lineTo(565, y + 18).lineWidth(0.5).stroke();
}

/**
 * The report as a Buffer.
 *   sections: [{ agent, parties: [bills of one party, ...] }]
 *   opts.subTotals: true for an agent report (a "SUB TOTAL" line after the parties of each agent).
 * One party without agent gives the statement of a party. Agents give the agent report (same layout as the accounts software).
 */
function render(sections, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 28, bottom: 28, left: 30, right: 30 }, bufferPages: true, info: { Title: 'Outstanding report', Author: COMPANY.name } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const today = istDate();
    let y = 0, agent = null;
    const newPage = () => { doc.addPage(); y = header(doc, agent); };
    const ensure = (need) => { if (y + need > 790) newPage(); };

    const totalsLine = (label, t, yy) => {
      doc.font('Times-Bold').fontSize(9).fillColor('#000');
      doc.text(label, 50, yy);
      doc.text(money.format(t.tot), COLS.tot, yy, { width: 62, align: 'right' });
      doc.text(money.format(t.adj), COLS.adj, yy, { width: 62, align: 'right' });
      doc.text(amount(t.bal), COLS.bal, yy, { width: 62, align: 'right' });
    };
    const grand = { tot: 0, adj: 0, bal: 0 };

    sections.forEach((sec, si) => {
      agent = sec.agent || null;
      if (si === 0) y = header(doc, agent); else newPage();                 // each agent starts on a new page
      const sub = { tot: 0, adj: 0, bal: 0 };

      sec.parties.forEach((bills) => {
        const first = bills[0];
        ensure(110);                                                         // the start of a party stays together
        const name = clean(first.a) + (clean(first.ci) ? ',' + clean(first.ci) : '');
        doc.font('Times-Bold').fontSize(10).fillColor('#000').text(name, 30, y, { underline: true });
        y += 20;
        const phones = [clean(first.ph), clean(first.mo)].filter(Boolean).join(' ');
        const lines = [clean(first.ad), [clean(first.ar), clean(first.ci)].filter(Boolean).join(' '), clean(first.st), phones ? 'Phone: ' + phones : ''].filter(Boolean);
        doc.font('Times-Bold').fontSize(8.5).text('Contact:', 30, y, { underline: true });
        doc.font('Times-Roman').fontSize(8.5);
        lines.forEach((t) => { doc.text(t, 112, y, { width: 440 }); y += Math.max(12, doc.heightOfString(t, { width: 440 }) + 1); });      // a long address takes more lines
        y += 4;

        const t = { tot: 0, adj: 0, bal: 0 };
        bills.forEach((b) => {
          ensure(16);
          const prefix = clean(b.t);
          const docNo = prefix && clean(b.d).toUpperCase().startsWith(prefix.toUpperCase()) ? clean(b.d).slice(prefix.length) : clean(b.d);
          const overdue = b.bal > 0 && b.du && b.du < today;
          const red = overdue && b.n > 0 && ((RED_TOKEN.test(b.r) || RED_TOKEN.test(b.d)) ? b.n >= 30 : b.n >= 60);

          doc.font('Times-Roman').fontSize(8.5).fillColor('#000');
          doc.text(shortDate(b.dt), COLS.date, y);
          doc.font('Times-Bold').text(prefix, COLS.type, y);
          doc.font('Times-Roman');
          doc.text(docNo, COLS.doc, y, { width: 76, lineBreak: false });
          doc.text(clean(b.r), COLS.ref, y, { width: 58, lineBreak: false });
          doc.text(shortDate(b.du), COLS.due, y);
          if (b.tot) doc.text(money.format(b.tot), COLS.tot, y, { width: 62, align: 'right' });
          if (b.adj) doc.text(money.format(b.adj), COLS.adj, y, { width: 62, align: 'right' });
          doc.text(amount(b.bal), COLS.bal, y, { width: 62, align: 'right' });
          if (b.n > 0 && b.bal > 0) doc.fillColor(red ? '#c4262e' : '#000').text(String(b.n), COLS.days, y, { width: 40, align: 'center' });
          doc.fillColor('#000');
          t.tot += b.tot; t.adj += b.adj; t.bal += b.bal;
          y += 14;
        });

        ensure(40);
        y += 6;
        doc.moveTo(30, y).lineTo(565, y).lineWidth(0.7).strokeColor('#000').stroke();
        totalsLine('Total (INR)', t, y + 8);
        doc.moveTo(30, y + 24).lineTo(565, y + 24).lineWidth(0.5).stroke();
        y += 34;
        ['tot', 'adj', 'bal'].forEach((k) => { sub[k] += t[k]; grand[k] += t[k]; });
      });

      if (opts.subTotals) {                                                  // one line for the agent
        ensure(44);
        doc.moveTo(30, y).lineTo(565, y).lineWidth(0.7).stroke();
        totalsLine('SUB TOTAL', sub, y + 10);
        doc.moveTo(30, y + 28).lineTo(565, y + 28).lineWidth(0.5).stroke();
        y += 40;
      }
    });

    ensure(34);
    if (!opts.subTotals) y += 6;
    totalsLine('GRAND TOTAL', grand, y + 6);

    // Footer with the page number on each page
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0;                      // else the footer text opens a new page
      doc.font('Times-Roman').fontSize(8).fillColor('#000');
      doc.text('Page No: ' + (i + 1) + ' of ' + range.count, 30, 812, { lineBreak: false });
      doc.text('Print Date : ' + printStamp() + ' (as on ' + shortDate(today) + ')', 300, 812, { width: 265, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

const slug = (t, fallback) => clean(t).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || fallback;

/** Statement of one party (the name is matched without case and extra spaces). Returns null when the party has no bills. */
async function statementFor(party) {
  const key = clean(party).toUpperCase();
  const bills = (await cachedRows()).filter((r) => clean(r.a).toUpperCase() === key);
  if (!bills.length) return null;

  return { buffer: await render([{ agent: null, parties: [bills] }]), filename: slug(bills[0].a, 'party') + '_outstanding_' + istDate() + '.pdf', bills: bills.length };
}

const NO_AGENT = '(No agent)';
const LOCAL_AGENT = 'UPENDRA SINGH';               // the local agent (same as the dashboard)

/** Agent of a party: the first agent found on its bills. */
function groupByAgent(rows) {
  const parties = new Map();
  rows.forEach((r) => {
    const k = clean(r.a).toUpperCase();
    if (!parties.has(k)) parties.set(k, []);
    parties.get(k).push(r);
  });

  const agents = new Map();
  parties.forEach((bills) => {
    const found = bills.find((b) => clean(b.ag));
    const agent = found ? clean(found.ag).toUpperCase() : NO_AGENT;
    if (!agents.has(agent)) agents.set(agent, []);
    agents.get(agent).push(bills);
  });

  const byName = (a, b) => clean(a[0].a).localeCompare(clean(b[0].a));
  const list = Array.from(agents.keys()).sort((a, b) => (a === NO_AGENT) - (b === NO_AGENT) || a.localeCompare(b));
  return list.map((agent) => ({ agent, parties: agents.get(agent).sort(byName) }));
}

/**
 * Agent report: all parties of one agent (as the accounts software prints it). agent "__all" gives all agents in one report.
 * Returns null when the agent has no party.
 */
async function agentReportFor(agent, seg) {
  const all = groupByAgent(await cachedRows());
  const want = clean(agent).toUpperCase();
  const everything = want === '__ALL';
  // seg "local": the local agent only. seg "out": all other agents.
  const inSeg = (s) => seg === 'local' ? s.agent === LOCAL_AGENT : seg === 'out' ? s.agent !== LOCAL_AGENT : true;
  const sections = everything ? all.filter(inSeg) : all.filter((s) => s.agent.toUpperCase() === want || (s.agent === NO_AGENT && (want === '__NONE' || want === NO_AGENT.toUpperCase())));
  if (!sections.length) return null;

  const name = everything ? (seg === 'local' ? 'LOCAL_AGENT' : seg === 'out' ? 'OUTSTATION_AGENTS' : 'ALL_AGENTS') : slug(sections[0].agent === NO_AGENT ? 'NO_AGENT' : sections[0].agent, 'agent');
  return {
    buffer: await render(sections, { subTotals: true }),
    filename: name + '_outstanding_' + istDate() + '.pdf',
    parties: sections.reduce((t, s) => t + s.parties.length, 0)
  };
}

module.exports = { statementFor, agentReportFor, cachedRows, COMPANY };
