/**
 * Wellcon Expense — Google Sheet backend
 *
 * Paste this whole file into Extensions > Apps Script of your Google Sheet,
 * then Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 * See HOW-TO.md for the full steps.
 *
 * Also add an HTML file named "Report" (Report.html) to the same Apps Script project.
 * After pasting a new version: run setup() once, then
 * Deploy > Manage deployments > Edit > New version (the URL stays the same).
 *
 * Sheets created automatically (kept small: one row per person per day):
 *   Days        – THE main sheet. One row per employee per day: day status, km, expense and approval.
 *                 The last column holds trips, places and bill details (do not edit it).
 *   Day Status  – the statuses employees choose each day and what each one means (trip / expense / counts as)
 *   Policy      – Domestic Travel Policy per designation (DA, meeting, night, per km, km limits)
 *   Master      – Emp Code, Designation, HQ, ASM, RSM and DRSM of every employee (paste it from your master)
 *   Employees   – email <-> Emp Code link, and who may see whose report (Report Access = ALL for HR)
 *   CarRequests – requests to work by car (RC photo); each approval allows CAR_DAYS_PER_APPROVAL car days in that month
 *   Holidays    – dates on which nobody is marked on leave
 *   Users, Sessions (hidden) – logins (Sessions also keeps each phone's notification token)
 *
 * Push notifications (like WhatsApp): put the Firebase service account JSON in
 * Project Settings > Script Properties as FCM_SERVICE_ACCOUNT. Without it everything works, just no push.
 */

var TZ = 'Asia/Kolkata';
var WORK_STATUSES = ['HQ', 'EX-HQ', 'OS'];
var BILL_FOLDER = 'Trip Tracker Bills';          // Google Drive folder for bill, meter and RC photos
var CAR_DAYS_PER_APPROVAL = 8;                   // one car approval = this many car working days in that month
var CACHE_SECONDS = 120;                         // Master / Policy / Employees are cached this long (faster)

var OTP_MINUTES = 10;          // OTP is valid for 10 minutes
var OTP_RESEND_SECONDS = 60;   // wait before sending another OTP
var MAX_OTP_TRIES = 5;
var MAX_PIN_TRIES = 5;
var APP_NAME = 'Wellcon Expense';

var HEADERS = {
  Days: ['Date', 'Emp Code', 'Emp Name', 'Designation', 'HQ', 'Day Status', 'Working Status', 'Travel Mode', 'KM',
         'Rate (per km)', 'Travel Fare', 'DA', 'Meeting Allowance', 'Night Travel', 'Bills', 'Grand Total', 'Working With',
         'Expense Status', 'Approver', 'Remark', 'Email', 'Details (app data, do not edit)'],
  'Day Status': ['Status', 'Needs Trip', 'Expense', 'Counts As'],
  Users: ['Email', 'PIN Hash', 'Salt', 'Registered At', 'Last Login', 'Device'],
  Sessions: ['Token Hash', 'Email', 'Device', 'Logged In At', 'Last Seen', 'Push Token'],
  Employees: ['Email', 'Emp Code', 'Emp Name', 'Designation', 'HQ', 'Travel Mode',
              'Manager Email', 'Report Access', 'HQ Lat', 'HQ Lng', 'Linked At', 'RC Photo'],
  Policy: ['Designation', 'Group', 'Bike (per km)', 'Car Diesel (per km)', 'Car CNG (per km)', 'Car Petrol (per km)',
           'DA HQ', 'DA EX-HQ', 'DA Outstation', 'Meeting Allowance',
           'Night Travel', 'Max KM per day', 'Max KM per month'],
  Master: ['Emp Code', 'Emp Name', 'Designation', 'HQ', 'ASM Code', 'ASM Name', 'RSM Code', 'RSM Name', 'Email (optional)',
           'DRSM Code', 'DRSM Name'],
  CarRequests: ['Request ID', 'Email', 'Emp Code', 'Name', 'Designation', 'Month', 'RC Photo', 'Requested At',
                'Approver Code', 'Approver', 'Status', 'Decided By', 'Decided At', 'Remark'],
  Holidays: ['Date', 'Holiday']
};

// Column positions in the Days sheet (0 = column A)
// Trips, places, bill details, times and who decided are kept in the Details column (JSON), so the sheet stays short.
var D = { date: 0, empCode: 1, name: 2, desig: 3, hq: 4, dayStatus: 5, ws: 6, mode: 7, km: 8, rate: 9, fare: 10, da: 11,
          meet: 12, night: 13, bills: 14, total: 15, withName: 16, exStatus: 17, approver: 18, remark: 19, email: 20,
          details: 21 };

/**
 * Day statuses. Needs Trip = the day is tracked with START TRIP.
 * Expense: Full = km, fare, DA by HQ / EX-HQ / OS and allowances; DA HQ = only DA for HQ (no trip needed); None = no expense.
 * Counts As: Present / Leave / Off (for the attendance count).
 */
var DEFAULT_STATUSES = [
  ['Working', 'Yes', 'Full', 'Present'],
  ['Transit', 'Yes', 'Full', 'Present'],
  ['Day Meeting', 'Yes', 'Full', 'Present'],
  ['HQ Meeting', 'Yes', 'Full', 'Present'],
  ['Stockist Meeting', 'Yes', 'Full', 'Present'],
  ['Work But Zero Calls', 'Yes', 'Full', 'Present'],
  ['In House Meeting', 'No', 'DA HQ', 'Present'],
  ['WFH', 'No', 'None', 'Present'],
  ['Off Duty', 'No', 'None', 'Off'],
  ['Holiday', 'No', 'None', 'Off'],
  ['Leave', 'No', 'None', 'Leave'],
  ['Compensatory Leave', 'No', 'None', 'Leave']
];

// Domestic Travel Policy (Annexure-I). Car: Diesel/CNG and Petrol rates as in the old Expense Report page.
var DEFAULT_POLICY = [
  ['TVSO',    'VSO', 3.65, 6.75, 6.75, 7.75, 150, 200,  700, 100, 100, 150, 2400],
  ['VSO',     'VSO', 3.65, 6.75, 6.75, 7.75, 175, 275,  850, 150, 100, 150, 2400],
  ['TDE',     'VSO', 3.65, 6.75, 6.75, 7.75, 175, 275,  850, 150, 100, 150, 2400],
  ['Sr. VSO', 'VSO', 3.65, 6.75, 6.75, 7.75, 200, 300, 1000, 175, 100, 150, 2400],
  ['TDM',     'ASM', 3.65, 8.75, 8.75, 8.75, 250, 350,  550, 225, 125, '', ''],
  ['ASM',     'ASM', 3.65, 8.75, 8.75, 8.75, 275, 375,  600, 250, 150, '', ''],
  ['Sr. ASM', 'ASM', 3.65, 8.75, 8.75, 8.75, 300, 400,  600, 275, 175, '', '']
];

// ---------------------------------------------------------------- entry points

function doPost(e) {
  var out;
  MEMO = {};
  try {
    var req = JSON.parse(e.postData.contents);
    switch (req.action) {
      case 'requestOtp': out = requestOtp(req); break;
      case 'verifyOtp':  out = verifyOtp(req); break;
      case 'pin':        out = pinLogin(req); break;
      case 'uploadTrip': out = uploadTrip(req); break;
      case 'me':         out = me(req); break;
      case 'checkEmail': out = checkEmail(req); break;
      case 'loginPin':   out = loginPin(req); break;
      case 'config':      out = withSession(req, config); break;
      case 'linkEmployee':out = withSession(req, linkEmployee); break;
      case 'attendance':  out = withSession(req, saveAttendance); break;
      case 'setStatus':   out = withSession(req, setStatus); break;
      case 'pushToken':   out = withSession(req, savePushToken); break;
      case 'pushTest':    out = withSession(req, pushTest); break;
      case 'inbox':       out = withSession(req, inbox); break;
      case 'webPushKey':  out = withSession(req, webPushKey); break;
      case 'webPushOn':   out = withSession(req, webPushOn); break;
      case 'webInbox':    out = withSession(req, webInbox); break;
      case 'report':      out = withSession(req, report); break;
      case 'saveExpense': out = withSession(req, saveExpense); break;
      case 'decide':      out = withSession(req, decide); break;
      case 'carRequest':  out = withSession(req, carRequest); break;
      case 'teamReport':  out = withSession(req, teamReport); break;
      case 'exportSheet': out = withSession(req, exportSheet); break;
      case 'logout':      out = withSession(req, logout); break;
      case 'editExpense': out = withSession(req, editExpense); break;
      case 'documents':   out = withSession(req, documents); break;
      case 'photo':       out = withSession(req, photo); break;
      default:           out = err('Unknown action');
    }
  } catch (ex) {
    out = err('Server error: ' + ex.message);
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Opening the web app URL in a browser shows the report page (same email + PIN as the app). */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Report')
    .setTitle(APP_NAME + ' Report')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Called by the report page in the browser (admin / manager screen on a computer). */
function webCall(action, req) {
  MEMO = {};
  try {
    if (action === 'loginPin') return loginPin(req);
    if (action === 'requestOtp') return requestOtp(req);     // first time on a computer, or forgot PIN
    if (action === 'verifyOtp') return verifyOtp(req);
    if (action === 'pin') return pinLogin(req);
    if (action === 'report') return withSession(req, report);
    if (action === 'decide') return withSession(req, decide);
    if (action === 'teamReport') return withSession(req, teamReport);
    if (action === 'logout') return withSession(req, logout);
    if (action === 'editExpense') return withSession(req, editExpense);
    if (action === 'documents') return withSession(req, documents);
    if (action === 'photo') return withSession(req, photo);
    if (action === 'exportSheet') return withSession(req, exportSheet);
    return err('Unknown action');
  } catch (ex) {
    return err('Server error: ' + ex.message);
  }
}

function withSession(req, fn) {
  var s = findSession(req.token);
  if (!s) return { ok: false, auth: false, error: 'Logged out. Please log in again' };
  s.token = req.token;
  return fn(req, s);
}

/** Run this once from the editor to create the sheets and grant permissions. */
function setup() {
  ensureSheets(true);
  MailApp.getRemainingDailyQuota();
  billFolder();
  Logger.log('Setup done. Now Deploy > New deployment > Web app.');
}

// ---------------------------------------------------------------- login

function requestOtp(req) {
  var email = normEmail(req.email);
  if (!email) return err('Please enter a valid email address');
  var cache = CacheService.getScriptCache();
  if (cache.get('wait_' + email)) return err('Please wait a minute before requesting another OTP');

  var otp = String(Math.floor(100000 + Math.random() * 900000));
  cache.put('otp_' + email, JSON.stringify({ h: hash(otp, email), tries: 0 }), OTP_MINUTES * 60);
  cache.put('wait_' + email, '1', OTP_RESEND_SECONDS);

  MailApp.sendEmail({
    to: email,
    subject: APP_NAME + ' login code: ' + otp,
    htmlBody:
      '<div style="font-family:Arial,sans-serif;font-size:15px">' +
      '<p>Your ' + APP_NAME + ' login code is:</p>' +
      '<p style="font-size:30px;font-weight:bold;letter-spacing:6px">' + otp + '</p>' +
      '<p>It is valid for ' + OTP_MINUTES + ' minutes. If you did not request it, ignore this email.</p>' +
      '</div>'
  });
  return { ok: true };
}

function verifyOtp(req) {
  var email = normEmail(req.email);
  var cache = CacheService.getScriptCache();
  var raw = email && cache.get('otp_' + email);
  if (!raw) return err('OTP expired. Please request a new one');
  var st = JSON.parse(raw);
  if (st.tries >= MAX_OTP_TRIES) {
    cache.remove('otp_' + email);
    return err('Too many wrong attempts. Please request a new OTP');
  }
  if (hash(String(req.otp || '').trim(), email) !== st.h) {
    st.tries++;
    cache.put('otp_' + email, JSON.stringify(st), OTP_MINUTES * 60);
    return err('Wrong OTP (' + (MAX_OTP_TRIES - st.tries) + ' tries left)');
  }
  cache.remove('otp_' + email);
  var vt = Utilities.getUuid();
  cache.put('vt_' + vt, JSON.stringify({ email: email, tries: 0 }), 15 * 60);
  return { ok: true, verifyToken: vt, hasPin: !!findUser(email) };
}

/** After OTP: create PIN (new user / reset) or check PIN (existing user). Returns session token. */
function pinLogin(req) {
  var cache = CacheService.getScriptCache();
  var raw = cache.get('vt_' + req.verifyToken);
  if (!raw) return err('Session expired. Please start again');
  var vt = JSON.parse(raw);
  var email = vt.email;
  var pin = String(req.pin || '');
  if (!/^\d{4}$/.test(pin)) return err('PIN must be 4 digits');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSheets();
    var users = sheet('Users');
    var u = findUser(email);
    var now = new Date();
    if (!u || req.reset === true) {
      var salt = Utilities.getUuid();
      var row = [email, hash(pin, salt), salt, u ? u.values[3] : now, now, req.device || ''];
      if (u) users.getRange(u.row, 1, 1, row.length).setValues([row]);
      else users.appendRow(row);
    } else {
      if (hash(pin, u.values[2]) !== u.values[1]) {
        vt.tries++;
        if (vt.tries >= MAX_PIN_TRIES) {
          cache.remove('vt_' + req.verifyToken);
          return err('Too many wrong PINs. Please start again with a new OTP');
        }
        cache.put('vt_' + req.verifyToken, JSON.stringify(vt), 15 * 60);
        return err('Wrong PIN (' + (MAX_PIN_TRIES - vt.tries) + ' tries left)');
      }
      users.getRange(u.row, 5, 1, 2).setValues([[now, req.device || '']]);
    }
    cache.remove('vt_' + req.verifyToken);
    var token = Utilities.getUuid() + Utilities.getUuid();
    saveSession(hash(token, 'session'), email, req.device || '', now);
    return { ok: true, token: token, email: email };
  } finally {
    lock.releaseLock();
  }
}

/** Does this email already have a PIN? */
function checkEmail(req) {
  var email = normEmail(req.email);
  if (!email) return err('Please enter a valid email address');
  return { ok: true, registered: !!findUser(email) };
}

/** Returning user: email + PIN, no OTP. Locked for 15 minutes after too many wrong PINs. */
function loginPin(req) {
  var email = normEmail(req.email);
  var pin = String(req.pin || '');
  if (!email) return err('Please enter a valid email address');
  if (!/^\d{4}$/.test(pin)) return err('PIN must be 4 digits');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var cache = CacheService.getScriptCache();
    var key = 'pin_' + email;
    var tries = Number(cache.get(key) || 0);
    if (tries >= MAX_PIN_TRIES) return err('Too many wrong PINs. Try again after 15 minutes or use Forgot PIN');
    var u = findUser(email);
    if (!u || hash(pin, u.values[2]) !== u.values[1]) {
      cache.put(key, String(tries + 1), 15 * 60);
      return err('Wrong email or PIN (' + (MAX_PIN_TRIES - tries - 1) + ' tries left)');
    }
    cache.remove(key);
    ensureSheets();
    var now = new Date();
    sheet('Users').getRange(u.row, 5, 1, 2).setValues([[now, req.device || 'Web']]);
    var token = Utilities.getUuid() + Utilities.getUuid();
    saveSession(hash(token, 'session'), email, req.device || 'Web', now);
    return { ok: true, token: token, email: email };
  } finally {
    lock.releaseLock();
  }
}

