/**
 * CEA conference submission form backend (Google Apps Script).
 *
 * What it does for each submission:
 *  1. Saves the attached file to a Google Drive folder.
 *  2. Logs the submission as a row in a Google Sheet.
 *  3. Emails the committee with the abstract and the file attached.
 *  4. Emails the author a confirmation.
 *
 * It also keeps the visitor count shown in the site footer (see doGet).
 *
 * Emails go out one of two ways:
 *  - Relay (when the RELAY_KEY script property is set): one hand-off email
 *    goes to RELAY_TO with relay.json (and the paper) attached. A Power
 *    Automate flow in that Microsoft 365 mailbox sends both emails from
 *    the USF address and deletes the hand-off. See tools/POWER-AUTOMATE-RELAY.md.
 *  - Direct (no RELAY_KEY): Gmail sends both emails itself.
 *
 * Setup: see tools/SUBMISSION-FORM-SETUP.md in this repository.
 */

var COMMITTEE = ['vaselbehagh@usf.edu', 'dting@uwindsor.ca', 'TELab@uwindsor.ca'];
var CONFERENCE = 'CEA 2027';
var FOLDER_NAME = 'CEA 2027 Submissions';
var MAX_BYTES = 10 * 1024 * 1024;
var RELAY_TO = 'vaselbehagh@usf.edu';
var RELAY_SUBJECT = '[CEA-RELAY]';

function doPost(e) {
  try {
    var d = JSON.parse(e.postData.contents);
    var required = ['type', 'title', 'name', 'email', 'affiliation', 'abstract'];
    for (var i = 0; i < required.length; i++) {
      if (!d[required[i]] || String(d[required[i]]).trim() === '') throw new Error('Missing ' + required[i]);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) throw new Error('Bad email');

    var id = 'CEA27-' + Utilities.formatDate(new Date(), 'America/Toronto', 'MMdd-HHmmss');
    var folder = getFolder_();
    var blob = null, fileUrl = '';
    if (d.fileData) {
      var bytes = Utilities.base64Decode(d.fileData);
      if (bytes.length > MAX_BYTES) throw new Error('File too large');
      if (!/\.(pdf|docx?)$/i.test(d.fileName || '')) throw new Error('Bad file type');
      blob = Utilities.newBlob(bytes, d.fileType || 'application/octet-stream', id + ' - ' + d.fileName);
      var file = folder.createFile(blob);
      fileUrl = file.getUrl();
    }

    getSheet_(folder).appendRow([new Date(), id, d.type, d.title, d.name, d.email, d.affiliation,
      d.theme || '', d.coauthors || '', d.manuscriptId || '', d.student ? 'Yes' : 'No', d.abstract, fileUrl, d.mode || 'In person']);

    var rows = [
      ['Submission ID', id], ['Type', d.type], ['Presenting', d.mode || 'In person'], ['Title', d.title], ['Presenting author', d.name],
      ['Email', d.email], ['Affiliation', d.affiliation], ['Theme', d.theme || ''],
      ['Co-authors', d.coauthors || ''], ['Manuscript ID', d.manuscriptId || ''],
      ['Student award', d.student ? 'Yes' : 'No'], ['AI used only for language editing', d.aiConfirm ? 'Confirmed' : 'Not confirmed'], ['File', fileUrl ? fileUrl : 'None']
    ];
    var table = rows.map(function (r) {
      return '<tr><td style="padding:4px 12px 4px 0;color:#555"><b>' + esc_(r[0]) + '</b></td><td>' + esc_(r[1]) + '</td></tr>';
    }).join('');
    var html = '<table>' + table + '</table><h3>Abstract</h3><p style="white-space:pre-wrap">' + esc_(d.abstract) + '</p>';

    var committeeSubject = '[' + CONFERENCE + '] ' + d.type + ': ' + d.title;
    var authorSubject = CONFERENCE + ': we received your submission (' + id + ')';
    // Confirmation goes to the presenting author and every co-author; replies go to the whole committee.
    var authorList = authorRecipients_(d);
    var authorHtml = '<p>Dear ' + esc_(d.name) + (authorList.length > 1 ? ' and co-authors' : '') + ',</p><p>Thank you for your submission to the Cleaner Earth &amp; Atmosphere Conference. ' +
        'Here is a copy for your records. Please quote your submission ID in any correspondence.</p>' + html +
        '<p>Best regards,<br>CEA Organizing Committee<br>TELab@uwindsor.ca</p>';

    var key = relayKey_();
    if (key) {
      var relay = {
        key: key, id: id,
        committeeTo: COMMITTEE.join(';'), committeeSubject: committeeSubject, committeeHtml: html, committeeReplyTo: d.email,
        authorTo: authorList.join(';'), authorSubject: authorSubject, authorHtml: authorHtml, authorReplyTo: COMMITTEE.join(';'),
        hasFile: !!blob
      };
      var atts = [Utilities.newBlob(JSON.stringify(relay), 'application/json', 'relay.json')];
      if (blob) atts.push(blob);
      MailApp.sendEmail(RELAY_TO, RELAY_SUBJECT + ' ' + id, 'Automated hand-off for the CEA submission form. Power Automate deletes this message.', {
        name: CONFERENCE + ' relay', attachments: atts
      });
    } else {
      var opts = { htmlBody: html, replyTo: d.email, name: CONFERENCE + ' Submissions' };
      if (blob) opts.attachments = [blob];
      MailApp.sendEmail(COMMITTEE.join(','), committeeSubject, 'New submission ' + id, opts);
      MailApp.sendEmail(authorList.join(','), authorSubject, '', { name: CONFERENCE, replyTo: COMMITTEE.join(','), htmlBody: authorHtml });
    }

    return json_({ ok: true, id: id });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/**
 * Visitor counter. The website calls ?counter=visitors once per new visitor
 * (with &hit=1) and without hit to just read the total.
 */
var COUNTER_START = 0;

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.counter === 'visitors') {
    var props = PropertiesService.getScriptProperties();
    var n;
    if (p.hit === '1') {
      var lock = LockService.getScriptLock();
      lock.waitLock(10000);
      try {
        n = Number(props.getProperty('visitors') || COUNTER_START) + 1;
        props.setProperty('visitors', String(n));
      } finally {
        lock.releaseLock();
      }
    } else {
      n = Number(props.getProperty('visitors') || COUNTER_START);
    }
    return json_({ ok: true, visitors: n });
  }
  var k = relayKey_();
  if (k && e && e.parameter && e.parameter.testRelay === k) { testRelay(); return json_({ ok: true, test: 'relay hand-off sent' }); }
  return json_({ ok: true, service: CONFERENCE + ' submissions', relay: !!k });
}

