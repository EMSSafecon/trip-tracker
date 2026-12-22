/**
 * Trip Tracker — Google Sheet backend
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
 *   Days        – THE main sheet. One row per employee per day: day status, attendance, trips summary,
 *                 expense, approval. The last column holds the app's trip details (do not edit it).
 *   Day Status  – the statuses employees choose each day and what each one means (trip / expense / counts as)
 *   Policy      – Domestic Travel Policy per designation (DA, food, meeting, night, per km, km limits)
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
var APP_NAME = 'Trip Tracker';

var HEADERS = {
  Days: ['Key', 'Date', 'Email', 'Emp Code', 'Emp Name', 'Designation', 'HQ', 'Day Status', 'Attendance', 'Status Set At',
         'First Start', 'Last End', 'Trips', 'GPS KM', 'Road KM', 'Places', 'Route Map',
         'Working Status', 'Travel Mode', 'KM', 'Travel Fare', 'DA', 'Meeting Allowance', 'Night Travel', 'Public Transport',
         'Bills Total', 'Grand Total', 'Working With', 'Bills', 'Expense Status', 'Submitted At', 'Approver',
         'Decided By', 'Decided At', 'Remark', 'Details (app data, do not edit)'],
  'Day Status': ['Status', 'Needs Trip', 'Expense', 'Counts As'],
  Users: ['Email', 'PIN Hash', 'Salt', 'Registered At', 'Last Login', 'Device'],
  Sessions: ['Token Hash', 'Email', 'Device', 'Logged In At', 'Last Seen', 'Push Token'],
  Employees: ['Email', 'Emp Code', 'Emp Name', 'Designation', 'HQ', 'Travel Mode',
              'Manager Email', 'Report Access', 'HQ Lat', 'HQ Lng', 'Linked At', 'RC Photo'],
  Policy: ['Designation', 'Group', 'Bike (per km)', 'Car Diesel (per km)', 'Car CNG (per km)', 'Car Petrol (per km)',
           'DA HQ', 'DA EX-HQ', 'DA Outstation', 'Food Allowance (hotel by Travel Desk)', 'Meeting Allowance',
           'Night Travel', 'Max KM per day', 'Max KM per month'],
  Master: ['Emp Code', 'Emp Name', 'Designation', 'HQ', 'ASM Code', 'ASM Name', 'RSM Code', 'RSM Name', 'Email (optional)',
           'DRSM Code', 'DRSM Name'],
  CarRequests: ['Request ID', 'Email', 'Emp Code', 'Name', 'Designation', 'Month', 'RC Photo', 'Requested At',
                'Approver Code', 'Approver', 'Status', 'Decided By', 'Decided At', 'Remark'],
  Holidays: ['Date', 'Holiday']
};

// Column positions in the Days sheet (0 = column A)
var D = { key: 0, date: 1, email: 2, empCode: 3, name: 4, desig: 5, hq: 6, dayStatus: 7, attendance: 8, statusAt: 9,
          firstStart: 10, lastEnd: 11, trips: 12, gpsKm: 13, roadKm: 14, places: 15, route: 16,
          ws: 17, mode: 18, km: 19, fare: 20, da: 21, meet: 22, night: 23, pt: 24, billsTotal: 25, total: 26,
          withName: 27, bills: 28, exStatus: 29, submitted: 30, approver: 31, decidedBy: 32, decidedAt: 33, remark: 34,
          details: 35 };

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
// Domestic Travel Policy (Annexure-I). Car: Diesel/CNG and Petrol rates as in the old Expense Report page.
var DEFAULT_POLICY = [
  ['TVSO',    'VSO', 3.65, 6.75, 6.75, 7.75, 150, 200,  700, '', 100, 100, 150, 2400],
  ['VSO',     'VSO', 3.65, 6.75, 6.75, 7.75, 175, 275,  850, '', 150, 100, 150, 2400],
  ['TDE',     'VSO', 3.65, 6.75, 6.75, 7.75, 175, 275,  850, '', 150, 100, 150, 2400],
  ['Sr. VSO', 'VSO', 3.65, 6.75, 6.75, 7.75, 200, 300, 1000, '', 175, 100, 150, 2400],
  ['TDM',     'ASM', 3.65, 8.75, 8.75, 8.75, 250, 350, 1500, 550, 225, 125, '', ''],
  ['ASM',     'ASM', 3.65, 8.75, 8.75, 8.75, 275, 375, 1600, 600, 250, 150, '', ''],
  ['Sr. ASM', 'ASM', 3.65, 8.75, 8.75, 8.75, 300, 400, 1700, 650, 275, 175, '', '']
];

// ---------------------------------------------------------------- entry points

function doPost(e) {
  var out;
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
      case 'report':      out = withSession(req, report); break;
      case 'saveExpense': out = withSession(req, saveExpense); break;
      case 'decide':      out = withSession(req, decide); break;
      case 'carRequest':  out = withSession(req, carRequest); break;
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

/** Called by the report page in the browser. Reading only. */
function webCall(action, req) {
  try {
    if (action === 'loginPin') return loginPin(req);
    if (action === 'report') return withSession(req, report);
    if (action === 'decide') return withSession(req, decide);
    return err('Unknown action');
  } catch (ex) {
    return err('Server error: ' + ex.message);
  }
}