/** Ends this login: the token no longer works (other phones / computers stay logged in) */
function logout(req, s) {
  CacheService.getScriptCache().remove('ses_' + hash(req.token, 'session'));
  var row = sessionRow(s);
  if (row) {
    var cell = sheet('Sessions').getRange(row, 1), left = str(cell.getValue()).split(' ').filter(function (k) { return k && k !== s.h; });
    if (left.length) {                                               // still logged in on another computer
      cell.setValue(left.join(' '));
      sheet('Sessions').getRange(row, 6).setValue('');
    }
    else sheet('Sessions').getRange(row, 1, 1, 6).setValues([['', s.email, s.device, '', 'Logged out ' +
      Utilities.formatDate(new Date(), TZ, 'dd-MM-yyyy HH:mm'), '']]);
  }
  return { ok: true };
}

function me(req) {
  var s = findSession(req.token);
  if (!s) return { ok: false, auth: false, error: 'Logged out. Please log in again' };
  return { ok: true, email: s.email };
}

// ---------------------------------------------------------------- trips

function uploadTrip(req) {
  var s = findSession(req.token);
  if (!s) return { ok: false, auth: false, error: 'Logged out. Please log in again' };
  s.token = req.token;
  var t = req.trip;
  if (!t || !t.start || !t.end) return err('Bad trip data');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSheets();
    var date = dayKey(new Date(t.start));
    var f = findDay(s.email, date), v = f ? f.v : newDay(s.email, date), det = details(v);
    // Already uploaded? (e.g. phone retried) -> don't add twice
    if (det.trips.some(function (x) { return x.start === t.start; })) return { ok: true, duplicate: true };

    var stops = (t.stops || []).filter(function (st) { return st && st.length >= 4; });
    // GPS km, with every stretch where GPS was off replaced by the road distance
    var gaps = (t.gaps || []).filter(function (g) {
      return g && g.length >= 5 && g.slice(0, 5).every(function (x) { return isFinite(Number(x)); });
    });
    var straight = 0, road = 0;
    gaps.slice(0, MAX_GAPS).forEach(function (g) { straight += Number(g[4]); road += roadMeters(g); });

    var waypoints = [];
    if (t.startLat != null) waypoints.push(t.startLat + ',' + t.startLng);
    stops.slice(0, 8).forEach(function (st) { waypoints.push(st[0] + ',' + st[1]); });
    if (t.endLat != null) waypoints.push(t.endLat + ',' + t.endLng);

    var roadKm = r2((Number(t.km) || 0) + (road - straight) / 1000);
    det.trips.push({
      start: Number(t.start), end: Number(t.end), km: r2(t.km), roadKm: roadKm, dayExtra: 1,
      auto: !!t.auto, startLat: num(t.startLat), startLng: num(t.startLng), endLat: num(t.endLat), endLng: num(t.endLng),
      startPlace: t.startLat != null ? place(t.startLat, t.startLng) : '',
      endPlace: t.endLat != null ? place(t.endLat, t.endLng) : '',
      route: waypoints.length >= 2 ? 'https://www.google.com/maps/dir/' + waypoints.join('/') : '',
      stops: stops.map(function (st) {
        return { lat: Number(st[0]), lng: Number(st[1]), start: Number(st[2]), end: Number(st[3]), place: place(st[0], st[1]) };
      })
    });
    det.trips.sort(function (a, b) { return a.start - b.start; });
    if (!str(v[D.dayStatus])) v[D.dayStatus] = 'Working';   // a trip without a chosen status is a working day
    summarize(v, det);
    writeDay(f && f.rowNo, v, det);
    touchSession(s);
    return { ok: true, km: roadKm };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- Days sheet (one row per person per day)

function dayId(email, date) { return email + '|' + date; }

/** The row of this person and date, or null. Reads only the Date and Email columns, so it stays fast. */
function findDay(email, date) {
  var sh = sheet('Days'), n = sh.getLastRow();
  if (n < 2) return null;
  var dates = sh.getRange(2, D.date + 1, n - 1, 1).getValues(), mails = sh.getRange(2, D.email + 1, n - 1, 1).getValues();
  for (var i = dates.length - 1; i >= 0; i--) {
    if (normEmail(mails[i][0]) === email && dayKey(dates[i][0]) === date)
      return { rowNo: i + 2, v: sh.getRange(i + 2, 1, 1, HEADERS.Days.length).getValues()[0] };
  }
  return null;
}
function rowId(v) { return dayId(normEmail(v[D.email]), dayKey(v[D.date])); }

function newDay(email, date) {
  var v = HEADERS.Days.map(function () { return ''; });
  v[D.date] = fromDayKey(date); v[D.email] = email;
  var e = employee(email);
  if (e && e.empCode) {
    var p = publicProfile(e, false);
    v[D.empCode] = p.empCode; v[D.name] = p.name; v[D.desig] = p.designation; v[D.hq] = p.hq;
  }
  return v;
}

function details(v) {
  try {
    var o = JSON.parse(str(v[D.details]) || '{}');
    o.trips = o.trips || []; o.bills = o.bills || [];
    return o;
  } catch (e) {
    return { trips: [], bills: [] };
  }
}

/** Places visited on the day (short names), from the trip details */
function placesOf(det) {
  var T = det.trips, first = T.length ? shortPlace(T[0].startPlace) : '', out = [];
  T.forEach(function (t) {
    (t.stops || []).forEach(function (st) { out.push(shortPlace(st.place)); });
    out.push(shortPlace(t.endPlace));
  });
  out = out.filter(function (p, i) { return p && out.indexOf(p) === i; });
  if (out.length > 1) out = out.filter(function (p) { return p !== first; });
  return out.slice(0, 6).join(', ');
}
function routeOf(det) { var T = det.trips; return T.length ? T[T.length - 1].route || '' : ''; }

/** The KM column shows the trip km as soon as trips arrive (before the expense is filled) */
function summarize(v, det) {
  if (!str(v[D.exStatus])) v[D.km] = det.trips.length ? dayKm(det.trips).km : '';
}

function writeDay(rowNo, v, det) {
  if (det) v[D.details] = JSON.stringify(det);
  var sh = sheet('Days'), r = rowNo || sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, v.length).setValues([v]);
  if (!rowNo) sh.getRange(r, D.date + 1).setNumberFormat('dd-MM-yyyy');
  return r;
}

/** All rows from..to. Reads the Date column first and then only the block of rows in range. */
function daysBetween(from, to) {
  var sh = sheet('Days'), n = sh.getLastRow();
  if (n < 2) return [];
  var dates = sh.getRange(2, D.date + 1, n - 1, 1).getValues(), lo = -1, hi = -1;
  for (var i = 0; i < dates.length; i++) {
    var d = dayKey(dates[i][0]);
    if (d >= from && d <= to) { if (lo < 0) lo = i; hi = i; }
  }
  if (lo < 0) return [];
  return sh.getRange(lo + 2, 1, hi - lo + 1, HEADERS.Days.length).getValues().filter(function (v) {
    var d = dayKey(v[D.date]); return d >= from && d <= to;
  });
}

function monthRows(email, mon) {
  return daysBetween(mon + '-01', mon + '-31').filter(function (v) { return normEmail(v[D.email]) === email; });
}

/** Rows waiting for approval (any date). Reads the Expense Status column first. */
function waitingDays() {
  var sh = sheet('Days'), n = sh.getLastRow();
  if (n < 2) return [];
  var st = sh.getRange(2, D.exStatus + 1, n - 1, 1).getValues(), idx = [];
  for (var i = 0; i < st.length; i++) if (st[i][0] === 'Submitted') idx.push(i);
  if (!idx.length) return [];
  if (idx.length <= 40) return idx.map(function (i) { return sh.getRange(i + 2, 1, 1, HEADERS.Days.length).getValues()[0]; });
  return sh.getRange(idx[0] + 2, 1, idx[idx.length - 1] - idx[0] + 1, HEADERS.Days.length).getValues()
    .filter(function (v) { return v[D.exStatus] === 'Submitted'; });
}

/** Day statuses from the "Day Status" sheet */
function statusList() {
  return cachedRows('Day Status').filter(function (r) { return str(r[0]); }).map(function (r) {
    return { name: str(r[0]), needsTrip: /^y/i.test(str(r[1])), expense: str(r[2]) || 'None', countsAs: str(r[3]) || 'Present' };
  });
}
function statusRule(name) {
  return statusList().filter(function (x) { return x.name.toLowerCase() === str(name).toLowerCase(); })[0] || null;
}

// ---------------------------------------------------------------- expense calculation
// The block between the CALC markers is identical in Report.html. Change both together.

// CALC-START
var HQ_LIMIT_KM = 20;   // day km up to this = HQ, more = EX-HQ
var OS_AWAY_KM = 20;    // day ended farther than this from the HQ location = OS (outstation)

var TA_ON_HQ = true;      // true = travel fare (km x rate) on every working day, also HQ. false = no TA on HQ days
var KM_SOURCE = 'GPS';   // km come from GPS (road corrected). Meter readings are not used.
var METER_DIFF_PCT = 20; // meter and GPS differ by more than this % (and 3 km) -> shown as a warning

function r2(v) { return Math.round((Number(v) || 0) * 100) / 100; }
function has(v) { return v !== '' && v !== null && v !== undefined && isFinite(Number(v)); }

/** Extra km for the total of a day (all its trips together). Same table in TripStore.kt and ios/trip.js. */
function extraKm(km) {
  km = Number(km) || 0;
  return km > 100 ? 15 : km >= 70 ? 7 : km >= 50 ? 5 : km >= 25 ? 2 : 0;
}

/** GPS km of a trip (road corrected when the server has done it) */
function tripGpsKm(t) { return r2(has(t.roadKm) ? t.roadKm : t.km); }

/** trips = [{km, roadKm, meterKm}] of one day */
function dayKm(trips) {
  var gps = 0, meter = 0, allMeter = trips.length > 0;
  trips.forEach(function (t) {
    gps += tripGpsKm(t);
    if (has(t.meterKm)) meter += Number(t.meterKm); else allMeter = false;
  });
  // The extra km come once, on the day's total. Days from before this rule (no mark on the trips) stay as they were.
  var extra = trips.some(function (t) { return t.dayExtra || has(t.extraKm); }) ? extraKm(gps) : 0;
  gps = Math.round(gps + extra);               // km are claimed in whole numbers (rounded off)
  meter = allMeter ? Math.round(meter) : null;
  var useMeter = KM_SOURCE === 'METER' && meter !== null;
  return { km: useMeter ? meter : gps, gps: gps, extra: useMeter ? 0 : extra, meter: meter, source: useMeter ? 'Meter' : 'GPS',
           warn: meter !== null && Math.abs(meter - gps) > Math.max(3, gps * METER_DIFF_PCT / 100) };
}

/** km = total of the day, endAwayKm = straight-line distance from HQ where the day ended (null = unknown) */
function autoWorkingStatus(km, endAwayKm) {
  if (endAwayKm !== null && endAwayKm !== undefined && endAwayKm > OS_AWAY_KM) return 'OS';
  return km > HQ_LIMIT_KM ? 'EX-HQ' : 'HQ';
}

/** pol = the person's row of the Policy sheet (see policyFor) */
function farePerKm(pol, mode) {
  var m = String(mode || '').toLowerCase().replace(/\s/g, '');
  var key = { 'bike': 'bike', 'car(diesel)': 'carDiesel', 'car(cng)': 'carCng', 'car(petrol)': 'carPetrol' }[m];
  return key && pol ? Number(pol[key]) || 0 : 0;
}

/** DA for the day, from the Policy sheet */
function daFor(pol, ws) {
  if (!pol) return null;
  var v = pol[{ 'HQ': 'daHQ', 'EX-HQ': 'daEXHQ', 'OS': 'daOS' }[ws]];
  return has(v) ? Number(v) : null;
}

/** i = {km, travelMode, workingStatus, meeting, night, publicTransport, bills: [{amt}]} */
function calcExpense(i, pol) {
  var ta = i.workingStatus !== 'HQ' || TA_ON_HQ;           // Policy: no TA for local (HQ) working
  var pt = i.travelMode === 'Public Transport';
  var fare = ta && !pt ? r2(Math.round(Number(i.km) || 0) * farePerKm(pol, i.travelMode)) : 0;
  var pub = ta && pt ? r2(i.publicTransport) : 0;
  var da = daFor(pol, i.workingStatus);
  var meet = i.meeting && pol ? r2(pol.meeting) : 0;
  var night = i.night && pol ? r2(pol.night) : 0;
  var bills = r2((i.bills || []).reduce(function (a, b) { return a + (Number(b.amt) || 0); }, 0));
  return { travelFare: fare, publicTransport: pub, da: da, meetingAllow: meet, nightTravel: night, billsTotal: bills,
           noTA: !ta, grandTotal: r2(fare + pub + (da || 0) + meet + night + bills) };
}

/**
 * Travel fare after the approver corrected the km. The rate stays the one of the claim (Policy rate if it has none).
 * i = {km, oldKm, fare, rate, travelMode, workingStatus}; when the km are not changed, the fare stays as claimed.
 */
function editedFare(i, pol) {
  var km = Number(i.km) || 0, rate = Number(i.rate) || farePerKm(pol, i.travelMode);
  if (km === (Number(i.oldKm) || 0)) return { km: km, rate: Number(i.rate) || 0, fare: r2(i.fare) };
  km = Math.round(km);
  var fare = i.travelMode !== 'Public Transport' && (i.workingStatus !== 'HQ' || TA_ON_HQ) ? r2(km * rate) : 0;
  return { km: km, rate: fare ? rate : 0, fare: fare };
}

/** Policy km limits: travel beyond needs approval from the Regional Head */
function limitNotes(pol, km, monthKm) {
  var n = [];
  if (pol && has(pol.maxDay) && km > Number(pol.maxDay))
    n.push('Today ' + r2(km) + ' km. The policy limit is ' + pol.maxDay + ' km per day, so Regional Head approval is needed.');
  if (pol && has(pol.maxMonth) && monthKm > Number(pol.maxMonth))
    n.push('This month ' + r2(monthKm) + ' km. The policy limit is ' + pol.maxMonth + ' km per month, so approval is needed.');
  return n;
}
// CALC-END

var TRAVEL_MODES = ['Bike', 'Car (Diesel)', 'Car (CNG)', 'Car (Petrol)', 'Public Transport'];

// ---------------------------------------------------------------- employees