function getFolder_() {
  var it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

function getSheet_(folder) {
  var name = FOLDER_NAME + ' log';
  var files = folder.getFilesByName(name);
  if (files.hasNext()) return SpreadsheetApp.open(files.next()).getSheets()[0];
  var ss = SpreadsheetApp.create(name);
  DriveApp.getFileById(ss.getId()).moveTo(folder);
  var sh = ss.getSheets()[0];
  sh.appendRow(['Received', 'ID', 'Type', 'Title', 'Presenting author', 'Email', 'Affiliation', 'Theme',
    'Co-authors', 'Manuscript ID', 'Student award', 'Abstract', 'File', 'Presenting']);
  sh.setFrozenRows(1);
  return sh;
}

/** Relay key: Script Property RELAY_KEY, or RELAY_KEY_LOCAL from relay-key.js (kept out of git, pushed only with clasp). */
function authorRecipients_(d) {
  var re = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
  var seen = {}, out = [];
  [d.email].concat(String(d.coauthorEmails || '').split(/[,;\s]+/)).forEach(function (e) {
    e = String(e || '').trim();
    if (e && re.test(e) && !seen[e.toLowerCase()] && out.length < 20) { seen[e.toLowerCase()] = true; out.push(e); }
  });
  return out;
}

function relayKey_() {
  var k = PropertiesService.getScriptProperties().getProperty('RELAY_KEY');
  if (k) return k;
  return (typeof RELAY_KEY_LOCAL !== 'undefined' && RELAY_KEY_LOCAL) ? RELAY_KEY_LOCAL : null;
}

function esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/** Run once to switch on the USF relay. Logs the key to paste into the Power Automate flow. */
function enableRelay() {
  var key = Utilities.getUuid();
  PropertiesService.getScriptProperties().setProperty('RELAY_KEY', key);
  Logger.log('RELAY_KEY = ' + key);
  return key;
}

/** Sends a fake hand-off to RELAY_TO (both emails come back to that inbox) to test the flow. */
function testRelay() {
  var key = relayKey_();
  if (!key) throw new Error('Run enableRelay first');
  var relay = { key: key, id: 'CEA27-TEST', committeeTo: RELAY_TO, committeeSubject: '[' + CONFERENCE + '] TEST committee copy',
    committeeHtml: '<p>Test committee email sent from the USF mailbox.</p>', committeeReplyTo: RELAY_TO,
    authorTo: RELAY_TO, authorSubject: CONFERENCE + ': TEST author confirmation', authorHtml: '<p>Test author confirmation.</p>',
    authorReplyTo: 'TELab@uwindsor.ca', hasFile: true };
  MailApp.sendEmail(RELAY_TO, RELAY_SUBJECT + ' CEA27-TEST', 'Automated test hand-off.', { name: CONFERENCE + ' relay',
    attachments: [Utilities.newBlob(JSON.stringify(relay), 'application/json', 'relay.json'),
                  Utilities.newBlob('Test attachment', 'text/plain', 'test-attachment.txt')] });
}

/** Run to go back to sending directly from Gmail. */
function disableRelay() {
  PropertiesService.getScriptProperties().deleteProperty('RELAY_KEY');
}

/** Run once from the editor to grant Drive, Sheets and Gmail permissions. */
function authorize() {
  getSheet_(getFolder_());
  MailApp.getRemainingDailyQuota();
}
