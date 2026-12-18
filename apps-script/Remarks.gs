/**
 * Remarks.gs
 * Paste this in the Apps Script project of the sheet "Vercel PARTYOS_DETAIL".
 * It saves each remark as a new row in the tab "Remarks".
 *
 * Set-up (once):
 *  1. Project Settings > Script properties > add REMARKS_SECRET = (a long random text).
 *  2. Deploy > New deployment > type "Web app".
 *     Execute as: Me.   Who has access: Anyone.
 *  3. Copy the web app URL. Put it in Vercel as REMARKS_WEBHOOK_URL.
 *     Put the same secret in Vercel as REMARKS_SECRET.
 */

const REMARKS_TAB = 'Remarks';
const REMARKS_HEADERS = ['Time', 'ID', 'Key', 'Account', 'Doc No', 'Status', 'Remark', 'Follow-up', 'By'];

function json_(object) {
  return ContentService.createTextOutput(JSON.stringify(object))
    .setMimeType(ContentService.MimeType.JSON);
}

function getRemarksSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(REMARKS_TAB);

  if (!sheet) sheet = ss.insertSheet(REMARKS_TAB);

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, REMARKS_HEADERS.length).setValues([REMARKS_HEADERS])
      .setFontWeight('bold').setBackground('#FCE4D6');
    sheet.setFrozenRows(1);
  }

  return sheet;
}

function doGet() {
  return json_({ ok: true, message: 'Remarks web app is running.' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();

  try {
    const body = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty('REMARKS_SECRET');

    if (!secret || body.secret !== secret) {
      return json_({ ok: false, error: 'Wrong secret.' });
    }

    if (!body.key || !body.remark) {
      return json_({ ok: false, error: 'Key and remark are required.' });
    }

    lock.waitLock(20000);

    const sheet = getRemarksSheet_();
    const time = Utilities.formatDate(
      new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(),
      'yyyy-MM-dd HH:mm:ss'
    );

    const row = sheet.getLastRow() + 1;
    const values = [[
      time, body.id, body.key, body.account, body.doc,
      body.status, body.remark, body.followup, body.by
    ].map(function(v) { return v == null ? '' : String(v); })];

    // Plain text format: a remark that starts with "=" is never a formula.
    const range = sheet.getRange(row, 1, 1, REMARKS_HEADERS.length);
    range.setNumberFormat('@').setValues(values);

    return json_({ ok: true, time: time });
  } catch (error) {
    return json_({ ok: false, error: String(error && error.message ? error.message : error) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}