function employees() {
  return cachedRows('Employees').map(function (v, i) {
    return {
      row: i + 2, email: normEmail(v[0]), empCode: str(v[1]), name: str(v[2]), designation: str(v[3]),
      hq: str(v[4]), travelMode: str(v[5]), manager: normEmail(v[6]), access: str(v[7]).toUpperCase(),
      hqLat: v[8] === '' ? null : Number(v[8]), hqLng: v[9] === '' ? null : Number(v[9]), rcPhoto: str(v[11])
    };
  }).filter(function (e) { return e.email; });
}

function employee(email) {
  return employees().filter(function (e) { return e.email === email; })[0] || null;
}

function normDesig(d) { return str(d).toLowerCase().replace(/[\s.]/g, ''); }

/** Master sheet, by Emp Code (lower case) */
function masterMap() {
  var out = {};
  cachedRows('Master').forEach(function (v) {
    var code = str(v[0]);
    if (code) out[code.toLowerCase()] = { empCode: code, name: str(v[1]), designation: str(v[2]), hq: str(v[3]),
      asmCode: str(v[4]), asmName: str(v[5]), rsmCode: str(v[6]), rsmName: str(v[7]), email: normEmail(v[8]),
      drsmCode: str(v[9]), drsmName: str(v[10]) };
  });
  return out;
}

function policyFor(designation) {
  ensureSheets();                                          // the columns below are those of the current layout
  var d = normDesig(designation);
  var hit = cachedRows('Policy').filter(function (r) { return d && normDesig(r[0]) === d; })[0];
  if (!hit) return null;
  return { designation: str(hit[0]), group: str(hit[1]), bike: hit[2], carDiesel: hit[3], carCng: hit[4], carPetrol: hit[5],
           daHQ: hit[6], daEXHQ: hit[7], daOS: hit[8], meeting: hit[9], night: hit[10],
           maxDay: hit[11], maxMonth: hit[12] };
}

/** ASM / RSM of an employee, from the Master sheet */
function teamOf(code, master) {
  var m = (master || masterMap())[str(code).toLowerCase()] || {};
  return { asmCode: m.asmCode || '', asmName: m.asmName || '', rsmCode: m.rsmCode || '', rsmName: m.rsmName || '' };
}

/**
 * Who this person can select under "Working with": their own ASM / DRSM / RSM, and everyone in their team
 * (an ASM sees his VSOs, an RSM his ASMs and VSOs).
 */
function withOptions(code, master) {
  master = master || masterMap();
  var my = str(code).toLowerCase(), m = master[my] || {}, out = [], seen = {};
  var add = function (c, name, role, senior) {
    if (!c || seen[c.toLowerCase()] || c.toLowerCase() === my) return;
    seen[c.toLowerCase()] = 1; out.push({ code: c, name: name || c, role: role, senior: senior });
  };
  add(m.asmCode, m.asmName, 'ASM', true); add(m.drsmCode, m.drsmName, 'DRSM', true); add(m.rsmCode, m.rsmName, 'RSM', true);
  Object.keys(master).forEach(function (k) {
    var t = master[k];
    if ([t.asmCode, t.drsmCode, t.rsmCode].some(function (c) { return str(c).toLowerCase() === my; })) add(t.empCode, t.name, t.designation || '', false);
  });
  var team = out.filter(function (o) { return !o.senior; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  return out.filter(function (o) { return o.senior; }).concat(team.slice(0, 300));
}

/**
 * Two people who worked together on a day: only one of them may claim that day.
 * Returns the message if someone else already claimed it (and it is not rejected), else ''.
 */
function jointClash(email, myCode, date, codes, rows) {
  var my = str(myCode).toLowerCase();
  var want = codes.map(function (c) { return str(c).toLowerCase(); }), msg = '';
  (rows || daysBetween(date, date)).some(function (v) {
    if (normEmail(v[D.email]) === email || dayKey(v[D.date]) !== date) return false;
    var st = str(v[D.exStatus]);
    if (st !== 'Submitted' && st !== 'Approved') return false;
    var their = (details(v).with || []).map(function (c) { return str(c).toLowerCase(); });
    if (want.indexOf(str(v[D.empCode]).toLowerCase()) < 0 && their.indexOf(my) < 0) return false;
    msg = 'This day is already claimed by ' + str(v[D.name]) + ' (' + str(v[D.desig]) + '). You worked together, so only one of you can claim ' + niceDay(date) + '.';
    return true;
  });
  return msg;
}

/** full = also policy and ASM / RSM (only needed for the person's own expense form) */
function publicProfile(e, full, master) {
  if (!e || !e.empCode) return null;
  var m = (master || masterMap())[e.empCode.toLowerCase()] || {};
  var p = { email: e.email, empCode: e.empCode, name: m.name || e.name, designation: m.designation || e.designation,
            hq: m.hq || e.hq, travelMode: e.travelMode, hqLat: e.hqLat, hqLng: e.hqLng };
  if (full) {
    p.policy = policyFor(p.designation);
    var t = teamOf(e.empCode, master);
    p.asmName = t.asmName; p.rsmName = t.rsmName;
    p.withList = withOptions(e.empCode, master);
    p.approver = approverNames(e.empCode, master || masterMap());
  }
  return p;
}

/** First time only: the person types the Emp Code, everything else comes from the Master (or expense) sheet. */
function linkEmployee(req, s) {
  var code = str(req.empCode);
  if (!code) return err('Enter your Emp Code');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSheets();
    var list = employees();
    var mine = list.filter(function (e) { return e.email === s.email; })[0];
    if (mine && mine.empCode) return err('Already linked to ' + mine.empCode + '. Ask the admin to change it');
    if (list.some(function (e) { return e.empCode.toLowerCase() === code.toLowerCase(); }))
      return err('This Emp Code is already linked to another email. Please contact the admin');
    var hit = null, m = masterMap()[code.toLowerCase()];
    if (m) {
      if (m.email && m.email !== s.email) return err('The Master sheet has a different email for this Emp Code. Please contact the admin');
      hit = [m.empCode, m.name, m.designation, m.hq];
    }
    if (!hit) return err('This Emp Code is not in the Master sheet. Ask the admin to add it');
    var row = [s.email, hit[0], hit[1], hit[2], hit[3], '', mine ? mine.manager : '', mine ? mine.access : '', '', '', new Date()];
    var sh = sheet('Employees');
    sh.getRange(mine ? mine.row : sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);
    dropCache('Employees');
    return config(req, s);
  } finally {
    lock.releaseLock();
  }
}

function holidays() {
  return cachedRows('Holidays').map(function (r) { return dayKey(r[0]); }).filter(String);
}

function config(req, s) {
  ensureSheets();
  return { ok: true, email: s.email, profile: publicProfile(employee(s.email), true), holidays: holidays(), statuses: statusList() };
}

// ---------------------------------------------------------------- attendance

/**
 * From the phone: req.days = [{date, status: Present|Late|Leave|Off, dayStatus, startedAt}].
 * Nothing is marked by itself: Leave counts only when the person chose a leave status. Older app versions
 * still send an automatic Leave at 9:30; it is ignored, and a day with nothing chosen gets no row.
 */
function saveAttendance(req, s) {
  var names = statusList().map(function (x) { return x.name; });
  var days = (req.days || []).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d.date); });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSheets();
    days.forEach(function (d) {
      var chosen = names.indexOf(d.dayStatus) >= 0 ? statusRule(d.dayStatus) : null, st = str(d.status);
      if (['Present', 'Late', 'Leave', 'Off'].indexOf(st) < 0 || (st === 'Leave' && !(chosen && chosen.countsAs === 'Leave'))) st = '';
      if (!st && !chosen) return;
      var f = findDay(s.email, d.date), v = f ? f.v : newDay(s.email, d.date), det = details(v), changed = !f;
      if (st && det.att !== st) { det.att = st; changed = true; }
      if (!st && chosen.countsAs === 'Present' && (det.att === 'Leave' || det.att === 'Off') && !lockedDay(v)) { delete det.att; changed = true; }
      if (names.indexOf(d.dayStatus) >= 0 && v[D.dayStatus] !== d.dayStatus && !lockedDay(v)) {
        v[D.dayStatus] = d.dayStatus; det.statusAt = Date.now(); changed = true;
      }
      if (d.startedAt && !det.startedAt) { det.startedAt = Number(d.startedAt); changed = true; }
      if (changed) writeDay(f && f.rowNo, v, det);
    });
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/** An approved or waiting expense fixes the day status */
function lockedDay(v) { return v[D.exStatus] === 'Approved'; }

/** From the report page: change the status of one day. req = {date, dayStatus} */
function setStatus(req, s) {
  var rule = statusRule(req.dayStatus), date = str(req.date);
  if (!rule) return err('Choose a status');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd')) return err('Bad date');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSheets();
    var f = findDay(s.email, date), v = f ? f.v : newDay(s.email, date), det = details(v);
    if (lockedDay(v)) return err('The expense of this day is approved, the status can no longer be changed');
    applyStatus(v, det, rule);
    writeDay(f && f.rowNo, v, det);
    return { ok: true, day: dayView(v) };
  } finally {
    lock.releaseLock();
  }
}

function applyStatus(v, det, rule) {
  v[D.dayStatus] = rule.name; det.statusAt = Date.now();
  if (rule.countsAs !== 'Present') det.att = rule.countsAs;
  else if (det.att === 'Leave' || det.att === 'Off' || !det.att) det.att = 'Present';
  if (rule.expense === 'None' && v[D.exStatus] && v[D.exStatus] !== 'Approved') clearExpense(v, det);
}

function clearExpense(v, det) {
  for (var c = D.ws; c <= D.remark; c++) v[c] = '';
  summarize(v, det);
  delete det.x;
}

/** Present / Late / Leave / Off of a day */
function attOf(v, det) {
  if (det.att) return det.att;
  var r = str(v[D.dayStatus]) && statusRule(v[D.dayStatus]);
  return r ? r.countsAs : '';
}

function dayView(v) {
  var det = details(v);
  return { email: normEmail(v[D.email]), date: dayKey(v[D.date]), status: attOf(v, det), dayStatus: str(v[D.dayStatus]),
           startedAt: det.startedAt || null };
}

/**
 * Emails this person may see: always own; "ALL" access = everyone; Manager Email = that manager;
 * and automatically every employee whose ASM Code or RSM Code in the Master is this person's Emp Code.
 */
function visibleEmails(email) {
  var list = employees(), master = masterMap();
  var mine = list.filter(function (e) { return e.email === email; })[0];
  var all = mine && mine.access === 'ALL';
  var myCode = mine && mine.empCode ? mine.empCode.toLowerCase() : '';
  var out = {};
  out[email] = publicProfile(mine, true, master) || { email: email, name: email };
  list.forEach(function (e) {
    var m = master[e.empCode.toLowerCase()] || {};
    var team = myCode && [m.asmCode, m.rsmCode, m.drsmCode].some(function (c) { return str(c).toLowerCase() === myCode; });
    if (e.email !== email && (all || e.manager === email || team))
      out[e.email] = publicProfile(e, false, master) || { email: e.email, name: e.name || e.email };
  });
  return out;
}

/** req = {from:'yyyy-MM-dd', to:'yyyy-MM-dd'} (at most 3 months) */
function report(req, s) {
  var from = str(req.from), to = str(req.to);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return err('Bad dates');
  if (fromDayKey(to) - fromDayKey(from) > 93 * 86400000) return err('Please choose at most 3 months');
  ensureSheets();
  var people = visibleEmails(s.email), q = approvalQueue(s.email);
  // Approvers also get the last days before the month, so what was decided at the end of last month still shows on the 1st
  var start = q.isApprover ? dayKey(new Date(fromDayKey(from).getTime() - DECIDED_DAYS_BEFORE * 86400000)) : from;
  var read = daysBetween(start, to), all = read.filter(function (v) { return dayKey(v[D.date]) >= from; });
  var rows = all.filter(function (v) { return people[normEmail(v[D.email])]; });
  var trips = [], attendance = [], expenses = [];
  rows.forEach(function (v) {
    var email = normEmail(v[D.email]), date = dayKey(v[D.date]), det = details(v);
    det.trips.forEach(function (t) { trips.push(Object.assign({ email: email, date: date }, t)); });
    if (det.att || v[D.dayStatus]) attendance.push(dayView(v));
    if (str(v[D.exStatus])) expenses.push(expenseView(v));
  });
  var me = people[s.email];
  var mine = rows.filter(function (v) { return normEmail(v[D.email]) === s.email; });
  return { ok: true, email: s.email, admin: isAdmin(s.email), profile: me.empCode ? me : null, holidays: holidays(), statuses: statusList(),
           people: Object.keys(people).map(function (k) { return people[k]; }),
           trips: trips, attendance: attendance, expenses: expenses,
           isApprover: q.isApprover, approvals: q.items, others: q.others,
           decided: q.isApprover ? recentDecisions(s.email, read, start, to) : [],
           car: me.empCode ? carStatus(s.email, from.slice(0, 7), '', mine) : null, claimedBy: claimedWithMe(s.email, me.empCode, all) };
}

/** Days that someone else already claimed with this person as "working with": {date: 'Name (Designation)'} */
function claimedWithMe(email, code, rows) {
  var my = str(code).toLowerCase(), out = {};
  if (!my) return out;
  rows.forEach(function (v) {
    var st = str(v[D.exStatus]);
    if (normEmail(v[D.email]) === email || (st !== 'Submitted' && st !== 'Approved')) return;
    if ((details(v).with || []).some(function (c) { return str(c).toLowerCase() === my; })) out[dayKey(v[D.date])] = str(v[D.name]) + ' (' + str(v[D.desig]) + ')';
  });
  return out;
}

function expenseView(v, det) {
  var st = str(v[D.exStatus]), x;
  det = det || details(v); x = det.x || {};
  var pt = Number(x.pt) || 0, id = rowId(v);
  return { id: id, entryCode: id, email: normEmail(v[D.email]), date: dayKey(v[D.date]), fromApp: true,
           empCode: str(v[D.empCode]), name: str(v[D.name]), designation: str(v[D.desig]), hq: str(v[D.hq]),
           dayStatus: str(v[D.dayStatus]), workingStatus: str(v[D.ws]), places: placesOf(det), route: routeOf(det),
           workingWithName: str(v[D.withName]), travelMode: str(v[D.mode]), km: Number(v[D.km]) || 0,
           rate: Number(v[D.rate]) || 0,
           travelFare: r2((Number(v[D.fare]) || 0) - pt), da: Number(v[D.da]) || 0, meetingAllow: Number(v[D.meet]) || 0,
           nightTravel: Number(v[D.night]) || 0, publicTransport: pt, billsTotal: Number(v[D.bills]) || 0,
           grandTotal: Number(v[D.total]) || 0,
           bills: det.bills.map(function (b, i) { return { n: i + 1, amt: b.amt, remark: b.remark, photo: b.photo }; }),
           withCodes: det.with || [], edits: x.edits || [], kmClaimed: has(x.km0) ? Number(x.km0) : null,
           state: st, approver: str(v[D.approver]), submitted: x.at ? dayKey(new Date(x.at)) : '',
           decided: st === 'Approved' || st === 'Rejected'
             ? { action: st, by: str(x.by), at: x.byAt ? dayKey(new Date(x.byAt)) : '', ms: Number(x.byAt) || 0, remark: str(v[D.remark]) } : null };
}

