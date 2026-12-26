/**
 * Remarks.gs
 * Paste this in the Apps Script project of the sheet "Vercel PARTYOS_DETAIL".
 * It saves each sales remark as a new row in the tab "Sales Remarks" and each accounts remark in "Accounts Remarks".
 * It also edits a remark and marks a remark as deleted (the row stays in the sheet).
 *
 * Set-up (once):
 *  1. Project Settings > Script properties > add REMARKS_SECRET = (a long random text).
 *  2. Deploy > New deployment > type "Web app".
 *     Execute as: Me.   Who has access: Anyone.
 *  3. Copy the web app URL. Put it in Vercel as REMARKS_WEBHOOK_URL.
 *     Put the same secret in Vercel as REMARKS_SECRET.
 */

const SCRIPT_VERSION = 6;                         // the dashboard refuses to save when the script is older than this
const REMARKS_TAB = 'Sales Remarks';              // sales remarks (the old name "Remarks" also works)
const ACCOUNTS_TAB = 'Accounts Remarks';          // remarks of the accounts team
const REMARKS_HEADERS = ['Time', 'ID', 'Key', 'Account', 'Doc No', 'Status', 'Remark', 'Follow-up', 'By', 'Edited', 'Deleted'];
const ASSIGN_HEADER = 'Assigned to';              // column L of the sales tab: the accounts person who must check the remark
const ASSIGNED_AT_HEADER = 'Assigned at';         // column M of the sales tab: when that person was named (also when a remark is edited later)

function json_(object) {
  return ContentService.createTextOutput(JSON.stringify(object))
    .setMimeType(ContentService.MimeType.JSON);
}

function getRemarksSheet_(tab) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // Sales tab: "Sales Remarks". If only the old tab "Remarks" exists, use it.
  if (!tab || tab === REMARKS_TAB) tab = (!ss.getSheetByName(REMARKS_TAB) && ss.getSheetByName('Remarks')) ? 'Remarks' : REMARKS_TAB;

  const isSales = tab !== ACCOUNTS_TAB;
  let sheet = ss.getSheetByName(tab);

  if (!sheet) sheet = ss.insertSheet(tab);

  // Write the header row when it is missing or old (without Edited / Deleted).
  if (sheet.getLastRow() === 0 || String(sheet.getRange(1, 10).getValue()) !== 'Edited') {
    sheet.getRange(1, 1, 1, REMARKS_HEADERS.length).setValues([REMARKS_HEADERS])
      .setFontWeight('bold').setBackground('#FCE4D6');
    sheet.setFrozenRows(1);
  }

  if (isSales && String(sheet.getRange(1, 12).getValue()) !== ASSIGN_HEADER) {
    sheet.getRange(1, 12).setValue(ASSIGN_HEADER).setFontWeight('bold').setBackground('#FCE4D6');
  }

  if (isSales && String(sheet.getRange(1, 13).getValue()) !== ASSIGNED_AT_HEADER) {
    sheet.getRange(1, 13).setValue(ASSIGNED_AT_HEADER).setFontWeight('bold').setBackground('#FCE4D6');
  }

  return sheet;
}

function doGet() {
  return json_({ ok: true, v: SCRIPT_VERSION, message: 'Remarks web app is running.' });
}

function nowText_() {
  return Utilities.formatDate(
    new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(),
    'yyyy-MM-dd HH:mm:ss'
  );
}

/** Returns the sheet row of a remark ID, or 0. */
function findRow_(sheet, id) {
  const last = sheet.getLastRow();
  if (last < 2 || !id) return 0;

  const ids = sheet.getRange(2, 2, last - 1, 1).getValues();

  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return i + 2;
  }

  return 0;
}

function text_(v) {
  return v == null ? '' : String(v);
}