function withSession(req, fn) {
  var s = findSession(req.token);
  if (!s) return { ok: false, auth: false, error: 'Logged out. Please log in again' };
  return fn(req, s);
}

/** Run this once from the editor to create the sheets and grant permissions. */
function setup() {
  ensureSheets();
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
    sheet('Sessions').appendRow([hash(token, 'session'), email, req.device || '', now, now]);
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
    sheet('Sessions').appendRow([hash(token, 'session'), email, req.device || 'Web', now, now]);
    return { ok: true, token: token, email: email };
  } finally {
    lock.releaseLock();
  }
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

    det.trips.push({
      start: Number(t.start), end: Number(t.end), km: r2(t.km), roadKm: r2((Number(t.km) || 0) + (road - straight) / 1000),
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
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- Days sheet (one row per person per day)

function dayId(email, date) { return email + '|' + date; }

/** The row of this person and date, or null. Reads only the Key column, so it stays fast. */
function findDay(email, date) {
  var sh = sheet('Days'), n = sh.getLastRow();
  if (n < 2) return null;
  var keys = sh.getRange(2, 1, n - 1, 1).getValues(), k = dayId(email, date);
  for (var i = keys.length - 1; i >= 0; i--) {
    if (keys[i][0] === k) return { rowNo: i + 2, v: sh.getRange(i + 2, 1, 1, HEADERS.Days.length).getValues()[0] };
  }
  return null;
}

function newDay(email, date) {
  var v = HEADERS.Days.map(function () { return ''; });
  v[D.key] = dayId(email, date); v[D.date] = fromDayKey(date); v[D.email] = email;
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

/** Fills the readable trip columns from the trip details */
function summarize(v, det) {
  var T = det.trips;
  v[D.trips] = T.length || '';
  v[D.firstStart] = T.length ? new Date(T[0].start) : '';
  v[D.lastEnd] = T.length ? new Date(T[T.length - 1].end) : '';
  v[D.gpsKm] = T.length ? r2(T.reduce(function (a, t) { return a + (Number(t.km) || 0); }, 0)) : '';
  v[D.roadKm] = T.length ? dayKm(T).km : '';
  var first = T.length ? shortPlace(T[0].startPlace) : '', out = [];
  T.forEach(function (t) {
    t.stops.forEach(function (st) { out.push(shortPlace(st.place)); });
    out.push(shortPlace(t.endPlace));
  });
  out = out.filter(function (p, i) { return p && out.indexOf(p) === i; });
  if (out.length > 1) out = out.filter(function (p) { return p !== first; });
  v[D.places] = safe(out.slice(0, 6).join(', '));
  v[D.route] = T.length ? T[T.length - 1].route : '';
}

function writeDay(rowNo, v, det) {
  if (det) v[D.details] = JSON.stringify(det);
  var sh = sheet('Days'), r = rowNo || sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, v.length).setValues([v]);
  if (!rowNo) {
    sh.getRange(r, D.date + 1).setNumberFormat('dd-MM-yyyy');
    sh.getRange(r, D.firstStart + 1, 1, 2).setNumberFormat('hh:mm AM/PM');
    sh.getRange(r, D.statusAt + 1).setNumberFormat('dd-MM-yyyy hh:mm');
    sh.getRange(r, D.submitted + 1).setNumberFormat('dd-MM-yyyy hh:mm');
    sh.getRange(r, D.decidedAt + 1).setNumberFormat('dd-MM-yyyy hh:mm');
  }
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

var TA_ON_HQ = false;     // Policy: "No TA allowed for Local working" -> no per-km fare / bus fare on HQ days
var KM_SOURCE = 'GPS';   // km come from GPS (road corrected). Meter readings are not used.
var METER_DIFF_PCT = 20; // meter and GPS differ by more than this % (and 3 km) -> shown as a warning

function r2(v) { return Math.round((Number(v) || 0) * 100) / 100; }
function has(v) { return v !== '' && v !== null && v !== undefined && isFinite(Number(v)); }

/** GPS km of a trip (road corrected when the server has done it) */
function tripGpsKm(t) { return r2(has(t.roadKm) ? t.roadKm : t.km); }

/** trips = [{km, roadKm, meterKm}] of one day */
function dayKm(trips) {
  var gps = 0, meter = 0, allMeter = trips.length > 0;
  trips.forEach(function (t) {
    gps += tripGpsKm(t);
    if (has(t.meterKm)) meter += Number(t.meterKm); else allMeter = false;
  });
  gps = r2(gps);
  meter = allMeter ? r2(meter) : null;
  var useMeter = KM_SOURCE === 'METER' && meter !== null;
  return { km: useMeter ? meter : gps, gps: gps, meter: meter, source: useMeter ? 'Meter' : 'GPS',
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

/** DA for the day. Outstation with the hotel booked by the Travel Desk = Food Allowance only (policy). */
function daFor(pol, ws, hotelByDesk) {
  if (!pol) return null;
  if (ws === 'OS' && hotelByDesk && has(pol.food)) return Number(pol.food);
  var v = pol[{ 'HQ': 'daHQ', 'EX-HQ': 'daEXHQ', 'OS': 'daOS' }[ws]];
  return has(v) ? Number(v) : null;
}

/** i = {km, travelMode, workingStatus, meeting, night, hotelByDesk, publicTransport, bills: [{amt}]} */
function calcExpense(i, pol) {
  var ta = i.workingStatus !== 'HQ' || TA_ON_HQ;           // Policy: no TA for local (HQ) working
  var pt = i.travelMode === 'Public Transport';
  var fare = ta && !pt ? r2(r2(i.km) * farePerKm(pol, i.travelMode)) : 0;
  var pub = ta && pt ? r2(i.publicTransport) : 0;
  var da = daFor(pol, i.workingStatus, i.hotelByDesk);
  var meet = i.meeting && pol ? r2(pol.meeting) : 0;
  var night = i.night && pol ? r2(pol.night) : 0;
  var bills = r2((i.bills || []).reduce(function (a, b) { return a + (Number(b.amt) || 0); }, 0));
  return { travelFare: fare, publicTransport: pub, da: da, meetingAllow: meet, nightTravel: night, billsTotal: bills,
           noTA: !ta, grandTotal: r2(fare + pub + (da || 0) + meet + night + bills) };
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
  var d = normDesig(designation);
  var hit = cachedRows('Policy').filter(function (r) { return d && normDesig(r[0]) === d; })[0];
  if (!hit) return null;
  return { designation: str(hit[0]), group: str(hit[1]), bike: hit[2], carDiesel: hit[3], carCng: hit[4], carPetrol: hit[5],
           daHQ: hit[6], daEXHQ: hit[7], daOS: hit[8], food: hit[9], meeting: hit[10], night: hit[11],
           maxDay: hit[12], maxMonth: hit[13] };
}

/** ASM / RSM of an employee, from the Master sheet */
function teamOf(code, master) {
  var m = (master || masterMap())[str(code).toLowerCase()] || {};
  return { asmCode: m.asmCode || '', asmName: m.asmName || '', rsmCode: m.rsmCode || '', rsmName: m.rsmName || '' };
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
    var ap = approverFor(e.empCode, master || masterMap());
    p.approver = ap.name + (ap.role ? ' (' + ap.role + ')' : '');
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
  var sh = sheet('Holidays');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
    .map(function (r) { return dayKey(r[0]); }).filter(String);
}

function config(req, s) {
  ensureSheets();
  return { ok: true, email: s.email, profile: publicProfile(employee(s.email), true), holidays: holidays(), statuses: statusList() };
}

// ---------------------------------------------------------------- attendance

/** req.days = [{date:'yyyy-MM-dd', status:'Present'|'Late'|'Leave', startedAt: ms}] */
/** From the phone: req.days = [{date, status: Present|Late|Leave|Off, dayStatus, startedAt}] */
function saveAttendance(req, s) {
  var names = statusList().map(function (x) { return x.name; });
  var days = (req.days || []).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d.date); });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSheets();
    days.forEach(function (d) {
      var f = findDay(s.email, d.date), v = f ? f.v : newDay(s.email, d.date), det = details(v), changed = !f;
      if (['Present', 'Late', 'Leave', 'Off'].indexOf(d.status) >= 0 && v[D.attendance] !== d.status) { v[D.attendance] = d.status; changed = true; }
      if (names.indexOf(d.dayStatus) >= 0 && v[D.dayStatus] !== d.dayStatus && !lockedDay(v)) {
        v[D.dayStatus] = d.dayStatus; v[D.statusAt] = new Date(); changed = true;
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
    var f = findDay(s.email, date), v = f ? f.v : newDay(s.email, date);
    if (lockedDay(v)) return err('The expense of this day is approved, the status can no longer be changed');
    v[D.dayStatus] = rule.name; v[D.statusAt] = new Date();
    if (rule.countsAs !== 'Present') v[D.attendance] = rule.countsAs;
    else if (v[D.attendance] === 'Leave' || v[D.attendance] === 'Off' || !v[D.attendance]) v[D.attendance] = 'Present';
    if (rule.expense === 'None' && v[D.exStatus] && v[D.exStatus] !== 'Approved') clearExpense(v);
    writeDay(f && f.rowNo, v);
    return { ok: true, day: dayView(v) };
  } finally {
    lock.releaseLock();
  }
}

function clearExpense(v) {
  for (var c = D.ws; c <= D.remark; c++) v[c] = '';
}

function dayView(v) {
  return { email: normEmail(v[D.email]), date: dayKey(v[D.date]), status: str(v[D.attendance]), dayStatus: str(v[D.dayStatus]),
           startedAt: details(v).startedAt || null };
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
  var people = visibleEmails(s.email);
  var rows = daysBetween(from, to).filter(function (v) { return people[normEmail(v[D.email])]; });
  var trips = [], attendance = [], expenses = [];
  rows.forEach(function (v) {
    var email = normEmail(v[D.email]), date = dayKey(v[D.date]), det = details(v);
    det.trips.forEach(function (t) { trips.push(Object.assign({ email: email, date: date }, t)); });
    if (v[D.attendance] || v[D.dayStatus]) attendance.push(dayView(v));
    if (str(v[D.exStatus])) expenses.push(expenseView(v));
  });
  var me = people[s.email], q = approvalQueue(s.email);
  var mine = rows.filter(function (v) { return normEmail(v[D.email]) === s.email; });
  return { ok: true, email: s.email, profile: me.empCode ? me : null, holidays: holidays(), statuses: statusList(),
           people: Object.keys(people).map(function (k) { return people[k]; }),
           trips: trips, attendance: attendance, expenses: expenses,
           isApprover: q.isApprover, approvals: q.items, others: q.others,
           car: me.empCode ? carStatus(s.email, from.slice(0, 7), '', mine) : null };
}

function expenseView(v) {
  var st = str(v[D.exStatus]), det = details(v);
  return { id: str(v[D.key]), entryCode: str(v[D.key]), email: normEmail(v[D.email]), date: dayKey(v[D.date]), fromApp: true,
           empCode: str(v[D.empCode]), name: str(v[D.name]), designation: str(v[D.desig]), hq: str(v[D.hq]),
           dayStatus: str(v[D.dayStatus]), workingStatus: str(v[D.ws]), places: str(v[D.places]),
           workingWithName: str(v[D.withName]), travelMode: str(v[D.mode]), km: Number(v[D.km]) || 0,
           travelFare: Number(v[D.fare]) || 0, da: Number(v[D.da]) || 0, meetingAllow: Number(v[D.meet]) || 0,
           nightTravel: Number(v[D.night]) || 0, publicTransport: Number(v[D.pt]) || 0, billsTotal: Number(v[D.billsTotal]) || 0,
           grandTotal: Number(v[D.total]) || 0,
           bills: det.bills.map(function (b, i) { return { n: i + 1, amt: b.amt, remark: b.remark, photo: b.photo }; }),
           state: st, approver: str(v[D.approver]), submitted: dayKey(v[D.submitted]),
           decided: st === 'Approved' || st === 'Rejected'
             ? { action: st, by: str(v[D.decidedBy]), at: dayKey(v[D.decidedAt]), remark: str(v[D.remark]) } : null };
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
    var v = f.v, det = details(v);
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
    if (daFor(pol, ws, req.hotelByDesk === true) === null) return err(ws + ' DA is not filled in the Policy sheet. Please contact the admin');
    if (/^Car/.test(mode)) {
      var cs = carStatus(s.email, month(date), date, monthRows(s.email, month(date)));
      if (cs.left <= 0) return err('Not eligible for car on this date. ' +
        (cs.pending ? 'Your car request is waiting for approval.' : 'Send a car request for approval first.'));
    }

    var km = daOnly ? 0 : dayKm(det.trips).km;
    var c = calcExpense({ km: km, travelMode: mode, workingStatus: ws, meeting: req.meeting === true, night: req.night === true,
      hotelByDesk: req.hotelByDesk === true, publicTransport: daOnly ? 0 : req.publicTransport, bills: bills }, pol);
    var team = teamOf(emp.empCode, master), withNames = [];
    if (req.withAsm === true && team.asmName) withNames.push(team.asmName);
    if (req.withRsm === true && team.rsmName) withNames.push(team.rsmName);
    var tag = 'TT-' + emp.empCode + '-' + date.replace(/-/g, '');
    det.bills = bills.map(function (b, n) {
      var photo = '';
      if (b.photo) photo = savePhoto(b.photo, tag + '-bill' + (n + 1));
      else if (b.keep >= 1 && det.bills[b.keep - 1]) photo = det.bills[b.keep - 1].photo || '';
      return { amt: r2(b.amt), remark: str(b.remark).slice(0, 200), photo: photo };
    });
    var ap = approverFor(emp.empCode, master);

    v[D.empCode] = emp.empCode; v[D.name] = prof.name; v[D.desig] = prof.designation; v[D.hq] = prof.hq;
    v[D.ws] = ws; v[D.mode] = mode; v[D.km] = km; v[D.fare] = c.travelFare; v[D.da] = c.da; v[D.meet] = c.meetingAllow; v[D.night] = c.nightTravel; v[D.pt] = c.publicTransport;
    v[D.billsTotal] = c.billsTotal; v[D.total] = c.grandTotal; v[D.withName] = safe(withNames.join(', '));
    v[D.bills] = safe(det.bills.map(function (b) { return '₹' + b.amt + ' ' + b.remark; }).join(', '));
    v[D.exStatus] = 'Submitted'; v[D.submitted] = new Date(); v[D.approver] = ap.name + (ap.role ? ' (' + ap.role + ')' : '');
    v[D.decidedBy] = ''; v[D.decidedAt] = ''; v[D.remark] = '';
    writeDay(f.rowNo, v, det);

    // Remember for next time, so there is less to fill
    var es = sheet('Employees');
    if (mode) es.getRange(emp.row, 6).setValue(mode);
    if (emp.hqLat === null && num(req.hqLat) !== '' && num(req.hqLng) !== '')
      es.getRange(emp.row, 9, 1, 2).setValues([[num(req.hqLat), num(req.hqLng)]]);
    dropCache('Employees');

    pushes.push({ to: approverEmails(emp.empCode, master), who: approverLabel(emp.empCode, master), title: 'Expense for approval',
      body: prof.name + ' • ' + niceDay(date) + ' • ₹' + c.grandTotal + ' (' + ws + ')', open: 'appr' });
    return { ok: true, expense: expenseView(v), car: carStatus(s.email, month(date), '', monthRows(s.email, month(date))) };
  } finally {
    lock.releaseLock();
    sendPushes(pushes);
  }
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
 * VSO group (TVSO, VSO, TDE, Sr. VSO): ASM -> DRSM -> RSM -> Admin.
 * ASM group (TDM, ASM, Sr. ASM):        RSM -> DRSM -> Admin.
 * Admin = anyone with Report Access "ALL" in the Employees sheet (HR).
 */
function approverFor(code, master) {
  var m = master[str(code).toLowerCase()];
  if (!m) return { code: '', name: 'Admin', role: '' };
  var pol = policyFor(m.designation);
  var group = pol ? pol.group : (/vso|tde/i.test(m.designation) ? 'VSO' : 'ASM');
  var chain = group === 'VSO' ? ['asm', 'drsm', 'rsm'] : ['rsm', 'drsm'];
  for (var i = 0; i < chain.length; i++) {
    var c = m[chain[i] + 'Code'];
    if (c) return { code: c, name: m[chain[i] + 'Name'] || c, role: chain[i].toUpperCase() };
  }
  return { code: '', name: 'Admin', role: '' };
}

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
    if (!(k in memo)) memo[k] = approverFor(k, master);
    return memo[k];
  };
  var items = [], others = [];
  waitingDays().forEach(function (v) {
    var ap = decider(v[D.empCode]), x = expenseView(v);
    x.kind = 'expense';
    if (admin || (!!myCode && ap.code.toLowerCase() === myCode)) { if (items.length < 300) items.push(x); }
    else if (inTeam(v[D.empCode], myCode, master) && others.length < 300) others.push(x);
  });
  rowsOf('CarRequests').forEach(function (v) {
    if (str(v[10]) !== 'Pending') return;
    var it = { kind: 'car', id: str(v[0]), empCode: str(v[2]), name: str(v[3]), designation: str(v[4]), month: monthKey(v[5]),
               rcPhoto: str(v[6]), requested: dayKey(v[7]), approver: str(v[9]) };
    if (admin || (!!myCode && decider(v[2]).code.toLowerCase() === myCode)) items.push(it);
    else if (inTeam(v[2], myCode, master)) others.push(it);
  });
  var order = function (a, b) { return (a.date || a.month) < (b.date || b.month) ? -1 : 1; };
  return { isApprover: true, items: items.sort(order), others: others.sort(order) };
}

/** req = {items: [{kind: 'expense'|'car', id}], decision: 'Approved'|'Rejected', remark} */
function decide(req, s) {
  var action = str(req.decision), remark = str(req.remark).slice(0, 300);
  if (action !== 'Approved' && action !== 'Rejected') return err('Bad action');
  if (action === 'Rejected' && !remark) return err('Please write the reason for rejecting');
  var items = (req.items || []).slice(0, 300);
  if (!items.length) return err('Nothing selected');
  var lock = LockService.getScriptLock(), told = {};
  lock.waitLock(30000);
  try {
    ensureSheets();
    var me = employee(s.email), master = masterMap(), admin = isAdmin(s.email);
    var myCode = me && me.empCode ? me.empCode.toLowerCase() : '';
    var myName = (master[myCode] && master[myCode].name) || (me && me.name) || s.email;
    var allowed = function (code) { return admin || (!!myCode && approverFor(code, master).code.toLowerCase() === myCode); };
    var done = 0, now = new Date();
    var cr = sheet('CarRequests'), cars = rowsOf('CarRequests'), days = sheet('Days');
    items.forEach(function (it) {
      if (it.kind === 'expense') {
        var k = str(it.id).split('|'), f = k.length === 2 ? findDay(k[0], k[1]) : null;
        if (!f || f.v[D.exStatus] !== 'Submitted' || !allowed(f.v[D.empCode])) return;
        days.getRange(f.rowNo, D.exStatus + 1).setValue(action);
        days.getRange(f.rowNo, D.decidedBy + 1, 1, 3).setValues([[myName, now, safe(remark)]]);
        (told[k[0]] = told[k[0]] || []).push(niceDay(k[1]) + ' ₹' + (Number(f.v[D.total]) || 0));
        done++;
      } else if (it.kind === 'car') {
        for (var j = 0; j < cars.length; j++) {
          if (str(cars[j][0]) !== str(it.id)) continue;
          if (str(cars[j][10]) !== 'Pending' || !allowed(cars[j][2])) break;
          cr.getRange(j + 2, 11, 1, 4).setValues([[action, myName, now, safe(remark)]]);
          (told[normEmail(cars[j][1])] = told[normEmail(cars[j][1])] || []).push('Car for ' + monthKey(cars[j][5]));
          done++; break;
        }
      }
    });
    if (!done) return err('Nothing could be changed. It may already be decided, or it is not in your approval list');
    return { ok: true, done: done };
  } finally {
    lock.releaseLock();
    sendPushes(Object.keys(told).map(function (email) {
      var list = told[email];
      return { to: [email], who: email, open: 'cal', title: (list.length > 1 ? list.length + ' items ' : '') + action + ' by ' + myName,
               body: list.slice(0, 5).join(', ') + (action === 'Rejected' && remark ? ' — ' + remark : '') };
    }));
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
    if (req.rcPhoto) {
      rc = savePhoto(req.rcPhoto, 'RC-' + emp.empCode + '-' + Utilities.formatDate(now, TZ, 'yyyyMMdd-HHmm'));
      sheet('Employees').getRange(emp.row, 12).setValue(rc);
      dropCache('Employees');
    }
    if (!rc) return err('Please add a photo of the vehicle RC');
    var ap = approverFor(emp.empCode, master);
    try {
      sendPushes([{ to: approverEmails(emp.empCode, master), who: approverLabel(emp.empCode, master), title: 'Car request', open: 'appr',
                    body: prof.name + ' wants to work by car in ' + month + ' (' + CAR_DAYS_PER_APPROVAL + ' days)' }]);
    } catch (e) {}
    sheet('CarRequests').appendRow(['CAR-' + Utilities.getUuid().slice(0, 8), s.email, emp.empCode, prof.name, prof.designation,
      "'" + month, rc, now, ap.code, ap.name, 'Pending', '', '', '']);
    return { ok: true, car: carStatus(s.email, month, '', rows) };
  } finally {
    lock.releaseLock();
  }
}

/** Rows of a sheet that is read on every call (Master, Policy, Employees), kept for CACHE_SECONDS */
function cachedRows(name) {
  var cache = CacheService.getScriptCache(), key = 'rows_' + name;
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var rows = rowsOf(name), text = JSON.stringify(rows);
  if (text.length < 90000) cache.put(key, text, CACHE_SECONDS);
  return rows;
}
function dropCache(name) { CacheService.getScriptCache().remove('rows_' + name); }

// ---------------------------------------------------------------- push notifications (Firebase Cloud Messaging)

function savePushToken(req, s) {
  var t = str(req.push);
  if (!/^[\w:\-.]{20,4096}$/.test(t)) return err('Bad token');
  sheet('Sessions').getRange(s.row, 6).setValue(t);
  return { ok: true, enabled: !!pushConfig() };
}

/**
 * "Test notification" button. Saves this phone's token (sent along, so there is no wait),
 * sends a test push, and checks whether this person's approver can get notifications too.
 */
function pushTest(req, s) {
  if (req.push) {
    var t = str(req.push);
    if (/^[\w:\-.]{20,4096}$/.test(t)) sheet('Sessions').getRange(s.row, 6).setValue(t);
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
    sent = sendPushes([{ to: [s.email], who: s.email, title: 'Trip Tracker', body: 'Notifications are working ✓', open: 'cal' }]);
    lines.push(sent ? '✓ This phone: test sent (' + sent + ')' : '✗ This phone: ' + lastPushProblem());
  }
  var emp = employee(s.email);
  if (emp && emp.empCode) {
    var master = masterMap(), ap = approverFor(emp.empCode, master);
    var to = approverEmails(emp.empCode, master), label = approverLabel(emp.empCode, master);
    if (!to.length) lines.push('✗ Your approver (' + label + ') has not opened the app with this Emp Code yet, so they cannot be notified.');
    else {
      var phones = tokensOf(to);
      lines.push(phones ? '✓ Your approver (' + label + '): app linked, ' + phones + ' phone(s) ready'
                        : '✗ Your approver (' + label + '): logged in, but their phone has no notification token. They must install the new app and open it once.');
    }
  } else lines.push('• Enter your Emp Code in the app to check your approver.');
  return { ok: true, sent: sent, report: lines.join('\n') };
}

/** Count for the badge on the home screen */
function inbox(req, s) {
  var q = approvalQueue(s.email);
  return { ok: true, waiting: q.items.length };
}

/**
 * Who gets the approval notification: the approver's logged-in phones; Admin = everyone with Report Access ALL.
 * The approver is found by Emp Code in Employees (they linked it in the app) or by the Email column of the Master.
 */
function approverEmails(empCode, master) {
  var ap = approverFor(empCode, master), list = employees(), out = [];
  list.forEach(function (e) {
    var hit = ap.code ? e.empCode.toLowerCase() === ap.code.toLowerCase() : e.access === 'ALL';
    if (hit && out.indexOf(e.email) < 0) out.push(e.email);
  });
  var m = ap.code && master[ap.code.toLowerCase()];
  if (m && m.email && out.indexOf(m.email) < 0) out.push(m.email);
  return out;
}

function approverLabel(empCode, master) {
  var ap = approverFor(empCode, master);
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
  var total = 0;
  try {
    var cfg = pushConfig();
    if (!cfg) {
      items.forEach(function (it) { pushLog({ title: it.title, who: it.who || '', result: 'not sent: FCM_SERVICE_ACCOUNT missing in Script Properties' }); });
      return 0;
    }
    var sh = sheet('Sessions'), n = sh.getLastRow();
    var rows = n < 2 ? [] : sh.getRange(2, 1, n - 1, 6).getValues(), reqs = [], where = [], owner = [], tok = null;
    items.forEach(function (it, k) {
      it.count = 0; it.fail = '';
      if (!it.to || !it.to.length) { it.fail = 'nobody to send to: ' + (it.who || 'approver') + ' has not linked their Emp Code in the app'; return; }
      var seen = {};
      rows.forEach(function (r, i) {
        var t = str(r[5]);
        if (!t || seen[t] || it.to.indexOf(normEmail(r[1])) < 0) return;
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

function ensureSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.appendRow(HEADERS[name]);
      sh.getRange(1, 1, 1, HEADERS[name].length).setFontWeight('bold').setBackground('#DBEAFE');
      sh.setFrozenRows(1);
      if (name === 'Users' || name === 'Sessions') sh.hideSheet();
      if (name === 'Policy') sh.getRange(2, 1, DEFAULT_POLICY.length, DEFAULT_POLICY[0].length).setValues(DEFAULT_POLICY);
      if (name === 'Day Status') sh.getRange(2, 1, DEFAULT_STATUSES.length, 4).setValues(DEFAULT_STATUSES);
    } else if (sh.getLastColumn() < HEADERS[name].length) {
      // Sheet from an older version: add the new columns at the end
      sh.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]]).setFontWeight('bold');
    }
  });
  var def = ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);
}