// ---------------------------------------------------------------- day expense

/**
 * km always comes from the recorded trips and all amounts are calculated here from the Policy and Day Status,
 * so a changed phone app cannot send its own totals. Saving = submitting for approval.
 */
function saveExpense(req, s) {
  var date = str(req.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err('Bad date');
  var bills = req.bills || [];
  if (bills.length > 4) return err('At most 4 bills');
  var amounts = [req.publicTransport].concat(bills.map(function (b) { return b.amt; }));
  if (amounts.some(function (a) { a = Number(a || 0); return !isFinite(a) || a < 0; })) return err('Amounts must be 0 or more');

  var lock = LockService.getScriptLock(), pushes = [];
  lock.waitLock(30000);
  try {
    ensureSheets();
    var emp = employee(s.email);
    if (!emp || !emp.empCode) return err('Enter your Emp Code first');
    var master = masterMap(), prof = publicProfile(emp, false, master);
    var pol = policyFor(prof.designation);
    if (!pol) return err('Designation "' + prof.designation + '" is not in the Policy sheet. Please contact the admin');

    var f = findDay(s.email, date);
    if (!f) return err('Nothing is recorded on this date. Choose the day status first');
    var v = f.v, det = details(v), oldMode = str(v[D.mode]);
    if (v[D.exStatus] === 'Approved') return err('Already approved, it can no longer be changed');
    if (!str(v[D.dayStatus])) {
      if (!det.trips.length) return err('Choose the day status first');
      v[D.dayStatus] = 'Working';
    }
    var rule = statusRule(v[D.dayStatus]) || { name: v[D.dayStatus], expense: 'Full', needsTrip: true };
    if (rule.expense === 'None') return err('There is no expense for "' + v[D.dayStatus] + '"');
    var daOnly = rule.expense === 'DA HQ' && !det.trips.length;
    if (!daOnly && !det.trips.length) return err('No trip has been uploaded for this date');
    var ws = daOnly ? 'HQ' : req.workingStatus, mode = daOnly ? '' : req.travelMode;
    if (WORK_STATUSES.indexOf(ws) < 0) return err('Choose HQ, EX-HQ or OS');
    if (!daOnly && TRAVEL_MODES.indexOf(mode) < 0) return err('Choose how you travelled');
    if (daFor(pol, ws) === null) return err(ws + ' DA is not filled in the Policy sheet. Please contact the admin');
    if (/^Car/.test(mode)) {
      var cs = carStatus(s.email, month(date), date, monthRows(s.email, month(date)));
      if (cs.left <= 0) return err('Not eligible for car on this date. ' +
        (cs.pending ? 'Your car request is waiting for approval.' : 'Send a car request for approval first.'));
    }

    var km = daOnly ? 0 : dayKm(det.trips).km;
    var c = calcExpense({ km: km, travelMode: mode, workingStatus: ws, meeting: req.meeting === true, night: req.night === true,
      publicTransport: daOnly ? 0 : req.publicTransport, bills: bills }, pol);
    var team = teamOf(emp.empCode, master), wanted = (req['with'] || []).map(str).slice(0, 10), codes = [], withNames = [];
    if (req.withAsm === true && team.asmCode) wanted.push(team.asmCode);   // older app
    if (req.withRsm === true && team.rsmCode) wanted.push(team.rsmCode);
    withOptions(emp.empCode, master).forEach(function (o) {
      if (wanted.some(function (w) { return w.toLowerCase() === o.code.toLowerCase(); })) { codes.push(o.code); withNames.push(o.name); }
    });
    var clash = jointClash(s.email, emp.empCode, date, codes);
    if (clash) return err(clash);
    var tag = 'TT-' + emp.empCode + '-' + date.replace(/-/g, '');
    det.bills = bills.map(function (b, n) {
      var photo = '';
      if (b.photo) photo = savePhoto(b.photo, tag + '-bill' + (n + 1));
      else if (b.keep >= 1 && det.bills[b.keep - 1]) photo = det.bills[b.keep - 1].photo || '';
      return { amt: r2(b.amt), remark: str(b.remark).slice(0, 200), photo: photo };
    });

    v[D.empCode] = emp.empCode; v[D.name] = prof.name; v[D.desig] = prof.designation; v[D.hq] = prof.hq;
    var rate = c.travelFare ? farePerKm(pol, mode) : '';
    v[D.ws] = ws; v[D.mode] = mode; v[D.km] = km; v[D.rate] = rate; v[D.fare] = r2(c.travelFare + c.publicTransport);
    v[D.da] = c.da; v[D.meet] = c.meetingAllow; v[D.night] = c.nightTravel;
    v[D.bills] = c.billsTotal; v[D.total] = c.grandTotal; v[D.withName] = safe(withNames.join(', '));
    v[D.exStatus] = 'Submitted'; v[D.approver] = approverNames(emp.empCode, master); v[D.remark] = '';
    det.x = { pt: c.publicTransport, at: Date.now() };
    det['with'] = codes;
    writeDay(f.rowNo, v, det);

    // Remember for next time, so there is less to fill
    var es = sheet('Employees'), empChanged = false;
    if (mode && mode !== emp.travelMode) { es.getRange(emp.row, 6).setValue(mode); empChanged = true; }
    if (emp.hqLat === null && num(req.hqLat) !== '' && num(req.hqLng) !== '') {
      es.getRange(emp.row, 9, 1, 2).setValues([[num(req.hqLat), num(req.hqLng)]]); empChanged = true;
    }
    if (empChanged) dropCache('Employees');

    pushes.push({ to: approverEmails(emp.empCode, master), who: approverLabel(emp.empCode, master), title: 'Expense for approval',
      body: prof.name + ' • ' + niceDay(date) + ' • ₹' + c.grandTotal + ' (' + ws + ')', open: 'appr' });
    // Car days left only change when a car day is added or removed
    var carTouched = /^Car/.test(mode) || /^Car/.test(oldMode);
    return { ok: true, expense: expenseView(v), car: carTouched ? carStatus(s.email, month(date), '', monthRows(s.email, month(date))) : undefined };
  } finally {
    lock.releaseLock();
    sendPushes(pushes);
  }
}

/**
 * Run once from the editor after changing the rules (rounded km, travel fare on HQ days, Policy rates):
 * every expense that is still waiting for approval (or rejected) is worked out again with the current rules.
 * Approved expenses are never changed. The Execution log shows how many rows changed.
 */
function recalculateWaiting() {
  ensureSheets(true);
  var sh = sheet('Days'), n = sh.getLastRow(), changed = 0;
  if (n < 2) return 0;
  var rows = sh.getRange(2, 1, n - 1, HEADERS.Days.length).getValues();
  rows.forEach(function (v, i) {
    var st = str(v[D.exStatus]);
    if (st !== 'Submitted' && st !== 'Rejected') return;
    var pol = policyFor(v[D.desig]), det = details(v), mode = str(v[D.mode]), ws = str(v[D.ws]);
    if (!pol || !ws) return;
    var x = det.x || {}, km = mode && det.trips.length && !has(x.km0) ? dayKm(det.trips).km : Math.round(Number(v[D.km]) || 0);   // km corrected by the approver stay
    var c = calcExpense({ km: mode ? km : 0, travelMode: mode, workingStatus: ws, meeting: Number(v[D.meet]) > 0, night: Number(v[D.night]) > 0,
      publicTransport: x.pt || 0, bills: det.bills }, pol);
    var nv = v.slice();
    nv[D.km] = mode ? km : v[D.km]; nv[D.rate] = c.travelFare ? farePerKm(pol, mode) : ''; nv[D.fare] = r2(c.travelFare + c.publicTransport);
    nv[D.da] = c.da; nv[D.total] = c.grandTotal;
    if ([D.km, D.rate, D.fare, D.da, D.total].some(function (k) { return String(nv[k]) !== String(v[k]); })) {
      sh.getRange(i + 2, 1, 1, nv.length).setValues([nv]);
      changed++;
    }
  });
  console.log(changed + ' waiting / rejected expenses worked out again with the current rules');
  return changed;
}

var MAX_GAPS = 25;

/** Road distance for a stretch where GPS was missing. Falls back to the straight line. */
function roadMeters(g) {
  var straight = Number(g[4]);
  try {
    var res = Maps.newDirectionFinder().setOrigin(Number(g[0]), Number(g[1]))
      .setDestination(Number(g[2]), Number(g[3])).setMode(Maps.DirectionFinder.Mode.DRIVING).getDirections();
    if (res && res.routes && res.routes.length) {
      var m = res.routes[0].legs.reduce(function (a, l) { return a + l.distance.value; }, 0);
      if (m >= straight * 0.9 && m <= straight * 2.5 + 1000) return m;   // otherwise Google took another way
    }
  } catch (e) {}
  return straight;
}


function billFolder() {
  var it = DriveApp.getFoldersByName(BILL_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(BILL_FOLDER);
}

/** The photo stays private to the Drive owner; share the folder with whoever approves expenses. */
function savePhoto(dataUrl, name) {
  var m = /^data:image\/jpeg;base64,([A-Za-z0-9+\/=]+)$/.exec(dataUrl);
  if (!m || dataUrl.length > 3000000) throw new Error('Bill photo could not be read');
  return billFolder().createFile(Utilities.newBlob(Utilities.base64Decode(m[1]), 'image/jpeg', name + '.jpg')).getUrl();
}

// ---------------------------------------------------------------- approvals

/**
 * Who approves this employee's expenses and car requests.
 * VSO group (TVSO, VSO, TDE, Sr. VSO): ASM and RSM, both at the same time (no ASM: DRSM and RSM). None: Admin.
 * ASM group (TDM, ASM, Sr. ASM):        RSM (no RSM: DRSM). None: Admin.
 * One decision is enough: whoever approves or rejects first decides it for both.
 * Admin = anyone with Report Access "ALL" in the Employees sheet (HR).
 * Returns [{code, name, role}], at least one.
 */
function approversFor(code, master) {
  var m = master[str(code).toLowerCase()];
  if (!m) return [{ code: '', name: 'Admin', role: '' }];
  var pol = policyFor(m.designation);
  var group = pol ? pol.group : (/vso|tde/i.test(m.designation) ? 'VSO' : 'ASM');
  var roles = group === 'VSO' ? [m.asmCode ? 'asm' : 'drsm', 'rsm'] : [m.rsmCode ? 'rsm' : 'drsm'], out = [];
  roles.forEach(function (r) {
    var c = m[r + 'Code'];
    if (c && !out.some(function (o) { return o.code.toLowerCase() === c.toLowerCase(); })) out.push({ code: c, name: m[r + 'Name'] || c, role: r.toUpperCase() });
  });
  return out.length ? out : [{ code: '', name: 'Admin', role: '' }];
}

/** 'Name (ASM) / Name (RSM)' */
function approverNames(code, master) {
  return approversFor(code, master).map(function (a) { return a.name + (a.role ? ' (' + a.role + ')' : ''); }).join(' / ');
}

/** As what this person may decide for the employee: 'ASM', 'DRSM', 'RSM' or 'Admin'. '' = may not decide */
function decidesAs(code, myCode, admin, master) {
  var hit = myCode && approversFor(code, master).filter(function (a) { return a.code.toLowerCase() === myCode; })[0];
  return hit ? hit.role : admin ? 'Admin' : '';
}

var DECIDED_DAYS_BEFORE = 10;   // the Approvals tab shows decisions of the month on screen and this many days before it
var DECIDED_MAX = 100;

/** One decided expense or car request, for the "Approved / rejected" list of every approver */
function decidedDay(v, det) {
  var x = expenseView(v, det);
  return { kind: 'expense', id: x.id, name: x.name, empCode: x.empCode, designation: x.designation, date: x.date, workingStatus: x.workingStatus,
           km: x.km, grandTotal: x.grandTotal, state: x.state, approver: x.approver, edits: x.edits, decided: x.decided };
}
function decidedCar(v) {
  var at = v[12] ? new Date(v[12]) : null;
  return { kind: 'car', id: str(v[0]), name: str(v[3]), empCode: str(v[2]), designation: str(v[4]), month: monthKey(v[5]), state: str(v[10]),
           decided: { action: str(v[10]), by: str(v[11]), at: at ? dayKey(at) : '', ms: at ? at.getTime() : 0, remark: str(v[13]) } };
}

/** What was decided in this person's team, newest first: the ASM and the RSM both see it, with the name of who decided */
function recentDecisions(email, rows, from, to) {
  var me = employee(email), master = masterMap(), admin = isAdmin(email), out = [];
  var myCode = me && me.empCode ? me.empCode.toLowerCase() : '';
  var mine = function (code) { return admin || inTeam(code, myCode, master); };
  rows.forEach(function (v) {
    var st = str(v[D.exStatus]);
    if ((st === 'Approved' || st === 'Rejected') && mine(v[D.empCode])) out.push(decidedDay(v));
  });
  rowsOf('CarRequests').forEach(function (v) {
    var st = str(v[10]), mon = monthKey(v[5]);
    if ((st === 'Approved' || st === 'Rejected') && mon >= month(from) && mon <= month(to) && mine(v[2])) out.push(decidedCar(v));
  });
  return out.sort(function (a, b) { return b.decided.ms - a.decided.ms; }).slice(0, DECIDED_MAX);
}
function alreadyText(d) { return 'Already ' + d.state.toLowerCase() + (d.decided.by ? ' by ' + d.decided.by : ''); }

function isAdmin(email) {
  var e = employee(email);
  return !!(e && e.access === 'ALL');
}

/** Team of an approver: employees whose ASM, DRSM or RSM in the Master is this Emp Code */
function inTeam(code, myCode, master) {
  var m = master[str(code).toLowerCase()];
  return !!(m && myCode && [m.asmCode, m.drsmCode, m.rsmCode].some(function (c) { return str(c).toLowerCase() === myCode; }));
}

/**
 * items  = expenses and car requests waiting for this person's decision
 * others = waiting with someone else in this person's team (RSM / DRSM can see them, not decide)
 */
function approvalQueue(email) {
  var me = employee(email), master = masterMap(), admin = isAdmin(email);
  var myCode = me && me.empCode ? me.empCode.toLowerCase() : '';
  var isApprover = admin || (!!myCode && Object.keys(master).some(function (k) { return inTeam(k, myCode, master); }));
  if (!isApprover) return { isApprover: false, items: [], others: [] };
  var memo = {}, decider = function (code) {
    var k = str(code).toLowerCase();
    if (!(k in memo)) memo[k] = { mine: !!decidesAs(k, myCode, admin, master), names: approverNames(k, master) };
    return memo[k];
  };
  var items = [], others = [];
  waitingDays().forEach(function (v) {
    var ap = decider(v[D.empCode]), x = expenseView(v);
    x.kind = 'expense'; x.approver = ap.names;
    x.policy = policyFor(v[D.desig]);
    if (ap.mine) { if (items.length < 300) items.push(x); }
    else if (inTeam(v[D.empCode], myCode, master) && others.length < 300) others.push(x);
  });
  rowsOf('CarRequests').forEach(function (v) {
    if (str(v[10]) !== 'Pending') return;
    var it = { kind: 'car', id: str(v[0]), empCode: str(v[2]), name: str(v[3]), designation: str(v[4]), month: monthKey(v[5]),
               rcPhoto: str(v[6]), requested: dayKey(v[7]), approver: decider(v[2]).names };
    if (decider(v[2]).mine) items.push(it);
    else if (inTeam(v[2], myCode, master)) others.push(it);
  });
  var order = function (a, b) { return (a.date || a.month) < (b.date || b.month) ? -1 : 1; };
  return { isApprover: true, items: items.sort(order), others: others.sort(order) };
}

/**
 * req = {items: [{kind: 'expense'|'car', id}], decision: 'Approved'|'Rejected', remark}
 * The first decision counts for every approver. If someone else was faster, nothing is changed and `decided` says who it was.
 */
function decide(req, s) {
  var action = str(req.decision), remark = str(req.remark).slice(0, 300);
  if (action !== 'Approved' && action !== 'Rejected') return err('Bad action');
  if (action === 'Rejected' && !remark) return err('Please write the reason for rejecting');
  var items = (req.items || []).slice(0, 300);
  if (!items.length) return err('Nothing selected');
  var lock = LockService.getScriptLock(), told = {}, roles = {};
  lock.waitLock(30000);
  try {
    ensureSheets();
    var me = employee(s.email), master = masterMap(), admin = isAdmin(s.email);
    var myCode = me && me.empCode ? me.empCode.toLowerCase() : '';
    var myName = (master[myCode] && master[myCode].name) || (me && me.name) || s.email;
    var done = 0, now = new Date(), decided = [], late = [];
    var cr = sheet('CarRequests'), cars = rowsOf('CarRequests'), days = sheet('Days');
    items.forEach(function (it) {
      if (it.kind === 'expense') {
        var k = str(it.id).split('|'), f = k.length === 2 ? findDay(k[0], k[1]) : null;
        var role = f && decidesAs(f.v[D.empCode], myCode, admin, master), st = f && str(f.v[D.exStatus]);
        if (!role) return;
        if (st === 'Approved' || st === 'Rejected') { late.push(decidedDay(f.v)); return; }
        if (st !== 'Submitted') return;
        var det = details(f.v), by = myName + ' (' + role + ')';
        det.x = det.x || {}; det.x.by = by; det.x.byAt = now.getTime();
        f.v[D.exStatus] = action; f.v[D.approver] = by; f.v[D.remark] = safe(remark);      // Approver = who decided
        days.getRange(f.rowNo, D.exStatus + 1, 1, 3).setValues([[action, by, f.v[D.remark]]]);
        days.getRange(f.rowNo, D.details + 1).setValue(JSON.stringify(det));
        decided.push(decidedDay(f.v, det)); roles[k[0]] = role;
        (told[k[0]] = told[k[0]] || []).push(niceDay(k[1]) + ' ₹' + (Number(f.v[D.total]) || 0));
        done++;
      } else if (it.kind === 'car') {
        for (var j = 0; j < cars.length; j++) {
          if (str(cars[j][0]) !== str(it.id)) continue;
          var as = decidesAs(cars[j][2], myCode, admin, master), was = str(cars[j][10]);
          if (!as) break;
          if (was === 'Approved' || was === 'Rejected') { late.push(decidedCar(cars[j])); break; }
          if (was !== 'Pending') break;
          var set = [action, myName + ' (' + as + ')', now, safe(remark)];
          cr.getRange(j + 2, 11, 1, 4).setValues([set]);
          decided.push(decidedCar(cars[j].slice(0, 10).concat(set))); roles[normEmail(cars[j][1])] = as;
          (told[normEmail(cars[j][1])] = told[normEmail(cars[j][1])] || []).push('Car for ' + monthKey(cars[j][5]));
          done++; break;
        }
      }
    });
    var lateNote = late.length === 1 ? late[0].name + ': ' + alreadyText(late[0])
      : late.length ? late.length + ' were already decided by someone else' : '';
    if (!done) {
      var no = err(late.length === 1 ? alreadyText(late[0]) : lateNote || 'Nothing could be changed. It is not in your approval list');
      no.decided = late;
      return no;
    }
    return { ok: true, done: done, decided: decided.concat(late), note: lateNote };
  } finally {
    lock.releaseLock();
    sendPushes(Object.keys(told).map(function (email) {
      var list = told[email];
      return { to: [email], who: email, open: 'cal', title: (list.length > 1 ? list.length + ' items ' : '') + action + ' by ' + myName + ' (' + roles[email] + ')',
               body: list.slice(0, 5).join(', ') + (action === 'Rejected' && remark ? ' — ' + remark : '') };
    }));
  }
}

/**
 * The approver checks and corrects an expense that waits for them: km, working status (DA), meeting, night travel,
 * and the bills (amount, remark, remove). New km = new travel fare (km x rate). A bus / train fare is never changed.
 * req = {id: 'email|date', km (left out = not changed), workingStatus, meeting, night, bills: [{keep: n, amt, remark}], approve}
 * Every change is written down (who, when, what) and the employee is told.
 */
var MAX_EDIT_KM = 2000;
function editExpense(req, s) {
  var lock = LockService.getScriptLock(), push = null;
  lock.waitLock(30000);
  try {
    ensureSheets();
    var me = employee(s.email), master = masterMap(), admin = isAdmin(s.email);
    var myCode = me && me.empCode ? me.empCode.toLowerCase() : '';
    var myName = (master[myCode] && master[myCode].name) || (me && me.name) || s.email;
    var k = str(req.id).split('|'), f = k.length === 2 ? findDay(normEmail(k[0]), k[1]) : null;
    if (!f) return err('Expense not found');
    var v = f.v, det = details(v), x = det.x || {}, oldTotal = Number(v[D.total]) || 0;
    var role = decidesAs(v[D.empCode], myCode, admin, master);
    if (!role) return err('This expense is not in your approval list');
    if (v[D.exStatus] === 'Approved' || v[D.exStatus] === 'Rejected') {
      var was = decidedDay(v, det), no = err(alreadyText(was));
      no.decided = [was];
      return no;
    }
    if (v[D.exStatus] !== 'Submitted') return err('Only an expense that is waiting for approval can be changed');
    myName += ' (' + role + ')';
    var pol = policyFor(v[D.desig]);
    if (!pol) return err('Designation "' + v[D.desig] + '" is not in the Policy sheet');
    var mode = str(v[D.mode]), ws = mode ? str(req.workingStatus) : str(v[D.ws]) || 'HQ';
    if (WORK_STATUSES.indexOf(ws) < 0) return err('Choose HQ, EX-HQ or OS');
    if (daFor(pol, ws) === null) return err(ws + ' DA is not filled in the Policy sheet');
    var bills = [], bad = false;
    (req.bills || []).slice(0, 4).forEach(function (b) {
      var old = det.bills[Number(b.keep) - 1], a = Number(b.amt);
      if (!old || !isFinite(a) || a <= 0) { bad = true; return; }
      bills.push({ amt: r2(a), remark: str(b.remark).slice(0, 200), photo: old.photo || '' });
    });
    if (bad) return err('Every bill needs an amount more than 0 (remove the bill instead)');
    var oldKm = Number(v[D.km]) || 0, newKm = oldKm, pt = Number(x.pt) || 0;
    if (mode && req.km !== undefined && req.km !== null) {
      newKm = str(req.km) === '' ? NaN : Number(req.km);
      if (!isFinite(newKm) || newKm < 0 || newKm > MAX_EDIT_KM) return err('Enter the km (0 to ' + MAX_EDIT_KM + ')');
    }
    var oldFare = r2((Number(v[D.fare]) || 0) - pt);
    var tf = editedFare({ km: newKm, oldKm: oldKm, fare: oldFare, rate: v[D.rate], travelMode: mode, workingStatus: ws }, pol);
    var c = calcExpense({ km: tf.km, travelMode: mode, workingStatus: ws, meeting: req.meeting === true && !!mode,
      night: req.night === true && !!mode, publicTransport: x.pt || 0, bills: bills }, pol);
    var fare = r2(tf.fare + pt), total = r2(fare + (c.da || 0) + c.meetingAllow + c.nightTravel + c.billsTotal);
    var ch = [], rsx = function (a) { return '₹' + (Number(a) || 0); };
    if (tf.km !== oldKm) ch.push('KM ' + oldKm + ' → ' + tf.km);
    if (tf.fare !== oldFare) ch.push('Travel fare ' + rsx(oldFare) + ' → ' + rsx(tf.fare));
    if (ws !== str(v[D.ws])) ch.push('Working status ' + (v[D.ws] || '-') + ' → ' + ws);
    if (Number(c.da) !== Number(v[D.da])) ch.push('DA ' + rsx(v[D.da]) + ' → ' + rsx(c.da));
    if (Number(c.meetingAllow) !== (Number(v[D.meet]) || 0)) ch.push('Meeting ' + rsx(v[D.meet]) + ' → ' + rsx(c.meetingAllow));
    if (Number(c.nightTravel) !== (Number(v[D.night]) || 0)) ch.push('Night ' + rsx(v[D.night]) + ' → ' + rsx(c.nightTravel));
    det.bills.forEach(function (b, i) {
      var nb = (req.bills || []).filter(function (q) { return Number(q.keep) === i + 1; })[0];
      if (!nb) ch.push('Bill ' + (i + 1) + ' (' + rsx(b.amt) + ' ' + b.remark + ') removed');
      else if (r2(nb.amt) !== Number(b.amt) || str(nb.remark).slice(0, 200) !== b.remark) ch.push('Bill ' + (i + 1) + ' ' + rsx(b.amt) + ' → ' + rsx(nb.amt) + (str(nb.remark) !== b.remark ? ' (' + str(nb.remark) + ')' : ''));
    });
    if (!ch.length && !req.approve) return err('Nothing was changed');
    if (tf.km !== oldKm) {
      if (!has(x.km0)) x.km0 = oldKm;                      // the km as claimed
      v[D.km] = tf.km; v[D.rate] = tf.rate || ''; v[D.fare] = fare;
    }
    v[D.ws] = ws; v[D.da] = c.da; v[D.meet] = c.meetingAllow; v[D.night] = c.nightTravel; v[D.bills] = c.billsTotal; v[D.total] = total;
    det.bills = bills;
    det.x = x;
    if (ch.length) x.edits = (x.edits || []).concat([{ by: myName, at: Date.now(), what: ch.join('; '), from: oldTotal }]).slice(-10);
    if (req.approve) { v[D.exStatus] = 'Approved'; v[D.approver] = myName; v[D.remark] = ''; x.by = myName; x.byAt = Date.now(); }
    writeDay(f.rowNo, v, det);
    push = { to: [normEmail(v[D.email])], who: normEmail(v[D.email]), open: 'cal',
             title: (req.approve ? 'Approved' + (ch.length ? ' with changes' : '') : 'Expense changed') + ' by ' + myName,
             body: niceDay(k[1]) + ' • ₹' + total + (ch.length ? ' — ' + ch.join('; ') : '') };
    return { ok: true, expense: expenseView(v, det), changes: ch, decided: req.approve ? [decidedDay(v, det)] : [] };
  } finally {
    lock.releaseLock();
    if (push) sendPushes([push]);
  }
}

function monthKey(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'yyyy-MM');
  var m = /^(\d{4})-(\d{2})/.exec(str(v));
  return m ? m[1] + '-' + m[2] : '';
}

function month(dateKey) { return str(dateKey).slice(0, 7); }

/** Car days allowed / used in a month. rows = this person's Days rows of the month; excludeDate = the day being saved */
function carStatus(email, mon, excludeDate, rows) {
  var reqs = rowsOf('CarRequests').filter(function (v) { return normEmail(v[1]) === email && monthKey(v[5]) === mon; });
  var approved = reqs.filter(function (v) { return str(v[10]) === 'Approved'; }).length;
  var pendingRow = reqs.filter(function (v) { return str(v[10]) === 'Pending'; })[0];
  var lastRejected = reqs.filter(function (v) { return str(v[10]) === 'Rejected'; }).pop();
  var days = {};
  rows.forEach(function (v) {
    var d = dayKey(v[D.date]);
    if (normEmail(v[D.email]) === email && month(d) === mon && d !== excludeDate && v[D.exStatus] && /^Car/.test(str(v[D.mode]))) days[d] = 1;
  });
  var used = Object.keys(days).length, allowed = approved * CAR_DAYS_PER_APPROVAL, emp = employee(email);
  return { month: mon, allowed: allowed, used: used, left: allowed - used, perApproval: CAR_DAYS_PER_APPROVAL,
           pending: !!pendingRow, pendingWith: pendingRow ? str(pendingRow[9]) : '',
           rejected: lastRejected && !pendingRow && allowed - used <= 0 ? str(lastRejected[13]) : '',
           hasRC: !!(emp && emp.rcPhoto) };
}

/** req = {month: 'yyyy-MM', rcPhoto: dataUrl (needed the first time)} */
function carRequest(req, s) {
  var month = str(req.month);
  var now = new Date(), cur = Utilities.formatDate(now, TZ, 'yyyy-MM');
  var prev = Utilities.formatDate(new Date(now.getTime() - 20 * 86400000), TZ, 'yyyy-MM');
  if (month !== cur && month !== prev) return err('Car can be requested for this month only');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ensureSheets();
    var emp = employee(s.email);
    if (!emp || !emp.empCode) return err('Enter your Emp Code first');
    var master = masterMap(), prof = publicProfile(emp, false, master);
    var rows = monthRows(s.email, month);
    var cs = carStatus(s.email, month, '', rows);
    if (cs.pending) return err('A car request is already waiting for approval');
    if (cs.left > 0) return err('You still have ' + cs.left + ' car days this month');
    var rc = emp.rcPhoto;
    if (!rc && req.rcPhoto) {          // attached only once; to ask again, clear the person's RC Photo cell in Employees
      rc = savePhoto(req.rcPhoto, 'RC-' + emp.empCode + '-' + Utilities.formatDate(now, TZ, 'yyyyMMdd-HHmm'));
      sheet('Employees').getRange(emp.row, 12).setValue(rc);
      dropCache('Employees');
    }
    if (!rc) return err('Please add a photo of the vehicle RC');
    var aps = approversFor(emp.empCode, master);
    try {
      sendPushes([{ to: approverEmails(emp.empCode, master), who: approverLabel(emp.empCode, master), title: 'Car request', open: 'appr',
                    body: prof.name + ' wants to work by car in ' + month + ' (' + CAR_DAYS_PER_APPROVAL + ' days)' }]);
    } catch (e) {}
    sheet('CarRequests').appendRow(['CAR-' + Utilities.getUuid().slice(0, 8), s.email, emp.empCode, prof.name, prof.designation,
      "'" + month, rc, now, aps.map(function (a) { return a.code; }).join(' / '), approverNames(emp.empCode, master), 'Pending', '', '', '']);
    return { ok: true, car: carStatus(s.email, month, '', rows) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Rows of a sheet that is read on every call (Master, Policy, Employees, Day Status), kept for CACHE_SECONDS.
 * MEMO keeps them for the rest of this request too, so a report reads each sheet only once (it was 1,000+ cache reads).
 */
var MEMO = {};
function cachedRows(name) {
  if (MEMO[name]) return MEMO[name];
  var cache = CacheService.getScriptCache(), key = 'rows2_' + name;
  var hit = cache.get(key);
  if (hit) return (MEMO[name] = JSON.parse(hit));
  var rows = rowsOf(name), text = JSON.stringify(rows);
  if (text.length < 90000) cache.put(key, text, CACHE_SECONDS);
  return (MEMO[name] = rows);
}
function dropCache(name) { delete MEMO[name]; CacheService.getScriptCache().remove('rows2_' + name); }

// ---------------------------------------------------------------- team report (admin / ASM / RSM screen) and export

var EXPORT_FOLDER = 'Trip Tracker Reports';
var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Everyone this person may see, with their rows of the month. */
function teamData(email, mon) {
  var people = visibleEmails(email), master = masterMap(), rc = {};
  employees().forEach(function (e) { if (e.rcPhoto) rc[e.email] = 1; });
  var rows = daysBetween(mon + '-01', mon + '-31').filter(function (v) { return people[normEmail(v[D.email])]; });
  var by = {};
  Object.keys(people).forEach(function (e) {
    var p = people[e], t = p.empCode ? teamOf(p.empCode, master) : {};
    by[e] = { email: e, name: p.name || e, empCode: p.empCode || '', designation: p.designation || '', hq: p.hq || '',
              asm: t.asmName || '', rsm: t.rsmName || '', rc: !!rc[e], days: [] };
  });
  rows.forEach(function (v) { by[normEmail(v[D.email])].days.push(v); });
  return Object.keys(by).map(function (k) { return by[k]; });
}

/** One day of one person for the report screen and the export */
function reportDay(v) {
  var det = details(v), st = str(v[D.exStatus]), x = st ? expenseView(v, det) : null;
  return { date: dayKey(v[D.date]), dayStatus: str(v[D.dayStatus]), att: attOf(v, det), trips: det.trips.length,
           tripKm: det.trips.length ? dayKm(det.trips).km : 0, places: placesOf(det), route: routeOf(det), exp: x };
}

function personTotals(p) {
  var t = { working: 0, leave: 0, off: 0, km: 0, ta: 0, da: 0, meet: 0, night: 0, bills: 0, claimed: 0, approved: 0, waiting: 0,
            rejected: 0, notFilled: 0 };
  p.days.forEach(function (v) {
    var det = details(v), st = str(v[D.exStatus]), a = attOf(v, det);
    if (det.trips.length || a === 'Present' || a === 'Late') t.working++;
    else if (a === 'Leave') t.leave++;
    else if (a === 'Off') t.off++;
    if (!st) { if (det.trips.length && v[D.dayStatus] !== 'Leave') t.notFilled++; return; }
    if (st === 'Rejected') { t.rejected++; return; }
    var tot = Number(v[D.total]) || 0;
    t.km += Number(v[D.km]) || 0; t.ta += Number(v[D.fare]) || 0; t.da += Number(v[D.da]) || 0;
    t.meet += Number(v[D.meet]) || 0; t.night += Number(v[D.night]) || 0; t.bills += Number(v[D.bills]) || 0;
    t.claimed += tot;
    if (st === 'Approved') t.approved += tot; else t.waiting += tot;
  });
  Object.keys(t).forEach(function (k) { t[k] = r2(t[k]); });
  return t;
}

/** req = {month: 'yyyy-MM', email?: person to show day by day} */
function teamReport(req, s) {
  var mon = str(req.month);
  if (!/^\d{4}-\d{2}$/.test(mon)) return err('Bad month');
  ensureSheets();
  var list = teamData(s.email, mon), one = normEmail(req.email);
  var people = list.map(function (p) {
    return { email: p.email, name: p.name, empCode: p.empCode, designation: p.designation, hq: p.hq, asm: p.asm, rsm: p.rsm,
             rc: p.rc, t: personTotals(p) };
  }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  var out = { ok: true, month: mon, people: people, admin: isAdmin(s.email) };
  if (one) {
    var p = list.filter(function (x) { return x.email === one; })[0];
    if (!p) return err('You cannot see this employee');
    out.days = p.days.map(reportDay).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  }
  return out;
}

/**
 * Writes the month to a Google Sheet (one file per month and person asking) in the Drive folder "Trip Tracker Reports":
 * "Summary" = one row per employee, "Daily details" = one row per expense day with km, rate, every amount and the bills.
 * The person asking gets view access; the sheet can also be downloaded as Excel.
 */
function exportSheet(req, s) {
  var mon = str(req.month);
  if (!/^\d{4}-\d{2}$/.test(mon)) return err('Bad month');
  ensureSheets();
  var list = teamData(s.email, mon).sort(function (a, b) { return a.name.localeCompare(b.name); });
  var me = employee(s.email), admin = isAdmin(s.email);
  var title = APP_NAME + ' ' + MONTHS[Number(mon.slice(5)) - 1] + ' ' + mon.slice(0, 4) +
              (admin ? '' : ' (' + ((me && me.name) || s.email) + ' team)');
  var props = PropertiesService.getScriptProperties(), pk = 'EXPORT_' + mon + '_' + s.email, file = null, book = null;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    try { if (props.getProperty(pk)) { book = SpreadsheetApp.openById(props.getProperty(pk)); file = DriveApp.getFileById(book.getId()); } }
    catch (e) { book = null; }
    if (!book) {
      book = SpreadsheetApp.create(title);
      file = DriveApp.getFileById(book.getId());
      try { file.moveTo(exportFolder()); } catch (e) {}
      props.setProperty(pk, book.getId());
    }
    var sum = [['Emp Code', 'Emp Name', 'Designation', 'HQ', 'ASM', 'RSM', 'Working Days', 'Leave', 'KM', 'Travel Fare', 'DA',
                'Meeting Allowance', 'Night Travel', 'Bills', 'Total Claimed', 'Approved', 'Waiting', 'Rejected Days', 'Days Not Filled']];
    var det = [['Date', 'Emp Code', 'Emp Name', 'Designation', 'HQ', 'Day Status', 'Working Status', 'Travel Mode', 'KM', 'Rate (per km)',
                'Travel Fare', 'Bus / Train Fare', 'DA', 'Meeting Allowance', 'Night Travel', 'Bills', 'Bill Details', 'Bill Photos',
                'Grand Total', 'Working With', 'Places', 'Route Map', 'Expense Status', 'Approver', 'Decided By', 'Remark']];
    list.forEach(function (p) {
      var t = personTotals(p);
      sum.push([p.empCode, p.name, p.designation, p.hq, p.asm, p.rsm, t.working, t.leave, t.km, t.ta, t.da, t.meet, t.night, t.bills,
                t.claimed, t.approved, t.waiting, t.rejected, t.notFilled]);
      p.days.map(reportDay).sort(function (a, b) { return a.date < b.date ? -1 : 1; }).forEach(function (d) {
        var x = d.exp;
        if (!x) return;
        det.push([fromDayKey(d.date), p.empCode, p.name, p.designation, p.hq, d.dayStatus, x.workingStatus, x.travelMode, x.km,
                  x.rate || '', x.travelFare, x.publicTransport || '', x.da, x.meetingAllow, x.nightTravel, x.billsTotal,
                  x.bills.map(function (b) { return '₹' + b.amt + ' ' + b.remark; }).join('; '),
                  x.bills.map(function (b) { return b.photo; }).filter(String).join('\n'),
                  x.grandTotal, x.workingWithName, d.places, d.route, stateName(x.state), x.approver,
                  x.decided ? x.decided.by : '', x.decided ? x.decided.remark : '']);
      });
    });
    var n = sum.length;
    if (n > 1) sum.push(['', 'TOTAL', '', '', '', ''].concat('GHIJKLMNOPQRS'.split('').map(function (c) { return '=SUM(' + c + '2:' + c + n + ')'; })));
    writeTab(book, 'Summary', sum, 0);
    writeTab(book, 'Daily details', det, 1);
    book.getSheetByName('Summary').getRange(2, 9, Math.max(sum.length - 1, 1), 9).setNumberFormat('#,##0.00');
    if (det.length > 1) book.getSheetByName('Daily details').getRange(2, 1, det.length - 1, 1).setNumberFormat('dd-MM-yyyy');
    var extra = book.getSheetByName('Sheet1');
    if (extra && book.getSheets().length > 2) book.deleteSheet(extra);
    try { file.addViewer(s.email); } catch (e) {}
    var id = book.getId();
    return { ok: true, url: 'https://docs.google.com/spreadsheets/d/' + id + '/edit', xlsx: 'https://docs.google.com/spreadsheets/d/' + id + '/export?format=xlsx',
             rows: det.length - 1, people: list.length };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Vehicle RC and the month's car requests for everyone this person may see (admin = all).
 * Only the list; each picture is fetched with photo() when it is shown.
 */
function documents(req, s) {
  var mon = str(req.month);
  if (!/^\d{4}-\d{2}$/.test(mon)) return err('Bad month');
  ensureSheets();
  var rc = [], seen = {};
  teamData(s.email, mon).forEach(function (p) { seen[p.email] = p; });
  employees().forEach(function (e) {
    if (seen[e.email] && e.rcPhoto) rc.push({ email: e.email, name: seen[e.email].name, empCode: e.empCode, kind: 'rc' });
  });
  var cars = rowsOf('CarRequests').filter(function (v) { return seen[normEmail(v[1])] && monthKey(v[5]) === mon; }).map(function (v) {
    return { id: str(v[0]), email: normEmail(v[1]), name: str(v[3]), empCode: str(v[2]), state: str(v[10]), by: str(v[11]),
             requested: dayKey(v[7]), photo: !!str(v[6]) };
  });
  return { ok: true, month: mon, bills: [], rc: rc, cars: cars };
}

/**
 * One bill or RC picture as data, for the viewer. Works for private Drive files (the script owner reads them),
 * but only for people this user may see. req = {kind: 'bill', email, date, n} | {kind: 'rc', email} | {kind: 'car', id}; size = 'thumb' | 'full'
 */
function photo(req, s) {
  var email = normEmail(req.email), url = '';
  if (req.kind === 'car') {
    var c = rowsOf('CarRequests').filter(function (v) { return str(v[0]) === str(req.id); })[0];
    if (!c) return err('Not found');
    email = normEmail(c[1]); url = str(c[6]);
  }
  if (!email || !visibleEmails(s.email)[email]) return err('You cannot see this');
  if (req.kind === 'bill') {
    var f = findDay(email, str(req.date)), b = f && details(f.v).bills[Number(req.n) - 1];
    url = b ? b.photo : '';
  } else if (req.kind === 'rc') {
    var e = employee(email);
    url = e ? e.rcPhoto : '';
  }
  var m = /\/d\/([\w-]{10,})/.exec(url || '') || /[?&]id=([\w-]{10,})/.exec(url || '');
  if (!m) return err('No photo');
  try {
    var file = DriveApp.getFileById(m[1]), blob = null;
    if (req.size === 'thumb') { try { blob = file.getThumbnail(); } catch (x) {} }
    blob = blob || file.getBlob();
    if (blob.getBytes().length > 4000000) return { ok: true, url: url, data: '' };
    return { ok: true, url: url, data: 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
  } catch (x) {
    return { ok: true, url: url, data: '', error: 'Photo could not be opened' };
  }
}

function stateName(st) { return st === 'Submitted' ? 'Waiting for approval' : st; }

function writeTab(book, name, rows, pos) {
  var sh = book.getSheetByName(name) || book.insertSheet(name, pos);
  sh.clearContents();
  sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  sh.getRange(1, 1, 1, rows[0].length).setFontWeight('bold').setBackground('#D9F3EA');
  sh.setFrozenRows(1);
  return sh;
}

function exportFolder() {
  var it = DriveApp.getFoldersByName(EXPORT_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(EXPORT_FOLDER);
}

// ---------------------------------------------------------------- push notifications (Firebase Cloud Messaging)

function savePushToken(req, s) {
  var t = str(req.push);
  if (!/^[\w:\-.]{20,4096}$/.test(t)) return err('Bad token');
  var row = sessionRow(s);
  if (row) sheet('Sessions').getRange(row, 6).setValue(t);
  return { ok: true, enabled: !!pushConfig() };
}

/**
 * "Test notification" button. Saves this phone's token (sent along, so there is no wait),
 * sends a test push, and checks whether this person's approver can get notifications too.
 */
function pushTest(req, s) {
  if (req.push) {
    var t = str(req.push);
    if (/^[\w:\-.]{20,4096}$/.test(t) && sessionRow(s)) sheet('Sessions').getRange(s.row, 6).setValue(t);
  }
  var lines = [], cfg = pushConfig();
  if (!cfg) {
    lines.push('✗ Server: FCM_SERVICE_ACCOUNT is missing or wrong in Script Properties (Part C of NOTIFICATIONS-SETUP.md).');
  } else {
    try { pushAccessToken(cfg); lines.push('✓ Server: Firebase key OK'); }
    catch (e) { lines.push('✗ Server: Firebase rejected the key — ' + e.message.slice(0, 120)); cfg = null; }
  }
  var sent = 0;
  if (cfg) {
    sent = sendPushes([{ to: [s.email], who: s.email, title: APP_NAME, body: 'Notifications are working ✓', open: 'cal' }]);
    lines.push(sent ? '✓ This phone: test sent (' + sent + ')' : '✗ This phone: ' + lastPushProblem());
  }
  var emp = employee(s.email);
  if (emp && emp.empCode) {
    var master = masterMap();
    approversFor(emp.empCode, master).forEach(function (ap) {
    var to = emailsOf(ap, master), label = labelOf(ap);
    if (!to.length) lines.push('✗ Your approver (' + label + ') has not opened the app with this Emp Code yet, so they cannot be notified.');
    else {
      var phones = tokensOf(to);
      lines.push(phones ? '✓ Your approver (' + label + '): app linked, ' + phones + ' phone(s) ready'
                        : '✗ Your approver (' + label + '): logged in, but their phone has no notification token. They must install the new app and open it once.');
    }
    });
  } else lines.push('• Enter your Emp Code in the app to check your approver.');
  return { ok: true, sent: sent, report: lines.join('\n') };
}

/** Count for the badge on the home screen */
function inbox(req, s) {
  var q = approvalQueue(s.email);
  return { ok: true, waiting: q.items.length };
}

/**
 * Who gets the approval notification: the logged-in phones of every approver (ASM and RSM); Admin = everyone with Report Access ALL.
 * An approver is found by Emp Code in Employees (they linked it in the app) or by the Email column of the Master.
 */
function approverEmails(empCode, master) {
  var out = [];
  approversFor(empCode, master).forEach(function (ap) {
    emailsOf(ap, master).forEach(function (e) { if (out.indexOf(e) < 0) out.push(e); });
  });
  return out;
}
function emailsOf(ap, master) {
  var list = employees(), out = [];
  list.forEach(function (e) {
    var hit = ap.code ? e.empCode.toLowerCase() === ap.code.toLowerCase() : e.access === 'ALL';
    if (hit && out.indexOf(e.email) < 0) out.push(e.email);
  });
  var m = ap.code && master[ap.code.toLowerCase()];
  if (m && m.email && out.indexOf(m.email) < 0) out.push(m.email);
  return out;
}

function approverLabel(empCode, master) { return approversFor(empCode, master).map(labelOf).join(' / '); }
function labelOf(ap) {
  return ap.code ? (ap.role ? ap.role + ' ' : '') + ap.name + ' (' + ap.code + ')' : 'HR / Admin';
}

/** How many phone tokens these people have */
function tokensOf(emails) {
  var sh = sheet('Sessions'), n = sh.getLastRow(), seen = {}, c = 0;
  if (n < 2) return 0;
  sh.getRange(2, 1, n - 1, 6).getValues().forEach(function (r) {
    var t = str(r[5]);
    if (t && !seen[t] && emails.indexOf(normEmail(r[1])) >= 0) { seen[t] = 1; c++; }
  });
  return c;
}

function pushConfig() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty('FCM_SERVICE_ACCOUNT');
    if (!raw) return null;
    var c = JSON.parse(raw);
    return c.client_email && c.private_key && c.project_id ? c : null;
  } catch (e) {
    return null;
  }
}

function b64url(x) { return Utilities.base64EncodeWebSafe(x).replace(/=+$/, ''); }

/** OAuth token for FCM from the service account (kept 50 minutes) */
function pushAccessToken(cfg) {
  var cache = CacheService.getScriptCache(), hit = cache.get('fcm_token');
  if (hit) return hit;
  var now = Math.floor(Date.now() / 1000);
  var head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  var claim = b64url(JSON.stringify({ iss: cfg.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
                                     aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  var sig = b64url(Utilities.computeRsaSha256Signature(head + '.' + claim, cfg.private_key));
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: head + '.' + claim + '.' + sig } });
  var tok = JSON.parse(res.getContentText()).access_token;
  if (!tok) throw new Error('Firebase login failed: ' + res.getContentText().slice(0, 200));
  cache.put('fcm_token', tok, 3000);
  return tok;
}

/** Last 30 notifications with their result, kept in Script Properties (no extra sheet) */
function pushLog(entry) {
  try {
    var p = PropertiesService.getScriptProperties(), list = JSON.parse(p.getProperty('PUSH_LOG') || '[]');
    entry.at = Utilities.formatDate(new Date(), TZ, 'd MMM HH:mm');
    entry.result = str(entry.result).slice(0, 160);
    list.unshift(entry);
    list = list.slice(0, 30);
    while (list.length > 1 && JSON.stringify(list).length > 8000) list.pop();   // a Script Property holds 9 KB
    p.setProperty('PUSH_LOG', JSON.stringify(list));
  } catch (e) {}
}
function lastPushProblem() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('PUSH_LOG') || '[]')[0].result; }
  catch (e) { return 'unknown'; }
}

/**
 * items = [{to: [emails], who, title, body, open}]. Sends to every logged-in phone of those people.
 * Never throws: a notification must not stop the saving. Every attempt and its result goes to the push log.
 * Returns how many were sent.
 */
function sendPushes(items) {
  items = items || [];
  if (!items.length) return 0;
  var total = 0, web = sendWebPushes(items);          // iPhones
  web.forEach(function (c) { total += c; });
  try {
    var cfg = pushConfig();
    if (!cfg) {
      items.forEach(function (it, k) { pushLog({ title: it.title, who: it.who || '', result: web[k] ? 'sent to ' + web[k] + ' iPhone(s)' : 'not sent: FCM_SERVICE_ACCOUNT missing in Script Properties' }); });
      return total;
    }
    var sh = sheet('Sessions'), n = sh.getLastRow();
    var rows = n < 2 ? [] : sh.getRange(2, 1, n - 1, 6).getValues(), reqs = [], where = [], owner = [], tok = null;
    items.forEach(function (it, k) {
      it.count = web[k]; it.fail = '';
      if (!it.to || !it.to.length) { it.fail = 'nobody to send to: ' + (it.who || 'approver') + ' has not linked their Emp Code in the app'; return; }
      var seen = {};
      rows.forEach(function (r, i) {
        var t = str(r[5]);
        if (!t || seen[t] || WEB_PUSH_HOST.test(t) || it.to.indexOf(normEmail(r[1])) < 0) return;
        seen[t] = 1;
        tok = tok || pushAccessToken(cfg);
        where.push(i + 2); owner.push(k);
        reqs.push({ url: 'https://fcm.googleapis.com/v1/projects/' + cfg.project_id + '/messages:send', method: 'post',
          contentType: 'application/json', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + tok },
          payload: JSON.stringify({ message: { token: t, android: { priority: 'HIGH' },
            data: { title: str(it.title).slice(0, 100), body: str(it.body).slice(0, 300), open: it.open || '' } } }) });
      });
      if (!Object.keys(seen).length) it.fail = 'no phone token for ' + it.to.join(', ') + ' (they must install the new app and open it once)';
    });
    if (reqs.length) {
      UrlFetchApp.fetchAll(reqs).forEach(function (res, i) {
        var code = res.getResponseCode(), it = items[owner[i]], text = res.getContentText();
        if (code === 200) { it.count++; total++; return; }
        if (code === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(text)) sh.getRange(where[i], 6).setValue('');
        it.fail = 'Firebase said ' + code + ': ' + text.slice(0, 150);
      });
    }
    items.forEach(function (it) {
      pushLog({ title: it.title, who: it.who || (it.to || []).join(', '), result: it.count ? 'sent to ' + it.count + ' phone(s)' : 'not sent: ' + it.fail });
    });
  } catch (e) {
    console.log('Push failed: ' + e.message);
    pushLog({ title: items.map(function (it) { return it.title; }).join(', '), who: '', result: 'not sent: ' + e.message.slice(0, 200) });
  }
  return total;
}

// ---------------------------------------------------------------- iPhone notifications (Web Push, no Firebase needed)
// The iPhone app is a web app on the Home Screen. A push carries no text: the phone then asks webInbox with its own login.
// Its address is kept in the Push Token column of Sessions, like the Android token.

var WEB_PUSH_HOST = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com)\//;

