/**
 * Remarks.gs
 * Paste this in the Apps Script project of the sheet "Vercel PARTYOS_DETAIL".
 * It saves each remark as a new row in the tab "Remarks".
 * It also edits a remark and marks a remark as deleted (the row stays in the sheet).
 *
 * Set-up (once):
 *  1. Project Settings > Script properties > add REMARKS_SECRET = (a long random text).
 *  2. Deploy > New deployment > type "Web app".
 *     Execute as: Me.   Who has access: Anyone.
 *  3. Copy the web app URL. Put it in Vercel as REMARKS_WEBHOOK_URL.
 *     Put the same secret in Vercel as REMARKS_SECRET.
 */

const REMARKS_TAB = 'Remarks';
const REMARKS_HEADERS = ['Time', 'ID', 'Key', 'Account', 'Doc No', 'Status', 'Remark', 'Follow-up', 'By', 'Edited', 'Deleted'];

function json_(object) {
  return ContentService.createTextOutput(JSON.stringify(object))
    .setMimeType(ContentService.MimeType.JSON);
}

function getRemarksSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(REMARKS_TAB);

  if (!sheet) sheet = ss.insertSheet(REMARKS_TAB);

  // Write the header row when it is missing or old (without Edited / Deleted).
  if (sheet.getLastRow() === 0 || String(sheet.getRange(1, 10).getValue()) !== 'Edited') {
    sheet.getRange(1, 1, 1, REMARKS_HEADERS.length).setValues([REMARKS_HEADERS])
      .setFontWeight('bold').setBackground('#FCE4D6');
    sheet.setFrozenRows(1);
  }

  return sheet;
}

function doGet() {
  return json_({ ok: true, message: 'Remarks web app is running.' });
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

    const sheet = getRemarksSheet_();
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

      return json_({ ok: true, time: time });
    }

    const row = findRow_(sheet, body.id);
    if (!row) return json_({ ok: false, error: 'Remark not found. Refresh the page.' });

    if (action === 'edit') {
      if (!body.remark) return json_({ ok: false, error: 'Write a remark first.' });

      sheet.getRange(row, 6, 1, 3).setNumberFormat('@')
        .setValues([[text_(body.status), text_(body.remark), text_(body.followup)]]);
      sheet.getRange(row, 10).setNumberFormat('@').setValue(stamp);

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