function sheet(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

function findUser(email) {
  var sh = sheet('Users');
  if (!sh || sh.getLastRow() < 2) return null;
  var cell = sh.getRange('A:A').createTextFinder(email).matchEntireCell(true).findNext();
  if (!cell) return null;
  return { row: cell.getRow(), values: sh.getRange(cell.getRow(), 1, 1, 6).getValues()[0] };
}

function findSession(token) {
  if (!token) return null;
  var sh = sheet('Sessions');
  if (!sh || sh.getLastRow() < 2) return null;
  var cell = sh.getRange('A:A').createTextFinder(hash(token, 'session')).matchEntireCell(true).findNext();
  if (!cell) return null;
  var v = sh.getRange(cell.getRow(), 1, 1, 5).getValues()[0];
  return { row: cell.getRow(), email: v[1], device: v[2] };
}

function touchSession(s) { sheet('Sessions').getRange(s.row, 5).setValue(new Date()); }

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
function place(lat, lng) {
  try {
    var res = Maps.newGeocoder().reverseGeocode(lat, lng);
    if (res.status === 'OK' && res.results.length) return res.results[0].formatted_address;
  } catch (e) {}
  return lat.toFixed(5) + ', ' + lng.toFixed(5);
}

function err(msg) { return { ok: false, error: msg }; }