function webPushKey(req, s) { return { ok: true, key: vapid().pub }; }

function webPushOn(req, s) {
  var url = str(req.endpoint);
  if (url.length > 600 || !WEB_PUSH_HOST.test(url)) return err('Notifications are not supported on this phone');
  var row = sessionRow(s), sh = sheet('Sessions'), n = sh.getLastRow();
  if (!row) return err('Please log in again');
  // The same phone with an older login: only the newest login gets notifications
  if (n > 1) sh.getRange(2, 6, n - 1, 1).getValues().forEach(function (r, i) {
    if (i + 2 !== row && str(r[0]) === url) sh.getRange(i + 2, 6).setValue('');
  });
  sh.getRange(row, 6).setValue(url);
  return { ok: true };
}

/** The last notifications of this person (kept 6 hours) */
function webInbox(req, s) {
  var list = JSON.parse(CacheService.getScriptCache().get('web_' + s.email) || '[]'), since = Number(req.since) || 0;
  return { ok: true, items: list.filter(function (x) { return x.at > since; }), last: list[0] || null };
}

/** Sends to the iPhones of the people in items. Returns how many per item. Never throws. */
function sendWebPushes(items) {
  var counts = items.map(function () { return 0; });
  try {
    var sh = sheet('Sessions'), n = sh.getLastRow(), cache = CacheService.getScriptCache();
    if (n < 2) return counts;
    var rows = sh.getRange(2, 1, n - 1, 6).getValues().map(function (r, i) { return { row: i + 2, email: normEmail(r[1]), url: str(r[5]) }; })
      .filter(function (r) { return WEB_PUSH_HOST.test(r.url); });
    var reqs = [], owner = [], where = [];
    if (!rows.length) return counts;
    items.forEach(function (it, k) {
      var told = {}, seen = {};
      rows.forEach(function (r) {
        if ((it.to || []).indexOf(r.email) < 0 || seen[r.url]) return;
        seen[r.url] = 1;
        if (!told[r.email]) {
          told[r.email] = 1;
          var list = JSON.parse(cache.get('web_' + r.email) || '[]');
          list.unshift({ at: Math.max(Date.now(), list.length ? list[0].at + 1 : 0), title: str(it.title).slice(0, 100), body: str(it.body).slice(0, 300), open: it.open || '' });
          cache.put('web_' + r.email, JSON.stringify(list.slice(0, 10)), 21600);
        }
        reqs.push({ url: r.url, method: 'post', payload: '', muteHttpExceptions: true, headers: { TTL: '86400', Urgency: 'high',
          Authorization: 'vapid t=' + vapidToken(/^https:\/\/[^\/]+/.exec(r.url)[0], r.email) + ', k=' + vapid().pub } });
        owner.push(k); where.push(r.row);
      });
    });
    if (reqs.length) UrlFetchApp.fetchAll(reqs).forEach(function (res, i) {
      var code = res.getResponseCode();
      if (code >= 200 && code < 300) counts[owner[i]]++;
      else if (code === 404 || code === 410) sh.getRange(where[i], 6).setValue('');     // removed from the Home Screen
      else console.log('iPhone push ' + code + ': ' + res.getContentText().slice(0, 200));
    });
  } catch (e) { console.log('iPhone push failed: ' + e.message); }
  return counts;
}

