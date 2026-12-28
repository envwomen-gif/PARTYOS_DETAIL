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

/** Draws the page header. Returns the y position where the table starts. */
function header(doc) {
  doc.font('Times-Bold').fontSize(15).fillColor('#000').text(COMPANY.name, 30, 28);
  doc.font('Times-Roman').fontSize(8.5).text(COMPANY.address, 30, 49, { width: 535 });
  doc.text(COMPANY.contact, 30, 62, { width: 535 });
  doc.font('Times-Bold').fontSize(10).text('OUTSTANDING REPORT', 30, 78);
  if (COMPANY.bank) doc.font('Helvetica-Bold').fontSize(7.5).text(COMPANY.bank, 30, 93);
  columnHeads(doc, 110);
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

/** The statement as a Buffer. `bills` are the Data rows of one party. */
function render(bills) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 28, bottom: 28, left: 30, right: 30 }, bufferPages: true, info: { Title: 'Outstanding report', Author: COMPANY.name } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const first = bills[0];
    const today = istDate();
    let y = header(doc);

    // Party and contact block
    const name = clean(first.a) + (clean(first.ci) ? ',' + clean(first.ci) : '');
    doc.font('Times-Bold').fontSize(10).fillColor('#000').text(name, 30, y, { underline: true });
    y += 20;
    const lines = [clean(first.ad), [clean(first.ar), clean(first.ci)].filter(Boolean).join(' '), clean(first.st),
      clean(first.ph || first.mo) ? 'Phone: ' + clean(first.ph || first.mo) : ''].filter(Boolean);
    doc.font('Times-Bold').fontSize(8.5).text('Contact:', 30, y, { underline: true });
    doc.font('Times-Roman').fontSize(8.5);
    lines.forEach((t) => { doc.text(t, 112, y, { width: 440 }); y += 12; });
    y += 4;

    let tot = 0, adj = 0, bal = 0;
    bills.forEach((b) => {
      if (y > 780) { doc.addPage(); y = header(doc); }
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
      tot += b.tot; adj += b.adj; bal += b.bal;
      y += 14;
    });

    if (y > 740) { doc.addPage(); y = header(doc); }
    y += 6;
    doc.moveTo(30, y).lineTo(565, y).lineWidth(0.7).stroke();
    doc.font('Times-Bold').fontSize(9);
    const totals = (label, yy) => {
      doc.text(label, 50, yy);
      doc.text(money.format(tot), COLS.tot, yy, { width: 62, align: 'right' });
      doc.text(money.format(adj), COLS.adj, yy, { width: 62, align: 'right' });
      doc.text(amount(bal), COLS.bal, yy, { width: 62, align: 'right' });
    };
    totals('Total (INR)', y + 8);
    doc.moveTo(30, y + 24).lineTo(565, y + 24).lineWidth(0.5).stroke();
    totals('GRAND TOTAL', y + 40);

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

/** Statement of one party (the name is matched without case and extra spaces). Returns null when the party has no bills. */
async function statementFor(party) {
  const key = clean(party).toUpperCase();
  const bills = (await cachedRows()).filter((r) => clean(r.a).toUpperCase() === key);
  if (!bills.length) return null;

  const safe = clean(bills[0].a).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'party';
  return { buffer: await render(bills), filename: safe + '_outstanding_' + istDate() + '.pdf', bills: bills.length };
}

module.exports = { statementFor, cachedRows, COMPANY };
