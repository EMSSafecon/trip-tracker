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
 * Sheets created automatically:
 *   Trips    – one row per trip (with the person's email)
 *   Stops    – one row per stop (where they stopped and for how long)
 *   Users    – registered emails (PIN is stored only as a salted hash)
 *   Sessions – logged-in phones. Delete a row to log that phone out.
 *   Employees  – email <-> Emp Code link, and who may see whose report
 *   Attendance – Present / Late / Leave (one row per person per day, sent by the phone)
 *   Policy     – Domestic Travel Policy per designation (DA, food, meeting, night, per km, km limits)
 *   Master     – Emp Code, Designation, HQ, ASM, RSM and DRSM of every employee (paste it from your master)
 *   CarRequests – requests to work by car (RC photo); each approval allows CAR_DAYS_PER_APPROVAL car days in that month
 *   ApprovalLog – who submitted, approved or rejected what, and when
 *   Holidays   – dates on which nobody is marked on leave
 *
 * Day expenses are written into the existing expense sheet (EXPENSE_SHEET_ID below),
 * so the existing Expense Report page and its approvals keep working unchanged.
 */

var EXPENSE_SHEET_ID = '16Np59JR-gCKVfSrnfapBjD8kXehOscorsu6Da6_qDg8';
var EXPENSE_SHEET_NAME = 'EXPENSES DETAILS';
var TZ = 'Asia/Kolkata';
var WORKING_TEXT = 'Working';                    // written to the "Status" column (G)
var WORK_STATUSES = ['HQ', 'EX-HQ', 'OS'];       // written to the "Working Status" column (H)
var BILL_FOLDER = 'Trip Tracker Bills';          // Google Drive folder for bill and meter photos
var EXP_COLS = 38;                               // A..AL are written in one go
var EXP_ASM_COLS = 40, EXP_RSM_COLS = 44;        // AN-AO (ASM name, code) and AR-AS (RSM name, code) for the old approval page.
                                                 // AM, AP, AQ, AT onwards (approval, passcodes) are never touched
var EXP_APPROVAL_COL = 42, EXP_SUBMIT_COL = 46, EXP_SUBMIT_DATE_COL = 47;
var CAR_DAYS_PER_APPROVAL = 8;                   // one car approval = this many car working days in that month
var CACHE_SECONDS = 120;                         // Master / Policy / Employees are cached this long (faster)

var OTP_MINUTES = 10;          // OTP is valid for 10 minutes
var OTP_RESEND_SECONDS = 60;   // wait before sending another OTP
var MAX_OTP_TRIES = 5;
var MAX_PIN_TRIES = 5;
var APP_NAME = 'Trip Tracker';

var HEADERS = {
  Trips: ['Trip ID', 'Email', 'Date', 'Start Time', 'End Time', 'Duration', 'Distance (km)',
          'Stops', 'Total Stopped', 'Ended', 'Start Location', 'End Location', 'Route Map',
          'Device', 'Uploaded At', 'Start Lat', 'Start Lng', 'End Lat', 'End Lng',
          'Road KM', 'Start Meter', 'End Meter', 'Meter KM', 'Start Meter Photo', 'End Meter Photo'],
  Stops: ['Trip ID', 'Email', 'Stop #', 'Arrived', 'Left', 'Duration', 'Minutes',
          'Place', 'Latitude', 'Longitude', 'Map'],
  Users: ['Email', 'PIN Hash', 'Salt', 'Registered At', 'Last Login', 'Device'],
  Sessions: ['Token Hash', 'Email', 'Device', 'Logged In At', 'Last Seen'],
  Employees: ['Email', 'Emp Code', 'Emp Name', 'Designation', 'HQ', 'Travel Mode',
              'Manager Email', 'Report Access', 'HQ Lat', 'HQ Lng', 'Linked At', 'RC Photo'],
  Attendance: ['Key', 'Email', 'Date', 'Status', 'Trip Started At', 'Uploaded At'],
  Policy: ['Designation', 'Group', 'Bike (per km)', 'Car Diesel (per km)', 'Car CNG (per km)', 'Car Petrol (per km)',
           'DA HQ', 'DA EX-HQ', 'DA Outstation', 'Food Allowance (hotel by Travel Desk)', 'Meeting Allowance',
           'Night Travel', 'Max KM per day', 'Max KM per month'],
  Master: ['Emp Code', 'Emp Name', 'Designation', 'HQ', 'ASM Code', 'ASM Name', 'RSM Code', 'RSM Name', 'Email (optional)',
           'DRSM Code', 'DRSM Name'],
  CarRequests: ['Request ID', 'Email', 'Emp Code', 'Name', 'Designation', 'Month', 'RC Photo', 'Requested At',
                'Approver Code', 'Approver', 'Status', 'Decided By', 'Decided At', 'Remark'],
  ApprovalLog: ['Entry Code', 'Email', 'Date', 'Action', 'By Email', 'By Name', 'At', 'Remark'],
  Holidays: ['Date', 'Holiday']
};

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
  if (!expenseSheet()) throw new Error('Sheet "' + EXPENSE_SHEET_NAME + '" not found');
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
    var trips = sheet('Trips');
    var tripId = s.email + '-' + t.start;

    // Already uploaded? (e.g. phone retried) -> don't add twice
    var found = trips.getRange('A:A').createTextFinder(tripId).matchEntireCell(true).findNext();
    if (found) return { ok: true, duplicate: true };

    var stops = t.stops || [];
    var totalStopMs = 0;
    stops.forEach(function (st) { totalStopMs += (st[3] - st[2]); });
    var start = new Date(t.start), end = new Date(t.end);

    // GPS km, with every stretch where GPS was off replaced by the road distance
    var gaps = (t.gaps || []).filter(function (g) {
      return g && g.length >= 5 && g.slice(0, 5).every(function (x) { return isFinite(Number(x)); });
    });
    var straight = 0, road = 0;
    gaps.slice(0, MAX_GAPS).forEach(function (g) { straight += Number(g[4]); road += roadMeters(g); });
    var roadKm = r2((Number(t.km) || 0) + (road - straight) / 1000);
    var so = odo(t.startOdo), eo = odo(t.endOdo);
    var meterKm = so !== '' && eo !== '' && eo >= so && eo - so <= 2000 ? r2(eo - so) : '';
    var tag = s.email.split('@')[0] + '-' + Utilities.formatDate(start, TZ, 'yyyyMMdd-HHmm');
    var sPhoto = photoOrBlank(t.startOdoPhoto, tag + '-meter-start');
    var ePhoto = photoOrBlank(t.endOdoPhoto, tag + '-meter-end');

    var waypoints = [];
    if (t.startLat != null) waypoints.push(t.startLat + ',' + t.startLng);
    stops.slice(0, 8).forEach(function (st) { waypoints.push(st[0] + ',' + st[1]); });
    if (t.endLat != null) waypoints.push(t.endLat + ',' + t.endLng);
    var route = waypoints.length >= 2 ? 'https://www.google.com/maps/dir/' + waypoints.join('/') : '';

    trips.appendRow([
      tripId, s.email, start, start, end, fmtDur(t.end - t.start),
      Math.round((t.km || 0) * 100) / 100, stops.length, fmtDur(totalStopMs),
      t.auto ? 'Auto (back at start)' : 'Manual',
      t.startLat != null ? place(t.startLat, t.startLng) : '',
      t.endLat != null ? place(t.endLat, t.endLng) : '',
      route, req.device || s.device || '', new Date(),
      num(t.startLat), num(t.startLng), num(t.endLat), num(t.endLng),
      roadKm, so, eo, meterKm, sPhoto, ePhoto
    ]);
    var r = trips.getLastRow();
    trips.getRange(r, 3).setNumberFormat('dd MMM yyyy');
    trips.getRange(r, 4, 1, 2).setNumberFormat('hh:mm AM/PM');
    trips.getRange(r, 15).setNumberFormat('dd MMM yyyy hh:mm AM/PM');

    if (stops.length) {
      var rows = stops.map(function (st, i) {
        return [tripId, s.email, i + 1, new Date(st[2]), new Date(st[3]), fmtDur(st[3] - st[2]),
                Math.round((st[3] - st[2]) / 60000), place(st[0], st[1]), st[0], st[1],
                'https://www.google.com/maps?q=' + st[0] + ',' + st[1]];
      });
      var stopSheet = sheet('Stops');
      var first = stopSheet.getLastRow() + 1;
      stopSheet.getRange(first, 1, rows.length, rows[0].length).setValues(rows);
      stopSheet.getRange(first, 4, rows.length, 2).setNumberFormat('dd MMM yyyy hh:mm AM/PM');
    }
    touchSession(s);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- expense calculation
// The block between the CALC markers is identical in Report.html. Change both together.

// CALC-START
var HQ_LIMIT_KM = 20;   // day km up to this = HQ, more = EX-HQ
var OS_AWAY_KM = 20;    // day ended farther than this from the HQ location = OS (outstation)

var TA_ON_HQ = false;     // Policy: "No TA allowed for Local working" -> no per-km fare / bus fare on HQ days
var KM_SOURCE = 'METER'; // 'METER' = meter reading when every trip of the day has one, otherwise GPS. 'GPS' = always GPS.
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

/** ASM / RSM of an employee: Master sheet first, otherwise the latest row in the expense sheet */
function teamOf(code, master) {
  var m = (master || masterMap())[str(code).toLowerCase()];
  if (m && (m.asmName || m.rsmName)) return { asmCode: m.asmCode, asmName: m.asmName, rsmCode: m.rsmCode, rsmName: m.rsmName };
  var ex = expenseSheet(), last = lastDataRow(ex);
  if (last >= 2) {
    var v = ex.getRange(2, 1, last - 1, 45).getValues();
    for (var i = v.length - 1; i >= 0; i--) {
      if (str(v[i][1]).toLowerCase() === str(code).toLowerCase() && (str(v[i][39]) || str(v[i][43])))
        return { asmCode: str(v[i][40]), asmName: str(v[i][39]), rsmCode: str(v[i][44]), rsmName: str(v[i][43]) };
    }
  }
  return { asmCode: '', asmName: '', rsmCode: '', rsmName: '' };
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
    } else {
      var ex = expenseSheet(), last = lastDataRow(ex);
      if (last >= 2) {
        var v = ex.getRange(2, 2, last - 1, 4).getValues();   // B..E
        for (var i = v.length - 1; i >= 0 && !hit; i--)
          if (str(v[i][0]).toLowerCase() === code.toLowerCase()) hit = v[i];
      }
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
  return { ok: true, email: s.email, profile: publicProfile(employee(s.email), true), holidays: holidays() };
}

// ---------------------------------------------------------------- attendance

/** req.days = [{date:'yyyy-MM-dd', status:'Present'|'Late'|'Leave', startedAt: ms}] */
function saveAttendance(req, s) {
  var days = (req.days || []).filter(function (d) {
    return /^\d{4}-\d{2}-\d{2}$/.test(d.date) && ['Present', 'Late', 'Leave'].indexOf(d.status) >= 0;
  });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureSheets();
    var sh = sheet('Attendance');
    var keys = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(function (r) { return r[0]; });
    days.forEach(function (d) {
      var key = s.email + '|' + d.date;
      var at = keys.indexOf(key);
      if (at < 0) { keys.push(key); at = keys.length - 1; }
      sh.getRange(at + 1, 1, 1, 6).setValues([[key, s.email, fromDayKey(d.date), d.status,
        d.startedAt ? new Date(d.startedAt) : '', new Date()]]);
      sh.getRange(at + 1, 3).setNumberFormat('dd MMM yyyy');
      sh.getRange(at + 1, 5).setNumberFormat('hh:mm AM/PM');
    });
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- report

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
  var inRange = function (d) { return d && d >= from && d <= to; };

  var trips = [], byId = {};
  rowsOf('Trips').forEach(function (v) {
    var date = dayKey(v[3]);
    if (!people[v[1]] || !inRange(date)) return;
    var t = { email: v[1], date: date, start: +v[3], end: +v[4], km: Number(v[6]) || 0, ended: v[9],
              startPlace: v[10], endPlace: v[11], route: v[12],
              startLat: num(v[15]), startLng: num(v[16]), endLat: num(v[17]), endLng: num(v[18]),
              roadKm: num(v[19]), startOdo: num(v[20]), endOdo: num(v[21]), meterKm: num(v[22]),
              startOdoPhoto: str(v[23]), endOdoPhoto: str(v[24]), stops: [] };
    trips.push(t); byId[v[0]] = t;
  });
  rowsOf('Stops').forEach(function (v) {
    var t = byId[v[0]];
    if (t) t.stops.push({ start: +v[3], end: +v[4], place: v[7], lat: v[8], lng: v[9] });
  });

  var attendance = [];
  rowsOf('Attendance').forEach(function (v) {
    var date = dayKey(v[2]);
    if (people[v[1]] && inRange(date)) attendance.push({ email: v[1], date: date, status: v[3], startedAt: v[4] ? +v[4] : null });
  });

  var byCode = {};
  Object.keys(people).forEach(function (e) { if (people[e].empCode) byCode[people[e].empCode.toLowerCase()] = e; });
  var log = lastDecisions();
  var expenses = [], ex = expenseSheet(), last = lastDataRow(ex);
  var exRows = last >= 2 ? ex.getRange(2, 1, last - 1, EXP_SUBMIT_DATE_COL).getValues() : [];
  exRows.forEach(function (v) {
    var email = byCode[str(v[1]).toLowerCase()], date = dayKey(v[5]);
    if (email && inRange(date)) expenses.push(expenseView(v, email, date, log));
  });
  var me = people[s.email], q = approvalQueue(s.email, exRows);
  return { ok: true, email: s.email, profile: me.empCode ? me : null, holidays: holidays(),
           people: Object.keys(people).map(function (k) { return people[k]; }),
           trips: trips, attendance: attendance, expenses: expenses,
           isApprover: q.isApprover, approvals: q.items,
           car: me.empCode ? carStatus(s.email, me.empCode, from.slice(0, 7), '', exRows) : null };
}

function expenseState(v) {
  var ap = str(v[EXP_APPROVAL_COL - 1]), su = str(v[EXP_SUBMIT_COL - 1]);
  if (ap === 'Approved' || ap === 'Rejected') return ap;
  return su === 'Final Submit' ? 'Final Submit' : 'Pending';
}

function expenseView(v, email, date, log) {
  var bills = [];
  for (var n = 0; n < 4; n++) {
    var c = 26 + n * 3;
    if (v[c] !== '' || v[c + 1] !== '' || v[c + 2] !== '')
      bills.push({ n: n + 1, amt: v[c], remark: str(v[c + 1]), photo: str(v[c + 2]) });
  }
  return { email: email, date: date, fromApp: str(v[0]).indexOf('TT-') === 0, workingStatus: str(v[7]),
           workingWith: str(v[10]), workingWithName: str(v[11]), travelMode: str(v[12]), km: Number(v[15]) || 0, travelFare: Number(v[16]) || 0,
           da: Number(v[17]) || 0, meetingAllow: Number(v[18]) || 0, nightTravel: Number(v[19]) || 0,
           publicTransport: Number(v[20]) || 0, billsTotal: Number(v[24]) || 0, grandTotal: Number(v[25]) || 0,
           bills: bills, state: expenseState(v), entryCode: str(v[0]),
           decided: log && log[str(v[0])] ? log[str(v[0])] : null };
}

// ---------------------------------------------------------------- day expense

/**
 * km always comes from the recorded trips and all amounts are calculated here,
 * so a changed phone app cannot send its own totals.
 */
function saveExpense(req, s) {
  var date = str(req.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err('Bad date');
  if (WORK_STATUSES.indexOf(req.workingStatus) < 0) return err('Choose HQ, EX-HQ or OS');
  if (TRAVEL_MODES.indexOf(req.travelMode) < 0) return err('Choose how you travelled');
  var bills = req.bills || [];
  if (bills.length > 4) return err('At most 4 bills');
  var amounts = [req.publicTransport].concat(bills.map(function (b) { return b.amt; }));
  if (amounts.some(function (a) { a = Number(a || 0); return !isFinite(a) || a < 0; })) return err('Amounts must be 0 or more');

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ensureSheets();
    var emp = employee(s.email);
    if (!emp || !emp.empCode) return err('Enter your Emp Code first');
    var master = masterMap(), prof = publicProfile(emp, false, master);
    var pol = policyFor(prof.designation);
    if (!pol) return err('Designation "' + prof.designation + '" is not in the Policy sheet. Please contact the admin');
    if (daFor(pol, req.workingStatus, req.hotelByDesk === true) === null)
      return err(req.workingStatus + ' DA is not filled in the Policy sheet. Please contact the admin');

    var trips = rowsOf('Trips').filter(function (v) { return v[1] === s.email && dayKey(v[3]) === date; });
    if (!trips.length) return err('No trip has been uploaded for this date');
    trips.sort(function (a, b) { return a[3] - b[3]; });
    var dk = dayKm(trips.map(function (v) { return { km: v[6], roadKm: v[19], meterKm: v[22] }; }));
    var km = dk.km, lastTrip = trips[trips.length - 1], meter = dk.meter !== null;
    var ids = trips.map(function (v) { return v[0]; });
    var places = [];
    rowsOf('Stops').filter(function (v) { return ids.indexOf(v[0]) >= 0; })
      .map(function (v) { return shortPlace(v[7]); })
      .concat([shortPlace(lastTrip[11])])
      .forEach(function (p) { if (p && places.indexOf(p) < 0) places.push(p); });
    var from = shortPlace(trips[0][10]);
    if (places.length > 1) places = places.filter(function (p) { return p !== from; });

    // Working with: only the person's own ASM / RSM from the Master
    var team = teamOf(emp.empCode, master), withCodes = [], withNames = [];
    if (req.withAsm === true && team.asmName) { withCodes.push(team.asmCode); withNames.push(team.asmName); }
    if (req.withRsm === true && team.rsmName) { withCodes.push(team.rsmCode); withNames.push(team.rsmName); }

    // Find today's row in the expense sheet
    var ex = expenseSheet(), last = lastDataRow(ex), rowNo = 0, old = null;
    var entryCode = 'TT-' + emp.empCode + '-' + date.replace(/-/g, '');
    var head = last >= 2 ? ex.getRange(2, 1, last - 1, 13).getValues() : [];
    if (/^Car/.test(req.travelMode)) {
      var cs = carStatus(s.email, emp.empCode, date.slice(0, 7), date, head);
      if (cs.left <= 0) return err('Not eligible for car on this date. ' +
        (cs.pending ? 'Your car request is waiting for approval.' : 'Send a car request for approval first.'));
    }
    if (last >= 2) {
      for (var i = 0; i < head.length; i++) {
        if (str(head[i][0]) === entryCode) rowNo = i + 2;
        else if (str(head[i][1]).toLowerCase() === emp.empCode.toLowerCase() && dayKey(head[i][5]) === date)
          return err('An expense for this date is already filled in the old expense form');
      }
    }
    if (rowNo) {
      old = ex.getRange(rowNo, 1, 1, EXP_SUBMIT_DATE_COL).getValues()[0];
      var state = expenseState(old);
      if (state === 'Approved') return err('Already approved, it can no longer be changed');
    }

    var c = calcExpense({ km: km, travelMode: req.travelMode, workingStatus: req.workingStatus, meeting: req.meeting === true,
      night: req.night === true, hotelByDesk: req.hotelByDesk === true, publicTransport: req.publicTransport, bills: bills }, pol);

    var row = [entryCode, emp.empCode, prof.name, prof.designation, prof.hq, fromDayKey(date), WORKING_TEXT, req.workingStatus,
      safe(places.slice(0, 5).join(', ')), safe(from), safe(withCodes.join(', ')), safe(withNames.join(', ')), req.travelMode,
      meter ? trips[0][20] : '', meter ? lastTrip[21] : '', km,
      c.travelFare || '', c.da, c.meetingAllow || '', c.nightTravel || '', c.publicTransport || '',
      meter ? trips[0][23] : '', meter ? lastTrip[24] : '', '', c.billsTotal || '', c.grandTotal];
    for (var n = 0; n < 4; n++) {
      var b = bills[n];
      if (!b) { row.push('', '', ''); continue; }
      var photo = '';
      if (b.photo) photo = savePhoto(b.photo, entryCode + '-bill' + (n + 1));
      else if (old && b.keep >= 1 && b.keep <= 4) photo = old[28 + (b.keep - 1) * 3];
      row.push(r2(b.amt) || '', safe(b.remark), photo);
    }
    if (!rowNo) {
      rowNo = last + 1;
      if (rowNo > ex.getMaxRows()) ex.insertRowsAfter(ex.getMaxRows(), 1);
    }
    ex.getRange(rowNo, 1, 1, EXP_COLS).setValues([row]);
    ex.getRange(rowNo, 6).setNumberFormat('dd-MM-yyyy');
    // ASM / RSM, so the row shows up for them in the old approval page
    if (team.asmName || team.asmCode) ex.getRange(rowNo, EXP_ASM_COLS, 1, 2).setValues([[team.asmName, team.asmCode]]);
    if (team.rsmName || team.rsmCode) ex.getRange(rowNo, EXP_RSM_COLS, 1, 2).setValues([[team.rsmName, team.rsmCode]]);
    // Saved = sent for approval (same "Final Submit" the old approval page uses). A changed or corrected entry goes back to waiting.
    ex.getRange(rowNo, EXP_APPROVAL_COL).setValue('');
    ex.getRange(rowNo, EXP_SUBMIT_COL, 1, 2).setValues([['Final Submit', new Date()]]);
    ex.getRange(rowNo, EXP_SUBMIT_DATE_COL).setNumberFormat('dd-MM-yyyy');
    var ap = approverFor(emp.empCode, master);
    logAction(entryCode, s.email, date, old ? 'Resubmitted' : 'Submitted', s.email, prof.name, 'To ' + ap.name);

    // Remember for next time, so there is less to fill
    var es = sheet('Employees');
    es.getRange(emp.row, 6).setValue(req.travelMode);
    if (emp.hqLat === null && num(req.hqLat) !== '' && num(req.hqLng) !== '')
      es.getRange(emp.row, 9, 1, 2).setValues([[num(req.hqLat), num(req.hqLng)]]);
    dropCache('Employees');

    return { ok: true, expense: expenseView(ex.getRange(rowNo, 1, 1, EXP_SUBMIT_DATE_COL).getValues()[0], s.email, date, {}) };
  } finally {
    lock.releaseLock();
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

function odo(v) { var n = num(v); return n !== '' && n >= 0 && n < 10000000 ? n : ''; }

function photoOrBlank(dataUrl, name) {
  if (!dataUrl) return '';
  try { return savePhoto(dataUrl, name); } catch (e) { return ''; }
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

/** Expenses and car requests waiting for this person */
function approvalQueue(email, exRows) {
  var me = employee(email), master = masterMap(), admin = isAdmin(email);
  var myCode = me && me.empCode ? me.empCode.toLowerCase() : '';
  var isApprover = admin || (!!myCode && Object.keys(master).some(function (k) {
    var m = master[k];
    return [m.asmCode, m.drsmCode, m.rsmCode].some(function (c) { return str(c).toLowerCase() === myCode; });
  }));
  if (!isApprover) return { isApprover: false, items: [] };
  var memo = {}, mine = function (code) {
    var k = str(code).toLowerCase();
    if (!(k in memo)) memo[k] = approverFor(k, master);
    return admin || (!!myCode && memo[k].code.toLowerCase() === myCode);
  };
  var items = [];
  exRows.forEach(function (v) {
    if (items.length >= 300 || !str(v[0]) || expenseState(v) !== 'Final Submit' || !mine(v[1])) return;
    var bills = [];
    for (var n = 0; n < 4; n++) {
      var c = 26 + n * 3;
      if (v[c] !== '' || v[c + 2] !== '') bills.push({ n: n + 1, amt: v[c], remark: str(v[c + 1]), photo: str(v[c + 2]) });
    }
    items.push({ kind: 'expense', id: str(v[0]), empCode: str(v[1]), name: str(v[2]), designation: str(v[3]), hq: str(v[4]),
      date: dayKey(v[5]), workingStatus: str(v[7]), places: str(v[8]), from: str(v[9]), workingWithName: str(v[11]),
      travelMode: str(v[12]), startOdo: v[13], endOdo: v[14], km: Number(v[15]) || 0, travelFare: Number(v[16]) || 0,
      da: Number(v[17]) || 0, meetingAllow: Number(v[18]) || 0, nightTravel: Number(v[19]) || 0, publicTransport: Number(v[20]) || 0,
      startOdoPhoto: str(v[21]), endOdoPhoto: str(v[22]), billsTotal: Number(v[24]) || 0, grandTotal: Number(v[25]) || 0,
      bills: bills, submitted: dayKey(v[46]) });
  });
  rowsOf('CarRequests').forEach(function (v) {
    if (str(v[10]) !== 'Pending' || !(admin || (!!myCode && str(v[8]).toLowerCase() === myCode))) return;
    items.push({ kind: 'car', id: str(v[0]), empCode: str(v[2]), name: str(v[3]), designation: str(v[4]), month: monthKey(v[5]),
      rcPhoto: str(v[6]), requested: dayKey(v[7]) });
  });
  items.sort(function (a, b) { return (a.date || a.month) < (b.date || b.month) ? -1 : 1; });
  return { isApprover: true, items: items };
}

/** req = {items: [{kind: 'expense'|'car', id}], decision: 'Approved'|'Rejected', remark} */
function decide(req, s) {
  var action = str(req.decision), remark = str(req.remark).slice(0, 300);
  if (action !== 'Approved' && action !== 'Rejected') return err('Bad action');
  if (action === 'Rejected' && !remark) return err('Please write the reason for rejecting');
  var items = (req.items || []).slice(0, 300);
  if (!items.length) return err('Nothing selected');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ensureSheets();
    var me = employee(s.email), master = masterMap(), admin = isAdmin(s.email);
    var myCode = me && me.empCode ? me.empCode.toLowerCase() : '';
    var myName = (master[myCode] && master[myCode].name) || (me && me.name) || s.email;
    var allowed = function (code) { return admin || (!!myCode && approverFor(code, master).code.toLowerCase() === myCode); };
    var done = 0, now = new Date();
    var ex = expenseSheet(), last = lastDataRow(ex);
    var rows = last >= 2 ? ex.getRange(2, 1, last - 1, EXP_SUBMIT_DATE_COL).getValues() : [];
    var cr = sheet('CarRequests'), cars = rowsOf('CarRequests');
    items.forEach(function (it) {
      if (it.kind === 'expense') {
        for (var i = 0; i < rows.length; i++) {
          if (str(rows[i][0]) !== str(it.id)) continue;
          if (expenseState(rows[i]) !== 'Final Submit' || !allowed(rows[i][1])) break;
          ex.getRange(i + 2, EXP_APPROVAL_COL).setValue(action);
          logAction(str(it.id), '', dayKey(rows[i][5]), action, s.email, myName, remark);
          done++; break;
        }
      } else if (it.kind === 'car') {
        for (var j = 0; j < cars.length; j++) {
          if (str(cars[j][0]) !== str(it.id)) continue;
          if (str(cars[j][10]) !== 'Pending' || !(admin || (!!myCode && str(cars[j][8]).toLowerCase() === myCode))) break;
          cr.getRange(j + 2, 11, 1, 4).setValues([[action, myName, now, remark]]);
          done++; break;
        }
      }
    });
    if (!done) return err('Nothing could be changed. It may already be decided, or it is not in your approval list');
    return { ok: true, done: done };
  } finally {
    lock.releaseLock();
  }
}

/** Last approve / reject of every expense, for showing the reason to the employee */
function lastDecisions() {
  var out = {};
  rowsOf('ApprovalLog').forEach(function (v) {
    var a = str(v[3]);
    if (a === 'Approved' || a === 'Rejected') out[str(v[0])] = { action: a, by: str(v[5]), at: dayKey(v[6]), remark: str(v[7]) };
    else if (a === 'Resubmitted') delete out[str(v[0])];
  });
  return out;
}

function logAction(entryCode, email, date, action, byEmail, byName, remark) {
  sheet('ApprovalLog').appendRow([entryCode, email, date ? fromDayKey(date) : '', action, byEmail, byName, new Date(), safe(remark)]);
}

// ---------------------------------------------------------------- car permission

function monthKey(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'yyyy-MM');
  var m = /^(\d{4})-(\d{2})/.exec(str(v));
  return m ? m[1] + '-' + m[2] : '';
}

/** Car days allowed / used in a month. rows = expense rows (at least A..M); excludeDate = the day being saved */
function carStatus(email, empCode, month, excludeDate, rows) {
  var reqs = rowsOf('CarRequests').filter(function (v) { return normEmail(v[1]) === email && monthKey(v[5]) === month; });
  var approved = reqs.filter(function (v) { return str(v[10]) === 'Approved'; }).length;
  var pendingRow = reqs.filter(function (v) { return str(v[10]) === 'Pending'; })[0];
  var lastRejected = reqs.filter(function (v) { return str(v[10]) === 'Rejected'; }).pop();
  var days = {};
  rows.forEach(function (v) {
    var d = dayKey(v[5]);
    if (str(v[1]).toLowerCase() === str(empCode).toLowerCase() && d.slice(0, 7) === month && d !== excludeDate && /^Car/.test(str(v[12])))
      days[d] = 1;
  });
  var used = Object.keys(days).length, allowed = approved * CAR_DAYS_PER_APPROVAL, emp = employee(email);
  return { month: month, allowed: allowed, used: used, left: allowed - used, perApproval: CAR_DAYS_PER_APPROVAL,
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
    var ex = expenseSheet(), last = lastDataRow(ex);
    var rows = last >= 2 ? ex.getRange(2, 1, last - 1, 13).getValues() : [];
    var cs = carStatus(s.email, emp.empCode, month, '', rows);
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
    sheet('CarRequests').appendRow(['CAR-' + Utilities.getUuid().slice(0, 8), s.email, emp.empCode, prof.name, prof.designation,
      "'" + month, rc, now, ap.code, ap.name, 'Pending', '', '', '']);
    return { ok: true, car: carStatus(s.email, emp.empCode, month, '', rows) };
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

// ---------------------------------------------------------------- helpers

function expenseSheet() { return SpreadsheetApp.openById(EXPENSE_SHEET_ID).getSheetByName(EXPENSE_SHEET_NAME); }

/** Last row that has an Entry Code (formulas further right may reach lower down). */
function lastDataRow(sh) {
  var n = sh.getLastRow();
  if (n < 1) return 1;
  var v = sh.getRange(1, 1, n, 1).getValues();
  while (n > 1 && str(v[n - 1][0]) === '') n--;
  return n;
}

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