/**
 * The 9:00 AM reminder for iPhones (Android phones do it themselves).
 * Needs a trigger: Triggers > Add Trigger > remindIphones > Time-driven > Minutes timer > Every 10 minutes.
 * It does its work once a day, between 9:00 and 9:30, and returns at once at any other time.
 */
function remindIphones() {
  var now = new Date(), hm = Number(Utilities.formatDate(now, TZ, 'HHmm')), today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  if (hm < 900 || hm >= 930) return 0;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('REMINDED') === today) return 0;
  props.setProperty('REMINDED', today);
  if (Utilities.formatDate(now, TZ, 'u') === '7') return 0;                    // Sunday
  ensureSheets();
  if (holidays().indexOf(today) >= 0) return 0;
  var sh = sheet('Sessions'), n = sh.getLastRow(), day = {}, seen = {}, items = [];
  if (n < 2) return 0;
  daysBetween(today, today).forEach(function (v) { day[normEmail(v[D.email])] = v; });
  sh.getRange(2, 1, n - 1, 6).getValues().forEach(function (r) {
    var email = normEmail(r[1]), v = day[email];
    if (!email || seen[email] || !WEB_PUSH_HOST.test(str(r[5]))) return;
    seen[email] = 1;
    var det = v ? details(v) : { trips: [] }, chosen = v ? str(v[D.dayStatus]) : '', rule = chosen ? statusRule(chosen) : null;
    if (det.att || det.trips.length || (chosen && !(rule && rule.needsTrip))) return;
    items.push({ to: [email], who: email, open: 'status', title: 'You have not started work today',
      body: chosen ? 'Your status is "' + chosen + '", but no trip has been started. Tap START TRIP, or change your status if you are not working today.'
        : 'Please set your status for today: Working, Leave, WFH or other. If you do not choose a status, nothing will be saved for today.' });
  });
  return items.length ? sendPushes(items) : 0;
}