function doPost(e) {
  const lock = LockService.getScriptLock();

  try {
    const body = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty('REMARKS_SECRET');

    if (!secret || body.secret !== secret) {
      return json_({ ok: false, error: 'Wrong secret.' });
    }

    const action = body.action || 'add';

    lock.waitLock(20000);

    if (action === 'wa_save') return json_(saveWhatsapp_(body));
    if (action === 'mail_quota') return json_({ ok: true, remaining: MailApp.getRemainingDailyQuota() });
    if (action === 'send_mail') return json_(sendMail_(body));
    if (action === 'statement_link') return json_(statementLink_(body));

    const sheet = getRemarksSheet_(body.kind === 'accounts' ? ACCOUNTS_TAB : REMARKS_TAB);
    const time = nowText_();
    const stamp = time + (body.by ? ' · ' + body.by : '');

    if (action === 'add') {
      if (!body.key || !body.remark) {
        return json_({ ok: false, error: 'Key and remark are required.' });
      }

      const row = sheet.getLastRow() + 1;
      const values = [[
        time, body.id, body.key, body.account, body.doc,
        body.status, body.remark, body.followup, body.by
      ].map(text_)];

      // Plain text format: a remark that starts with "=" is never a formula.
      sheet.getRange(row, 1, 1, 9).setNumberFormat('@').setValues(values);
      if (body.kind !== 'accounts') {
        sheet.getRange(row, 12, 1, 2).setNumberFormat('@').setValues([[text_(body.assign), body.assign ? time : '']]);
      }

      return json_({ ok: true, time: time });
    }

    const row = findRow_(sheet, body.id);
    if (!row) return json_({ ok: false, error: 'Remark not found. Refresh the page.' });

    if (action === 'edit') {
      if (!body.remark) return json_({ ok: false, error: 'Write a remark first.' });

      sheet.getRange(row, 6, 1, 3).setNumberFormat('@')
        .setValues([[text_(body.status), text_(body.remark), text_(body.followup)]]);
      sheet.getRange(row, 10).setNumberFormat('@').setValue(stamp);

      // Sales remark: a new "Send to accounts" person. The time of naming is saved, so the person sees it as a new request.
      if (body.kind !== 'accounts' && Object.prototype.hasOwnProperty.call(body, 'assign')) {
        const before = text_(sheet.getRange(row, 12).getValue());
        const after = text_(body.assign);
        if (before !== after) sheet.getRange(row, 12, 1, 2).setNumberFormat('@').setValues([[after, after ? time : '']]);
      }

      return json_({ ok: true, edited: stamp });
    }

    if (action === 'delete') {
      // Soft delete: the row stays in the sheet, so it can be restored.
      sheet.getRange(row, 11).setNumberFormat('@').setValue(stamp);

      return json_({ ok: true, deleted: stamp });
    }

    return json_({ ok: false, error: 'Unknown action.' });
  } catch (error) {
    return json_({ ok: false, error: String(error && error.message ? error.message : error) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}


// ---------------------------------------------------------------------------
// WhatsApp contacts. Tab "Whatsapp": Party | Name 1 | Whatsapp 1 | Name 2 | Whatsapp 2 | ...
// The dashboard sends: { action: 'wa_save', party: 'PARTY NAME', contacts: [{ name, num }, ...] }
// All contacts of the party are replaced. A party that is not in the tab gets a new row.
// ---------------------------------------------------------------------------

const WA_TAB = 'Whatsapp';
const WA_MAX = 10;

function waKey_(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().toUpperCase();
}

/** Finds (or adds) the Name n / Whatsapp n columns in the header row. Returns [{ name, num }] (1-based columns). */
function waColumns_(sheet) {
  if (sheet.getLastRow() === 0) sheet.getRange(1, 1).setValue('Party');

  let header = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0]
    .map(function (h) { return String(h).trim(); });
  const slots = {};

  header.forEach(function (h, i) {
    let m = /^name\s*(\d+)$/i.exec(h);
    if (m) (slots[m[1]] = slots[m[1]] || {}).name = i + 1;
    m = /^whatsapp\s*(\d+)$/i.exec(h);
    if (m) (slots[m[1]] = slots[m[1]] || {}).num = i + 1;
  });

  const out = [];

  for (let n = 1; n <= WA_MAX; n++) {
    const slot = slots[n] || {};
    if (!slot.name) { slot.name = header.length + 1; header.push('Name ' + n); sheet.getRange(1, slot.name).setValue('Name ' + n); }
    if (!slot.num) { slot.num = header.length + 1; header.push('Whatsapp ' + n); sheet.getRange(1, slot.num).setValue('Whatsapp ' + n); }
    out.push(slot);
  }

  return out;
}

function saveWhatsapp_(body) {
  const party = String(body.party || '').replace(/\s+/g, ' ').trim();
  if (!party) return { ok: false, error: 'Party is required.' };

  const contacts = (body.contacts || []).slice(0, WA_MAX);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(WA_TAB) || ss.insertSheet(WA_TAB);
  const cols = waColumns_(sheet);
  const want = waKey_(party);
  const last = sheet.getLastRow();
  const rows = [];

  if (last >= 2) {
    const names = sheet.getRange(2, 1, last - 1, 1).getValues();
    names.forEach(function (r, i) { if (waKey_(r[0]) === want) rows.push(i + 2); });
  }

  if (!rows.length) {
    rows.push(last + 1);
    sheet.getRange(last + 1, 1).setNumberFormat('@').setValue(party);
  }

  // The first matching row gets the contacts. Other rows of the same party are cleared, so a removed number stays removed.
  rows.forEach(function (row, index) {
    cols.forEach(function (slot, i) {
      const c = index === 0 ? contacts[i] : null;
      sheet.getRange(row, slot.name).setNumberFormat('@').setValue(c ? String(c.name || '') : '');
      sheet.getRange(row, slot.num).setNumberFormat('@').setValue(c ? String(c.num || '') : '');
    });
  });

  return { ok: true, row: rows[0] };
}


// ---------------------------------------------------------------------------
// Email. The dashboard sends: { action: 'send_mail', party, to: [..], subject, body, by }
// The mail is sent from the Google account that owns this script. Each mail is written in the tab "Email Log".
// The first time, Google asks you to allow "Send email as you". Deploy a New version after you paste this code.
// ---------------------------------------------------------------------------

const MAIL_LOG_TAB = 'Email Log';
const MAIL_SENDER_NAME = 'Accounts Department';

function sendMail_(body) {
  const to = (body.to || []).map(String).filter(function (e) { return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e); });
  if (!to.length) return { ok: false, error: 'No valid email address.' };
  if (!body.subject || !body.body) return { ok: false, error: 'Subject and message are required.' };

  const remaining = MailApp.getRemainingDailyQuota();
  if (remaining < to.length) return { ok: false, error: 'The daily mail limit of this Google account is reached. Try again tomorrow.' };

  const options = { to: to.join(','), subject: String(body.subject), body: String(body.body), name: MAIL_SENDER_NAME };

  // Optional attachment: { name, data } with the PDF as base64 text.
  const file = body.attachment;
  if (file && file.data) {
    options.attachments = [Utilities.newBlob(Utilities.base64Decode(file.data), 'application/pdf', String(file.name || 'statement.pdf'))];
  }

  MailApp.sendEmail(options);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let log = ss.getSheetByName(MAIL_LOG_TAB);

  if (!log) {
    log = ss.insertSheet(MAIL_LOG_TAB);
    log.getRange(1, 1, 1, 6).setValues([['Time', 'Party', 'To', 'Subject', 'By', 'Attachment']]).setFontWeight('bold').setBackground('#FCE4D6');
    log.setFrozenRows(1);
  }

  log.getRange(log.getLastRow() + 1, 1, 1, 6).setNumberFormat('@')
    .setValues([[nowText_(), text_(body.party), to.join(', '), text_(body.subject), text_(body.by), file && file.data ? text_(file.name) : '']]);

  return { ok: true, remaining: remaining - to.length };
}


// ---------------------------------------------------------------------------
// Statement link (WhatsApp without the extension).
// The dashboard sends: { action: 'statement_link', attachment: { name, data }, by }
// The PDF is saved in the Drive folder "Party statements" of the account that owns this script.
// The file is shared as "Anyone with the link can view" and moved to the trash after STATEMENT_KEEP_DAYS days.
// The first time, Google asks you to allow access to Drive. Deploy a New version after you paste this code.
// ---------------------------------------------------------------------------

const STATEMENT_FOLDER = 'Party statements';
const STATEMENT_KEEP_DAYS = 7;

function statementFolder_() {
  const found = DriveApp.getFoldersByName(STATEMENT_FOLDER);
  return found.hasNext() ? found.next() : DriveApp.createFolder(STATEMENT_FOLDER);
}

function statementLink_(body) {
  const file = body.attachment;
  if (!file || !file.data) return { ok: false, error: 'No PDF.' };

  const folder = statementFolder_();

  // Remove old statements first.
  const cutoff = Date.now() - STATEMENT_KEEP_DAYS * 24 * 3600 * 1000;
  const old = folder.getFiles();
  while (old.hasNext()) {
    const f = old.next();
    if (f.getDateCreated().getTime() < cutoff) f.setTrashed(true);
  }

  const blob = Utilities.newBlob(Utilities.base64Decode(file.data), 'application/pdf', String(file.name || 'statement.pdf'));
  const created = folder.createFile(blob);

  try {
    created.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (error) {
    created.setTrashed(true);
    return { ok: false, error: 'Drive does not allow link sharing for this account. Ask the Google Workspace admin.' };
  }

  return { ok: true, url: created.getUrl(), days: STATEMENT_KEEP_DAYS };
}


// ---------------------------------------------------------------------------
// Run this function ONCE in the editor (choose "authorize", click Run, click Allow).
// It uses Drive (full access), Gmail and Sheets, so Google shows the permission window for all three.
// After that, deploy a New version of the web app.
// ---------------------------------------------------------------------------
function authorize() {
  statementFolder_();                 // makes the Drive folder "Party statements" (this needs FULL Drive access)
  MailApp.getRemainingDailyQuota();
  SpreadsheetApp.getActiveSpreadsheet().getName();
  Logger.log('Permissions are OK.');
}