/** Who is sending (VAPID, ES256). Kept 5 hours. */
function vapidToken(origin, email) {
  var cache = CacheService.getScriptCache(), key = 'vapid_' + origin, old = cache.get(key);
  if (old) return old;
  var admin = employees().filter(function (e) { return e.access === 'ALL'; })[0];
  var part = function (o) { return b64url(JSON.stringify(o)); };
  var text = part({ typ: 'JWT', alg: 'ES256' }) + '.' +
    part({ aud: origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:' + (admin ? admin.email : email) });
  var jwt = text + '.' + ecSign(text, vapid().key);
  cache.put(key, jwt, 5 * 3600);
  return jwt;
}

function vapidSecret() {
  var props = PropertiesService.getScriptProperties(), s = props.getProperty('VAPID_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('VAPID_SECRET', s); }
  return s;
}
function vapid() {
  if (MEMO.__vapid) return MEMO.__vapid;
  var props = PropertiesService.getScriptProperties(), one = BigInt(1), n = ecCurve().n;
  var key = ecNumber(Utilities.computeHmacSha256Signature('vapid-key', vapidSecret())) % (n - one) + one;
  var pub = props.getProperty('VAPID_PUB');
  if (!pub) {
    var q = ecTimes(key);
    pub = ecB64([4].concat(ecBytes(q[0]), ecBytes(q[1])));
    props.setProperty('VAPID_PUB', pub);
  }
  return (MEMO.__vapid = { key: key, pub: pub });
}

// Apps Script has no ES256 signing, so the P-256 arithmetic is here (same as in EMS)
function ecCurve() {
  return { p: BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff'),
    n: BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
    g: [BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
        BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')] };
}
function ecMod(a, m) { var r = a % m; return r < BigInt(0) ? r + m : r; }
function ecInverse(a, m) {
  var r0 = m, r1 = ecMod(a, m), t0 = BigInt(0), t1 = BigInt(1), q, x;
  while (r1) { q = r0 / r1; x = r0 - q * r1; r0 = r1; r1 = x; x = t0 - q * t1; t0 = t1; t1 = x; }
  return ecMod(t0, m);
}
/** k x G */
function ecTimes(k) {
  var c = ecCurve(), p = c.p, zero = BigInt(0), one = BigInt(1), two = BigInt(2), three = BigInt(3);
  var add = function (a, b) {
    if (!a) return b;
    if (!b) return a;
    var s;
    if (a[0] === b[0]) {
      if (ecMod(a[1] + b[1], p) === zero) return null;
      s = (three * a[0] * a[0] - three) * ecInverse(two * a[1], p);
    } else s = (b[1] - a[1]) * ecInverse(b[0] - a[0], p);
    s = ecMod(s, p);
    var x = ecMod(s * s - a[0] - b[0], p);
    return [x, ecMod(s * (a[0] - x) - a[1], p)];
  };
  var out = null, step = c.g;
  while (k > zero) { if (k & one) out = add(out, step); step = add(step, step); k = k >> one; }
  return out;
}
function ecSign(text, key) {
  var n = ecCurve().n, one = BigInt(1), z = ecNumber(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text));
  for (var i = 0; ; i++) {
    var k = ecNumber(Utilities.computeHmacSha256Signature('vapid-k|' + i + '|' + text, vapidSecret())) % (n - one) + one;
    var r = ecTimes(k)[0] % n, s = ecMod(ecInverse(k, n) * (z + r * key), n);
    if (r && s) return ecB64(ecBytes(r).concat(ecBytes(s)));
  }
}
function ecNumber(bytes) { return BigInt('0x' + bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('')); }
function ecBytes(v) { return v.toString(16).padStart(64, '0').match(/../g).map(function (h) { return parseInt(h, 16); }); }
function ecB64(bytes) { return b64url(bytes.map(function (b) { return b > 127 ? b - 256 : b; })); }   // Apps Script bytes are -128..127

/**
 * Run this from the Apps Script editor (select checkNotifications ▸ Run, then open the Execution log).
 * It shows the server key, every approver in the Master and whether they can get notifications,
 * and the last notifications with what happened to each.
 */
function checkNotifications() {
  var out = [], cfg = pushConfig();
  if (!cfg) out.push('✗ FCM_SERVICE_ACCOUNT is missing or not valid JSON in Project Settings ▸ Script Properties');
  else {
    try { pushAccessToken(cfg); out.push('✓ Firebase key OK (project ' + cfg.project_id + ')'); }
    catch (e) { out.push('✗ Firebase key rejected: ' + e.message); }
  }
  var master = masterMap(), codes = {}, list = employees();
  Object.keys(master).forEach(function (k) {
    var m = master[k];
    [['ASM', m.asmCode, m.asmName], ['DRSM', m.drsmCode, m.drsmName], ['RSM', m.rsmCode, m.rsmName]].forEach(function (x) {
      if (x[1]) codes[x[1].toLowerCase()] = x[0] + ' ' + (x[2] || '') + ' (' + x[1] + ')';
    });
  });
  out.push('', 'Approvers:');
  Object.keys(codes).forEach(function (c) {
    var emails = list.filter(function (e) { return e.empCode.toLowerCase() === c; }).map(function (e) { return e.email; });
    var m = master[c];
    if (m && m.email && emails.indexOf(m.email) < 0) emails.push(m.email);
    var phones = emails.length ? tokensOf(emails) : 0;
    out.push((phones ? '✓ ' : '✗ ') + codes[c] + ' — ' + (!emails.length ? 'not linked: has not entered this Emp Code in the app (or put the email in Master column I)'
      : phones ? emails.join(', ') + ', ' + phones + ' phone(s)' : emails.join(', ') + ', no phone token: install the new app and open it once'));
  });
  var admins = list.filter(function (e) { return e.access === 'ALL'; }).map(function (e) { return e.email; });
  out.push('HR / Admin: ' + (admins.length ? admins.join(', ') + ', ' + tokensOf(admins) + ' phone(s)' : '✗ nobody has Report Access ALL'));
  out.push('', 'Last notifications:');
  JSON.parse(PropertiesService.getScriptProperties().getProperty('PUSH_LOG') || '[]').forEach(function (l) {
    out.push(l.at + '  ' + l.title + '  →  ' + (l.who || '') + '  :  ' + l.result);
  });
  var text = out.join('\n');
  console.log(text);
  return text;
}

function niceDay(k) { return Utilities.formatDate(fromDayKey(k), TZ, 'd MMM'); }

// ---------------------------------------------------------------- helpers

function rowsOf(name) {
  var sh = sheet(name);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, HEADERS[name].length).getValues();
}

function str(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function num(v) { return v === null || v === undefined || v === '' || !isFinite(Number(v)) ? '' : Number(v); }

/** User text must never become a formula in the sheet. */
function safe(v) { v = str(v).slice(0, 200); return /^[=+\-@]/.test(v) ? "'" + v : v; }

function dayKey(v) {
  if (v === '' || v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var m = /^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/.exec(str(v));
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return /^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : '';
}
function fromDayKey(k) { return new Date(k + 'T00:00:00+05:30'); }

/** "12, MG Road, Vijay Nagar, Indore, Madhya Pradesh 452010, India" -> "Vijay Nagar, Indore" */
function shortPlace(addr) {
  if (/^-?\d+\.\d+, -?\d+\.\d+$/.test(str(addr))) return '';   // only coordinates
  var p = str(addr).split(',').map(function (x) { return x.trim(); })
    .filter(function (x) { return x && x !== 'India' && !/^[0-9A-Z]{4,8}\+/.test(x); });
  if (p.length > 1 && /\d{6}$/.test(p[p.length - 1])) p.pop();     // "State 452010"
  return p.slice(-2).join(', ').replace(/^[\d\W]+/, '');
}

/** Creates missing sheets. Checked at most every 10 minutes (and once per request), so normal calls skip it. */
function ensureSheets(force) {
  if (!force && (MEMO.__sheets || CacheService.getScriptCache().get('sheets_ok_v4'))) { MEMO.__sheets = 1; return; }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.appendRow(HEADERS[name]);
      sh.getRange(1, 1, 1, HEADERS[name].length).setFontWeight('bold').setBackground('#D9F3EA');
      sh.setFrozenRows(1);
      if (name === 'Users' || name === 'Sessions') sh.hideSheet();
      if (name === 'Policy') sh.getRange(2, 1, DEFAULT_POLICY.length, DEFAULT_POLICY[0].length).setValues(DEFAULT_POLICY);
      if (name === 'Day Status') sh.getRange(2, 1, DEFAULT_STATUSES.length, 4).setValues(DEFAULT_STATUSES);
    } else if (name === 'Days' && str(sh.getRange(1, 1).getValue()) === 'Key') {
      migrateDays(ss, sh);
    } else if (sh.getLastColumn() < HEADERS[name].length) {
      // Sheet from an older version: add the new columns at the end
      sh.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]]).setFontWeight('bold');
    }
  });
  removeFoodAllowance(ss.getSheetByName('Policy'));
  var def = ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);
  MEMO.__sheets = 1;
  CacheService.getScriptCache().put('sheets_ok_v4', '1', 600);
}

/**
 * One time: the Policy sheet has no Food Allowance column any more, and DA Outstation of the ASM group is the new one.
 * A DA Outstation that was already changed by hand is kept. Does nothing once the column is gone.
 */
var NEW_DA_OS = { 'TDM': [1500, 550], 'ASM': [1600, 600], 'Sr. ASM': [1700, 600] };   // designation: [old, new]
function removeFoodAllowance(sh) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(20000);
  try {
    var all = sh.getDataRange().getValues(), head = all[0].map(str);
    var food = head.map(function (h) { return /^Food Allowance/i.test(h); }).indexOf(true), os = head.indexOf('DA Outstation');
    if (food < 0) return;
    if (os >= 0) all.forEach(function (r, i) {
      Object.keys(NEW_DA_OS).forEach(function (name) {
        if (i && normDesig(r[0]) === normDesig(name) && Number(r[os]) === NEW_DA_OS[name][0]) sh.getRange(i + 1, os + 1).setValue(NEW_DA_OS[name][1]);
      });
    });
    sh.deleteColumn(food + 1);
    SpreadsheetApp.flush();
    dropCache('Policy');
  } finally {
    lock.releaseLock();
  }
}

function sheet(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

/**
 * One time: the Days sheet of the older version (36 columns) becomes the short one.
 * A full copy of the old sheet is kept as "Days (old layout backup)"; delete it once everything looks right.
 * Columns that are not on the sheet any more go into the Details column, so nothing is lost.
 */
function migrateDays(ss, sh) {
  var n = sh.getLastRow(), w = sh.getLastColumn();
  var all = sh.getRange(1, 1, Math.max(n, 1), w).getValues(), head = all[0].map(str), rows = all.slice(1);
  var col = function (r, name) { var i = head.indexOf(name); return i < 0 ? '' : r[i]; };
  var bak = ss.getSheetByName('Days (old layout backup)') || ss.insertSheet('Days (old layout backup)');
  bak.getRange(1, 1, all.length, w).setValues(all);
  var out = rows.filter(function (r) { return str(col(r, 'Email')) && col(r, 'Date') !== ''; }).map(function (r) {
    var det;
    try { det = JSON.parse(str(col(r, 'Details (app data, do not edit)')) || '{}'); } catch (e) { det = {}; }
    det.trips = det.trips || []; det.bills = det.bills || [];
    if (str(col(r, 'Attendance'))) det.att = str(col(r, 'Attendance'));
    var t = function (name) { var x = col(r, name); return Object.prototype.toString.call(x) === '[object Date]' ? x.getTime() : null; };
    if (t('Status Set At')) det.statusAt = t('Status Set At');
    var st = str(col(r, 'Expense Status')), pt = Number(col(r, 'Public Transport')) || 0;
    if (st) det.x = { pt: pt, at: t('Submitted At'), by: str(col(r, 'Decided By')), byAt: t('Decided At') };
    var fare = Number(col(r, 'Travel Fare')) || 0, km = Number(col(r, 'KM')) || 0;
    var v = HEADERS.Days.map(function () { return ''; });
    v[D.date] = col(r, 'Date'); v[D.empCode] = col(r, 'Emp Code'); v[D.name] = col(r, 'Emp Name'); v[D.desig] = col(r, 'Designation');
    v[D.hq] = col(r, 'HQ'); v[D.dayStatus] = col(r, 'Day Status'); v[D.ws] = col(r, 'Working Status'); v[D.mode] = col(r, 'Travel Mode');
    v[D.km] = st ? col(r, 'KM') : (det.trips.length ? dayKm(det.trips).km : '');
    v[D.rate] = fare && km ? r2(fare / km) : '';
    v[D.fare] = st ? r2(fare + pt) : ''; v[D.da] = col(r, 'DA'); v[D.meet] = col(r, 'Meeting Allowance'); v[D.night] = col(r, 'Night Travel');
    v[D.bills] = col(r, 'Bills Total'); v[D.total] = col(r, 'Grand Total'); v[D.withName] = col(r, 'Working With');
    v[D.exStatus] = st; v[D.approver] = col(r, 'Approver'); v[D.remark] = col(r, 'Remark'); v[D.email] = col(r, 'Email');
    v[D.details] = JSON.stringify(det);
    return v.map(function (x) { return typeof x === 'string' && /^[=+\-@]/.test(x) ? "'" + x : x; });
  });
  sh.clearContents();
  sh.getRange(1, 1, 1, HEADERS.Days.length).setValues([HEADERS.Days]).setFontWeight('bold').setBackground('#D9F3EA');
  if (out.length) {
    sh.getRange(2, 1, out.length, HEADERS.Days.length).setValues(out);
    sh.getRange(2, D.date + 1, out.length, 1).setNumberFormat('dd-MM-yyyy');
  }
  sh.setFrozenRows(1);
  bak.hideSheet();
}

function findUser(email) {
  var sh = sheet('Users');
  if (!sh || sh.getLastRow() < 2) return null;
  var cell = sh.getRange('A:A').createTextFinder(email).matchEntireCell(true).findNext();
  if (!cell) return null;
  return { row: cell.getRow(), values: sh.getRange(cell.getRow(), 1, 1, 6).getValues()[0] };
}

/** Login check of every call. Kept 1 hour in the cache, so most calls do not search the Sessions sheet (faster). */
/**
 * One row per person and device in Sessions: a new login updates that row, no new row is added.
 * Token Hash holds the last 5 logins of the row, so the same person can use two computers ("Web") at once.
 * Extra rows of the same person and device (from earlier versions) are merged into it. Called with the script lock held.
 */
function saveSession(h, email, device, now) {
  var sh = sheet('Sessions'), n = sh.getLastRow(), rows = [];
  if (n > 1) sh.getRange(2, 1, n - 1, 6).getValues().forEach(function (v, i) {
    if (normEmail(v[1]) === email && str(v[2]) === str(device)) rows.push({ row: i + 2, v: v });
  });
  if (!rows.length) { sh.appendRow([h, email, device, now, now, '']); return; }
  var hashes = [h], push = '';
  rows.slice().reverse().forEach(function (x) {                      // newest first
    str(x.v[0]).split(' ').forEach(function (k) { if (k && hashes.indexOf(k) < 0) hashes.push(k); });
    push = push || str(x.v[5]);
  });
  sh.getRange(rows[0].row, 1, 1, 6).setValues([[hashes.slice(0, 5).join(' '), email, device, now, now, push]]);
  for (var i = rows.length - 1; i > 0; i--) sh.deleteRow(rows[i].row);
}

function findSession(token) {
  if (!token) return null;
  var h = hash(token, 'session'), cache = CacheService.getScriptCache(), hit = cache.get('ses_' + h);
  if (hit) return JSON.parse(hit);
  var sh = sheet('Sessions');
  if (!sh || sh.getLastRow() < 2) return null;
  var cell = sh.getRange('A:A').createTextFinder(h).findNext();
  if (!cell) return null;
  var v = sh.getRange(cell.getRow(), 1, 1, 5).getValues()[0];
  var s = { row: cell.getRow(), email: v[1], device: v[2], h: h };
  cache.put('ses_' + h, JSON.stringify(s), 3600);
  return s;
}
/** Before writing to the session row: it must still be this login (rows may have been moved by hand) */
function sessionRow(s) {
  var sh = sheet('Sessions');
  if (s.h && str(sh.getRange(s.row, 1).getValue()).split(' ').indexOf(s.h) < 0) {
    CacheService.getScriptCache().remove('ses_' + s.h);
    var again = findSession(s.token || '');
    if (!again) return 0;
    s.row = again.row;
  }
  return s.row;
}

function touchSession(s) {
  var row = sessionRow(s);
  if (row) sheet('Sessions').getRange(row, 5).setValue(new Date());
}

function normEmail(e) {
  e = String(e || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

function hash(value, salt) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + value);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function fmtDur(ms) {
  var m = Math.max(0, Math.round(ms / 60000));
  return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
}

/** Place name from coordinates (Google Maps). Falls back to coordinates. */
/** Address of a point. Kept 6 hours by ~100 m square, so HQ and repeat places need no Google call (faster upload). */
function place(lat, lng) {
  lat = Number(lat); lng = Number(lng);
  var cache = CacheService.getScriptCache(), key = 'geo_' + lat.toFixed(3) + '_' + lng.toFixed(3);
  var hit = cache.get(key);
  if (hit) return hit;
  try {
    var res = Maps.newGeocoder().reverseGeocode(lat, lng);
    if (res.status === 'OK' && res.results.length) {
      cache.put(key, res.results[0].formatted_address, 21600);
      return res.results[0].formatted_address;
    }
  } catch (e) {}
  return lat.toFixed(5) + ', ' + lng.toFixed(5);
}

function err(msg) { return { ok: false, error: msg }; }
