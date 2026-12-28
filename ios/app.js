/** Wellcon Expense for iPhone: does what the Android app does (login, day status, trips, sync, report page, notifications). */
(function () {
  'use strict';
  var URL_ = '__SERVER_URL__', VERSION = '__VERSION__';
  // Inside the App Store / TestFlight app (folder ios-app) GPS is recorded by the iPhone itself, also when it is locked
  var shell = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.wellcon;
  function native(cmd, data) { return shell.postMessage(Object.assign({ cmd: cmd }, data)); }      // gives a promise
  var installed = !!shell || navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  var apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var CUTOFF = [9, 30];                 // a trip started after this = Late (same as Attendance.kt)
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(t) { var d = new Date(t); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
  function time(t) { var d = new Date(t), h = d.getHours(); return p2(h % 12 || 12) + ':' + p2(d.getMinutes()) + (h < 12 ? ' AM' : ' PM'); }
  function dur(ms) { var s = Math.max(0, Math.floor(ms / 1000)); return p2(Math.floor(s / 3600)) + ':' + p2(Math.floor(s % 3600 / 60)) + ':' + p2(s % 60); }
  function mins(ms) { var m = Math.floor(ms / 60000); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; }

  // ------------------------------------------------------------------ storage on the phone
  function get(k, d) { try { var t = localStorage.getItem(k); return t ? JSON.parse(t) : d; } catch (e) { return d; } }
  function put(k, v) {
    var text = JSON.stringify(v);
    try { localStorage.setItem(k, text); return true; } catch (e) {}
    // Full: drop the saved report copies first (they are loaded again), then the routes of old uploaded trips
    try {
      Object.keys(localStorage).forEach(function (x) { if (/^(session|config|trips|live|days|seen)$/.test(x) === false) localStorage.removeItem(x); });
      localStorage.setItem(k, text); return true;
    } catch (e) {}
    try {
      var list = k === 'trips' ? v : get('trips', []);
      list.forEach(function (t, i) { if (t.synced && i < list.length - 5) t.pts = t.pts.length ? [t.pts[0], t.pts[t.pts.length - 1]] : []; });
      localStorage.setItem('trips', JSON.stringify(list));
      if (k !== 'trips') localStorage.setItem(k, text);
      return true;
    } catch (e) { toast('The phone storage is full. This trip may not be saved.'); return false; }
  }
  function drop(k) { try { localStorage.removeItem(k); } catch (e) {} }

  var session = get('session', null);            // {email, token}
  function email() { return session ? session.email : ''; }
  function config() { return get('config', {})[email()] || {}; }
  function saveConfig(r) {
    var all = get('config', {}), old = all[email()] || {};
    all[email()] = { profile: r.profile || null, holidays: r.holidays || [], statuses: r.statuses || old.statuses || [], at: Date.now() };
    put('config', all);
  }

  // ------------------------------------------------------------------ server
  /** text/plain is needed: Google refuses other types from a browser */
  function api(body) {
    var stop = window.AbortController ? new AbortController() : null, timer = setTimeout(function () { if (stop) stop.abort(); }, 60000);
    return fetch(URL_, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      credentials: 'omit', cache: 'no-store', signal: stop ? stop.signal : undefined }).then(function (r) {
      if (!r.ok) throw new Error('Server error (HTTP ' + r.status + ')');
      return r.text();
    }).then(function (t) {
      clearTimeout(timer);
      try { return JSON.parse(t); } catch (e) { return { ok: false, error: 'Unexpected server reply. Please try again.' }; }
    }, function () { clearTimeout(timer); return { ok: false, offline: true, error: 'No internet connection. Please try again.' }; });
  }
  /** With the login. When the login has ended, it is removed and the login screen opens (never during a trip). */
  function authed(action, data) {
    if (!session) return Promise.resolve({ ok: false, error: 'Please log in again' });
    var who = session.token;
    return api(Object.assign({}, data, { action: action, token: who, device: device() })).then(function (r) {
      if (r.auth === false && session && session.token === who) { session = null; drop('session'); forgetPush(); if (!live) showLogin(r.error); else drawAccount(); }
      return r;
    });
  }
  function device() { return /iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone'; }

  // ------------------------------------------------------------------ day status and attendance (Attendance.kt)
  var DEFAULTS = [['Working', 1, 'Present'], ['Transit', 1, 'Present'], ['Day Meeting', 1, 'Present'], ['HQ Meeting', 1, 'Present'], ['Stockist Meeting', 1, 'Present'],
    ['Work But Zero Calls', 1, 'Present'], ['In House Meeting', 0, 'Present'], ['WFH', 0, 'Present'], ['Off Duty', 0, 'Off'], ['Holiday', 0, 'Off'],
    ['Leave', 0, 'Leave'], ['Compensatory Leave', 0, 'Leave']].map(function (x) { return { name: x[0], needsTrip: !!x[1], countsAs: x[2] }; });
  function statuses() { var s = config().statuses; return s && s.length ? s : DEFAULTS; }
  function rule(name) { return statuses().filter(function (r) { return name && r.name.toLowerCase() === name.toLowerCase(); })[0] || null; }
  function dayOf(date) { return get('days', {})[email() + '|' + date] || {}; }
  function saveDay(date, change) {
    var all = get('days', {}), k = email() + '|' + date;
    all[k] = Object.assign({ email: email(), date: date }, all[k], change);
    put('days', all);
  }
  function setStatus(name, date, synced) {
    var r = rule(name), old = dayOf(date).status, c = { dayStatus: name, synced: !!synced };
    if (r && (r.countsAs === 'Leave' || r.countsAs === 'Off')) c.status = r.countsAs;
    else if (r && !r.needsTrip) c.status = 'Present';
    else if (old === 'Leave' || old === 'Off') c.status = '';        // decided when the trip starts
    saveDay(date, c);
  }
  function onTripStart(t) {
    var date = dayKey(t), d = dayOf(date), x = new Date(t), cut = new Date(t);
    cut.setHours(CUTOFF[0], CUTOFF[1], 0, 0);
    if (!d.dayStatus) saveDay(date, { dayStatus: 'Working', synced: false });
    if (d.status === 'Present' || d.status === 'Late') return;
    var off = x.getDay() === 0 || (config().holidays || []).indexOf(date) >= 0;
    saveDay(date, { status: t > cut.getTime() && !off ? 'Late' : 'Present', startedAt: t, synced: false });
  }
  function myDays(onlyUnsynced) {
    var all = get('days', {});
    return Object.keys(all).map(function (k) { return all[k]; }).filter(function (d) { return d.email === email() && !(onlyUnsynced && d.synced); });
  }

  // ------------------------------------------------------------------ upload (Sync in Api.kt)
  var queue = Promise.resolve();
  function mine(t) { return !t.email || t.email === email(); }
  function toUpload(t) {
    var f = t.pts[0], l = t.pts[t.pts.length - 1], o = { start: t.start, end: t.end, km: t.km, dayExtra: marked(t), auto: t.auto, stops: t.stops, gaps: t.gaps };
    if (t.finalKm != null) o.roadKm = t.finalKm;
    if (f) { o.startLat = f[0]; o.startLng = f[1]; o.endLat = l[0]; o.endLng = l[1]; }
    return o;
  }
  /** Finished trips, then attendance. One after the other; whatever fails is sent next time. Gives the number of trips sent. */
  function sync() {
    var job = queue.then(function () {
      if (!session) return 0;
      var todo = get('trips', []).filter(function (t) { return !t.synced && mine(t); }), sent = 0;
      return todo.reduce(function (p, t) {
        return p.then(function (go) {
          if (!go) return false;
          return authed('uploadTrip', { trip: toUpload(t) }).then(function (r) {
            if (!r.ok) return false;
            sent++;
            var list = get('trips', []);
            list.forEach(function (x) { if (x.start === t.start) { x.synced = true; x.email = email() || x.email; if (r.km) x.finalKm = r.km; } });
            put('trips', list);
            return true;
          });
        });
      }, Promise.resolve(true)).then(function (go) {
        var days = go ? myDays(true) : [];
        if (!days.length) return go;
        return authed('attendance', { days: days }).then(function (r) {
          if (!r.ok) return false;
          var all = get('days', {});
          days.forEach(function (d) {
            var o = all[d.email + '|' + d.date];
            if (o && o.status === d.status && o.dayStatus === d.dayStatus) o.synced = true;    // not changed while uploading
          });
          put('days', all);
          return true;
        });
      }).then(function (go) {
        if (go && session && Date.now() - (config().at || 0) > 12 * 3600000) return authed('config', {}).then(function (r) { if (r.ok) saveConfig(r); });
      }).then(function () { return sent; });
    });
    queue = job.catch(function () {});
    return job.catch(function () { return 0; });
  }
  /** The day's trips went to an older sheet: send them again (the server skips the ones it has) */
  function resend(date) {
    var list = get('trips', []).filter(function (t) { return t.synced && mine(t) && dayKey(t.start) === date && t.pts.length; });
    return list.reduce(function (p, t) { return p.then(function () { return authed('uploadTrip', { trip: toUpload(t) }); }); }, Promise.resolve())
      .then(function () { return list.length; });
  }
  function syncNow() {
    sync().then(function (n) { if (n) toast(n + ' trip(s) uploaded to Google Sheet'); drawHistory(); });
  }

  // ------------------------------------------------------------------ the running trip
  var live = get('live', null), shown = null, watch = null, lock = null, lastFix = 0, lastSave = 0, gpsNote = '';
  function saveLive(force) {
    if (!live || (!force && Date.now() - lastSave < 20000)) return;
    lastSave = Date.now(); put('live', live);
  }
  function gpsOn(fresh) {
    if (shell) { native(fresh ? 'start' : 'resume').then(pull, pull); return; }
    if (watch != null) navigator.geolocation.clearWatch(watch);
    if (!navigator.geolocation) { gpsNote = 'This phone has no location service.'; return; }
    watch = navigator.geolocation.watchPosition(onFix, onGpsError, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
    keepAwake();
  }
  /**
   * Native app: takes the fixes recorded since the last one handled (seq), also those from when the phone was locked.
   * They go through the same Trip rules, with the time at which they were recorded.
   */
  var pulling = null;
  function pull() {
    if (!shell || !live) return Promise.resolve();
    if (pulling) return pulling;
    pulling = native('pull', { after: live.seq || 0 }).then(function (r) {
      if (!live) return;
      var home = 0;
      r.fixes.some(function (f) {
        live.seq = f[0];
        if (Trip.add(live, f[1], f[2], f[3], f[4])) home = f[4];
        return home;
      });
      gpsNote = r.denied ? 'Location is off for this app. Allow it in iPhone Settings > Wellcon Expense > Location.'
        : r.rough ? 'Location is not precise. Turn on Precise Location in iPhone Settings > Wellcon Expense > Location.' : '';
      if (r.fixes.length) saveLive(true);
      if (home) return endTrip(true, home);
      if (!r.on) native('resume');
      refresh();
      pulling = null;
      if (r.more) return pull();
    }).then(function () { pulling = null; }, function () { pulling = null; });
    return pulling;
  }
  if (shell) setInterval(function () { if (!document.hidden) pull(); }, 2000);

  function gpsOff() {
    if (shell) { native('stop'); return; }
    if (watch != null) navigator.geolocation.clearWatch(watch);
    watch = null;
    if (lock) { lock.release().catch(function () {}); lock = null; }
  }
  /** iPhone gives a page no location while it is locked, so the screen stays on during a trip */
  function keepAwake() {
    if (!navigator.wakeLock || document.hidden) return;
    navigator.wakeLock.request('screen').then(function (l) {
      if (!live) { l.release(); return; }
      lock = l;
    }).catch(function () {});
  }
  function usable(pos, metres) { return pos.coords.accuracy <= metres && Date.now() - pos.timestamp < 15000; }   // not an old, saved position
  function onFix(pos) {
    if (!live) return gpsOff();
    if (!usable(pos, 50)) {
      if (pos.coords.accuracy > 1000) gpsNote = 'Location is not precise. Turn on Precise Location for this app in iPhone Settings > Privacy & Security > Location Services.';
      return;
    }
    gpsNote = '';
    var now = Date.now();
    if (live.lf && now - live.lf[2] < 3000) return;           // iPhone sends one every second; Android uses 3 to 5 seconds
    lastFix = now;
    accept(pos, now);
  }
  function accept(pos, now) {
    var n = live.stops.length, c = live.cur, first = !live.sp;
    var home = Trip.add(live, +pos.coords.latitude.toFixed(6), +pos.coords.longitude.toFixed(6), pos.coords.accuracy, now);
    saveLive(first || n !== live.stops.length || c !== live.cur);
    if (home) endTrip(true); else refresh();
  }
  function onGpsError(e) {
    if (e.code === 1) gpsNote = 'Location is off for this app. Allow it in iPhone Settings > Privacy & Security > Location Services.';
    else if (!live || !live.sp) gpsNote = 'Looking for GPS. Please stay in the open for a moment.';
    refresh();
  }

  function startTrip() {
    if (live) return;
    live = Trip.begin(Date.now()); shown = null; gpsNote = '';
    saveLive(true); onTripStart(live.start); clearMap(); gpsOn(true); refresh(); drawToday(); planReminders();
    syncNow();                     // the 9:00 reminder is sent by the server, so it must know that work has started
  }
  var ending = false;
  /** The phone may have been locked on the last stretch: take the place where the person is now before ending */
  function askEnd() {
    if (!live || ending) return;
    if (shell) return nativeEnd();
    if (live.lf && Date.now() - live.lf[2] < 20000) return endTrip(false);
    ending = true; refresh();
    var best = null, id = null, done = function () {
      if (!ending) return;
      ending = false; clearTimeout(timer);
      navigator.geolocation.clearWatch(id);
      if (!live) return refresh();
      if (best && best.coords.accuracy <= 200) { accept(best, Date.now()); if (live) endTrip(false); return; }
      refresh();
      ask('End without your present location?', 'The iPhone could not find where you are now, so the last part of the way will not be counted. Go into the open and try again, or end the trip as it is.',
        [['End trip', function () { endTrip(false); }, 'red'], ['Try again', askEnd]]);
    };
    var timer = setTimeout(done, 15000);
    id = navigator.geolocation.watchPosition(function (pos) {
      if (Date.now() - pos.timestamp > 15000) return;
      if (!best || pos.coords.accuracy < best.coords.accuracy) best = pos;
      if (best.coords.accuracy <= 50) done();
    }, function (e) { if (e.code === 1) done(); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  }
  /** Native app: wait (at most 15 seconds) for a fix of the present place, then end */
  function nativeEnd() {
    ending = true; refresh();
    var until = Date.now() + 15000, look = function () {
      pull().then(function () {
        if (!live) { ending = false; return refresh(); }                          // ended by itself on the way
        if (live.lf && Date.now() - live.lf[2] < 20000) { ending = false; return endTrip(false); }
        if (Date.now() < until) return setTimeout(look, 1000);
        ending = false; refresh();
        ask('End without your present location?', 'The iPhone could not find where you are now, so the last part of the way will not be counted. Go into the open and try again, or end the trip as it is.',
          [['End trip', function () { endTrip(false); }, 'red'], ['Try again', askEnd]]);
      });
    };
    look();
  }
  function endTrip(auto, at) {
    if (!live) return;
    at = at || Date.now();
    var t = Trip.finish(live, at, auto, email());
    if (t) { var list = get('trips', []); list.push(t); if (!put('trips', list)) return; }
    shown = { km: live.dist / 1000, ms: at - live.start };
    live = null; drop('live'); gpsOff(); refresh(); drawToday(); drawHistory();
    if (auto) toast('Back at the starting point. Trip ended automatically.');
    if (t) showTrip(t, t.stops.length > 0); else toast('No movement was recorded, so no trip was saved.');
    syncNow();
  }

  // ------------------------------------------------------------------ home screen
  function refresh() {
    $('km').textContent = (live ? live.dist / 1000 : shown ? shown.km : 0).toFixed(1) + ' km';
    $('time').textContent = dur(live ? Date.now() - live.start : shown ? shown.ms : 0);
    var b = $('go'); b.textContent = ending ? 'Finding your location…' : live ? '■ END TRIP' : '▶ START TRIP'; b.className = 'btn big' + (live ? ' red' : ''); b.disabled = ending;
    $('keep').hidden = !live || !!shell;
    var txt = '';
    if (live) {
      var n = live.stops.length, s = live.stops[live.cur];
      txt = gpsNote || (!live.sp ? 'Finding your start point. Keep this screen open until it is found.'
        : !live.left ? 'Waiting. km will count after you move 100 m from the start point'
        : s ? '⏸ Stopped here for ' + mins(s[3] - s[2]) + ' (since ' + time(s[2]) + ')' + (n > 1 ? '  •  ' + n + ' stops in total' : '')
        : n ? n + ' stops so far  •  Total ' + mins(live.stops.reduce(function (a, x) { return a + x[3] - x[2]; }, 0)) : '');
      drawLive();
    }
    $('stopInfo').textContent = txt; $('stopInfo').hidden = !txt;
  }
  setInterval(function () { if (live && !document.hidden) refresh(); }, 1000);

  function drawToday() {
    var d = dayOf(dayKey(Date.now())), v = $('today');
    v.textContent = live ? '● On trip  ▾' : d.dayStatus ? '● ' + d.dayStatus + (d.status === 'Late' ? ' (Late)' : '') + '  ▾' : '○ Choose status  ▾';
    v.className = 'chip' + (d.status === 'Leave' || d.status === 'Off' ? ' bad' : d.dayStatus || live ? ' ok' : '');
  }
  function drawAccount() { $('account').textContent = session ? session.email + '  •  Logout' : 'Not logged in. Finish the trip, then log in'; }

  function pickStatus(startAfter) {
    if (live && !startAfter) return toast('A trip is running. Today is a working day.');
    var today = dayKey(Date.now()), cur = dayOf(today).dayStatus || (startAfter ? 'Working' : ''), box = sheet("Today's status");
    statuses().forEach(function (r) {
      var b = el('button', 'opt' + (r.name === cur ? ' on' : ''), r.name);
      b.onclick = function () {
        box.close(); setStatus(r.name, dayKey(Date.now())); drawToday(); planReminders();
        if (startAfter && r.needsTrip) startTrip();
        else { if (startAfter) toast(r.name + ' saved. No trip needed today.'); syncNow(); }
      };
      box.body.appendChild(b);
    });
    box.button('Cancel');
  }
  function toggle() {
    if (live) return askEnd();
    var name = dayOf(dayKey(Date.now())).dayStatus, r = rule(name);
    if (!r) pickStatus(true);
    else if (!r.needsTrip) ask('Today is ' + r.name, 'A trip is not needed for ' + r.name + ". Change today's status to start a trip?", [['Change status', function () { pickStatus(true); }], ['Cancel']]);
    else startTrip();
  }
  function askLogout() {
    if (!session) { if (!live) showLogin(); return; }
    if (live) return toast('End the trip before logging out');
    ask('Log out?', 'Logged in as ' + session.email + '.\nTrips not uploaded yet will upload when this person logs in again on this phone.', [['Log out', function () {
      var s = session; session = null; drop('session'); shown = null; forgetPush(); if (shell) native('remind', { list: [] });
      api({ action: 'logout', token: s.token });
      showLogin();
    }, 'red'], ['Cancel']]);
  }
  /** km of a trip; once uploaded, the km the server worked out */
  function km(t) { return t.finalKm != null ? t.finalKm : t.km; }
  function marked(t) { return !!t.dayExtra || t.extraKm != null; }       // saved after the extra km rule came
  function drawHistory() {
    var box = $('history'), list = get('trips', []); box.textContent = '';
    if (!list.length) { box.appendChild(el('p', 'mut pad', 'No saved trips yet')); return; }
    // All trips of a day count as one total; the extra km come on that total (same as the sheet)
    var dayId = function (t) { return dayKey(t.start) + '|' + (t.email || ''); }, last = '';
    list.slice().reverse().forEach(function (t) {
      if (dayId(t) !== last) {
        last = dayId(t);
        var same = list.filter(function (x) { return dayId(x) === last; }), sum = same.reduce(function (a, x) { return a + km(x); }, 0);
        var extra = same.some(marked) ? Trip.extraKm(sum) : 0, all = Math.round(sum + extra), n = new Date(t.start);
        box.appendChild(el('h3', 'day', p2(n.getDate()) + ' ' + MON[n.getMonth()] + ' ' + n.getFullYear() + '  •  Day total ' + all + ' km' +
          (extra ? ' (' + (all - extra) + ' + ' + extra + ' extra)' : '') + (same.length > 1 ? '  •  ' + same.length + ' trips' : '')));
      }
      var d = new Date(t.start), b = el('button', 'card trip');
      b.appendChild(el('span', '', p2(d.getDate()) + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear()));
      b.appendChild(el('span', '', time(t.start) + ' → ' + time(t.end) + '   •   ' + Math.round(km(t)) + ' km   •   ' + dur(t.end - t.start)));
      if (t.stops.length) b.appendChild(el('span', '', '⏸ ' + t.stops.length + ' stops  •  ' + mins(t.stops.reduce(function (a, s) { return a + s[3] - s[2]; }, 0)) + '  (tap to view)'));
      if (t.auto) b.appendChild(el('span', '', '✓ Ended automatically on return to start'));
      b.appendChild(el('span', '', t.synced ? '☁ Uploaded to sheet' : '⏳ Waiting to upload'));
      b.onclick = function () { showTrip(t, true); };
      box.appendChild(b);
    });
  }

  // ------------------------------------------------------------------ map
  var map = null, layer = null, line = null, drawn = '';
  function mapReady() {
    if (map || !window.L) return !!map;
    map = L.map('map', { zoomControl: false, attributionControl: true }).setView([22.97, 78.65], 4);
    map.attributionControl.setPrefix('');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
    layer = L.layerGroup().addTo(map);
    return true;
  }
  function clearMap() { drawn = ''; line = null; if (mapReady()) layer.clearLayers(); }
  function dot(p, color, text) { L.circleMarker([p[0], p[1]], { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).bindPopup(el('span', '', text)).addTo(layer); }
  function stopLine(s) { return time(s[2]) + ' – ' + time(s[3]) + '  (stopped ' + mins(s[3] - s[2]) + ')'; }
  function drawLive() {
    var state = live.pts.length + '|' + live.stops.length;
    if (!live.pts.length || state === drawn || !mapReady()) return;
    drawn = state; layer.clearLayers();
    line = L.polyline(live.pts.map(function (p) { return [p[0], p[1]]; }), { color: '#00795A', weight: 5 }).addTo(layer);
    live.stops.forEach(function (s, i) { dot(s, '#945200', 'Stop ' + (i + 1) + ': ' + stopLine(s)); });
    var l = live.pts[live.pts.length - 1];
    dot(l, '#00795A', 'You are here');
    map.setView([l[0], l[1]], Math.max(map.getZoom(), 14));
  }
  function bigMap(on) {
    $('mapCard').classList.toggle('big', on); $('mapTap').hidden = on; $('mapClose').hidden = !on;
    document.body.classList.toggle('still', on);
    if (map) map.invalidateSize();
  }
  function showTrip(t, list) {
    if (live) return toast('End the running trip to see old routes');
    if (!t.pts.length && !t.stops.length) return;
    clearMap(); bigMap(true);
    if (map) {
      var at = t.pts.concat(t.stops).map(function (p) { return [p[0], p[1]]; });
      if (t.pts.length > 1) L.polyline(t.pts.map(function (p) { return [p[0], p[1]]; }), { color: '#00795A', weight: 5 }).addTo(layer);
      t.stops.forEach(function (s, i) { dot(s, '#945200', 'Stop ' + (i + 1) + ': ' + stopLine(s)); });
      if (t.pts.length) { dot(t.pts[0], '#15803D', 'Start ' + time(t.start)); dot(t.pts[t.pts.length - 1], '#C62828', 'End ' + time(t.end)); }
      map.fitBounds(at, { padding: [40, 40], maxZoom: 16 });
    }
    if (!list || !t.stops.length) return;
    var box = sheet('Stops (' + t.stops.length + ')');
    t.stops.forEach(function (s, i) {
      var p = el('p', 'stop', (i + 1) + '. ' + stopLine(s)), a = el('a', '', '📍 Open in Google Maps');
      a.href = 'https://www.google.com/maps?q=' + s[0] + ',' + s[1]; a.target = '_blank'; a.rel = 'noopener';
      p.appendChild(el('br')); p.appendChild(a); box.body.appendChild(p);
    });
    box.body.appendChild(el('p', 'mut', 'Total stopped: ' + mins(t.stops.reduce(function (a, s) { return a + s[3] - s[2]; }, 0))));
    box.button('OK');
  }

  // ------------------------------------------------------------------ report page (the same report.html as Android, in a frame so a trip keeps running)
  function openReport(tab) {
    var f = $('frame'); if (f) f.remove();
    f = el('iframe'); f.id = 'frame'; f.title = 'Report and expense';
    f.src = 'report.html' + (tab === 'appr' ? '#appr' : '');
    $('report').appendChild(f); $('report').hidden = false; document.body.classList.add('still');
  }
  function closeReport() {
    $('report').hidden = true; document.body.classList.remove('still');
    var f = $('frame'); if (f) f.remove();
    if (!session && !live) return showLogin('Please log in again');
    drawToday(); drawHistory(); badge();
  }
  var SERVER = ['teamReport', 'exportSheet', 'documents', 'photo'], AFTER_SYNC = ['report', 'saveExpense', 'linkEmployee', 'carRequest', 'decide', 'setStatus', 'editExpense'];
  function handle(action, req) {
    if (action === 'local') return Promise.resolve(local());
    if (action === 'close') { setTimeout(closeReport, 0); return Promise.resolve({ ok: true }); }
    if (action === 'map') {
      var t = get('trips', []).filter(function (x) { return x.start === req.start; })[0];
      closeReport(); if (t) showTrip(t, false);
      return Promise.resolve({ ok: true });
    }
    if (SERVER.indexOf(action) >= 0) return authed(action, req);
    if (AFTER_SYNC.indexOf(action) < 0) return Promise.resolve({ ok: false, error: 'Unknown action' });
    return sync().then(function () { return authed(action, req); }).then(function (r) {
      if (action === 'saveExpense' && !r.ok && /Nothing is recorded|No trip has been uploaded/.test(r.error || ''))
        return resend(req.date).then(function (n) { return n ? authed(action, req) : r; });
      return r;
    }).then(function (r) {
      if (r.ok && (action === 'report' || action === 'linkEmployee')) saveConfig(r);
      if (r.ok && action === 'setStatus') setStatus(req.dayStatus, req.date, true);
      return r;
    });
  }
  function local() {
    var c = config();
    return { ok: true, email: email(), attendance: myDays(false), tracking: !!live, trackingStart: live ? live.start : 0, profile: c.profile || null, holidays: c.holidays || [],
      trips: get('trips', []).filter(mine).map(function (t) {
        return Object.assign(toUpload(t), { synced: t.synced, stops: t.stops.map(function (s) { return { lat: s[0], lng: s[1], start: s[2], end: s[3] }; }) });
      }) };
  }
  window.reportBridge = function (win) {
    return { call: function (id, action, json) {
      var send = function (r) { try { win.__cb(id, JSON.stringify(r)); } catch (e) {} };     // the report was closed meanwhile
      handle(action, JSON.parse(json)).then(send, function (e) { send({ ok: false, error: e.message }); });
    } };
  };
  function badge() {
    authed('inbox', {}).then(function (r) {
      if (r.ok) $('openReport').textContent = r.waiting > 0 ? '📊 Approvals  •  ' + r.waiting : '📊 Report & Expense';
    });
  }

  // ------------------------------------------------------------------ login (LoginActivity.kt)
  var step = 'email', who = '', verify = '', forgot = false;
  function showLogin(msg) { $('home').hidden = true; $('login').hidden = false; bigMap(false); closeSheets(); if (!$('report').hidden) { $('report').hidden = true; document.body.classList.remove('still'); } go('email'); if (msg) fail(msg); }
  function fail(m) { $('lerr').textContent = m; $('lerr').hidden = !m; }
  function go(s) {
    step = s; fail('');
    var t = { email: ['Log in with your email', 'Enter your email to log in or sign up.', 'Continue'],
      otp: ['Enter the OTP', 'We sent a 6-digit code to ' + who + ' (check Spam too)', 'Verify OTP', 'Resend OTP'],
      pin: ['Enter your PIN', who, 'Log in', 'Forgot PIN? Create a new one'],
      create: [forgot ? 'Create a new PIN' : 'Create your PIN', 'Choose a 4-digit PIN for ' + who, 'Save PIN & log in'] }[s];
    $('ltitle').textContent = t[0]; $('lsub').textContent = t[1]; $('lgo').textContent = t[2];
    $('llink').textContent = t[3] || ''; $('llink').hidden = !t[3]; $('lback').hidden = s === 'email';
    $('lemail').hidden = s !== 'email'; $('lotp').hidden = s !== 'otp'; $('lpin').hidden = s !== 'pin' && s !== 'create'; $('lpin2').hidden = s !== 'create';
    ['lotp', 'lpin', 'lpin2'].forEach(function (x) { $(x).value = ''; });
    if (s !== 'email') $(s === 'otp' ? 'lotp' : 'lpin').focus();
  }
  function ask1(body, ok) {
    $('lgo').disabled = $('llink').disabled = true; $('lgo').classList.add('busy'); fail('');
    api(Object.assign({ device: device() }, body)).then(function (r) {
      $('lgo').disabled = $('llink').disabled = false; $('lgo').classList.remove('busy');
      if (r.ok) ok(r); else fail(r.error || 'Failed');
    });
  }
  function loginGo() {
    var pin = $('lpin').value, v;
    if (step === 'email') {
      v = $('lemail').value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return fail('Please enter a valid email address');
      who = v; forgot = false;
      ask1({ action: 'checkEmail', email: who }, function (r) { if (r.registered) go('pin'); else ask1({ action: 'requestOtp', email: who }, function () { go('otp'); }); });
    } else if (step === 'otp') {
      v = $('lotp').value.trim();
      if (!/^\d{6}$/.test(v)) return fail('Enter the 6-digit code');
      ask1({ action: 'verifyOtp', email: who, otp: v }, function (r) { verify = r.verifyToken; go('create'); });
    } else {
      if (!/^\d{4}$/.test(pin)) return fail('PIN must be 4 digits');
      if (step === 'pin') return ask1({ action: 'loginPin', email: who, pin: pin }, loggedIn);
      if (pin !== $('lpin2').value) return fail('PINs do not match');
      ask1({ action: 'pin', verifyToken: verify, pin: pin, reset: forgot }, loggedIn);
    }
  }
  function loginLink() {
    if (step === 'pin') forgot = true;
    var again = step === 'otp';
    ask1({ action: 'requestOtp', email: who }, function () { if (again) fail('A new OTP has been sent'); else go('otp'); });
  }
  function loggedIn(r) { session = { email: r.email || who, token: r.token }; put('session', session); showHome(); }

  // ------------------------------------------------------------------ dialogs
  function sheet(title) {
    var back = el('div', 'dim'), box = el('div', 'sheet'), body = el('div', 'body'), foot = el('div', 'foot');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', title);
    box.appendChild(el('h2', '', title)); box.appendChild(body); box.appendChild(foot); back.appendChild(box); document.body.appendChild(back);
    var close = function () { back.remove(); };
    back.onclick = function (e) { if (e.target === back) close(); };
    return { body: body, close: close, button: function (text, fn, cls) { var b = el('button', 'btn ' + (cls || 'plain'), text); b.onclick = function () { close(); if (fn) fn(); }; foot.appendChild(b); } };
  }
  function closeSheets() { [].forEach.call(document.querySelectorAll('.dim'), function (x) { x.remove(); }); }
  function ask(title, text, buttons) {
    var b = sheet(title); b.body.appendChild(el('p', 'pre', text));
    buttons.forEach(function (x) { b.button(x[0], x[1], x[2] || (x[1] ? 'green' : 'plain')); });
  }
  var toastTimer;
  function toast(m) { var t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 4000); }

  // ------------------------------------------------------------------ notifications (Push.kt)
  var canPush = !shell && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  /** Native app: the 9:00 reminder of the next two weeks, kept by the phone itself (no server needed) */
  function planReminders() {
    if (!shell || !session) return;
    var list = [], off = config().holidays || [], now = Date.now();
    for (var i = 0; i < 14; i++) {
      var d = new Date(); d.setDate(d.getDate() + i); d.setHours(9, 0, 0, 0);
      var day = dayOf(dayKey(d.getTime())), r = rule(day.dayStatus);
      if (d.getTime() <= now || d.getDay() === 0 || off.indexOf(dayKey(d.getTime())) >= 0 || day.status || (day.dayStatus && !(r && r.needsTrip)) || (i === 0 && live)) continue;
      list.push({ at: d.getTime(), title: 'You have not started work today', body: day.dayStatus
        ? 'Your status is "' + day.dayStatus + '", but no trip has been started. Tap START TRIP, or change your status if you are not working today.'
        : 'Please set your status for today: Working, Leave, WFH or other. If you do not choose a status, nothing will be saved for today.' });
    }
    native('remind', { list: list });
  }
  function pushBanner() {
    var b = $('notif'); if (!b) return;
    if (!installed || !canPush || Notification.permission === 'granted') { b.hidden = true; if (canPush && installed && Notification.permission === 'granted') join().catch(function () {}); return; }
    b.hidden = false;
    b.textContent = Notification.permission === 'denied' ? '🔕  Notifications are off. Turn them on in iPhone Settings > Notifications > Wellcon Expense.' : '🔔  Tap here to turn on notifications.';
  }
  function keyBytes(k) { return Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), function (c) { return c.charCodeAt(0); }); }
  function join() {
    var me = session; if (!me) return Promise.resolve();
    return Promise.all([navigator.serviceWorker.ready, authed('webPushKey', {})]).then(function (x) {
      if (!x[1].ok) throw new Error(x[1].error);
      var pm = x[0].pushManager, how = { userVisibleOnly: true, applicationServerKey: keyBytes(x[1].key) };
      return pm.subscribe(how).catch(function () {
        return pm.getSubscription().then(function (s) { return s && s.unsubscribe(); }).then(function () { return pm.subscribe(how); });
      });
    }).then(function (sub) {
      if (session !== me) return;
      return remember(me).then(function () {
        var same = get('seen', {}); if (same.push === me.token + sub.endpoint && Date.now() - same.at < 86400000) return;
        return authed('webPushOn', { endpoint: sub.endpoint }).then(function (r) { if (!r.ok) throw new Error(r.error); put('seen', { push: me.token + sub.endpoint, at: Date.now() }); });
      });
    });
  }
  /** The service worker cannot read localStorage, so it gets its own copy of the login */
  function remember(me) {
    return caches.open('login').then(function (c) {
      return c.match('login').then(function (r) { return r ? r.json() : {}; }).then(function (old) {
        return c.put('login', new Response(JSON.stringify({ url: URL_, token: me.token, seen: old.token === me.token ? old.seen : Date.now() })));
      });
    });
  }
  function forgetPush() {
    drop('seen'); if (!canPush) return;
    caches.delete('login').catch(function () {});
    navigator.serviceWorker.getRegistration().then(function (r) { return r && r.pushManager.getSubscription(); }).then(function (s) { if (s && !session) return s.unsubscribe(); }).catch(function () {});
  }
  function askPush() {
    if (Notification.permission !== 'default') return;
    Notification.requestPermission().then(function (p) {
      pushBanner(); if (p === 'granted') return join().then(function () { toast('Notifications are on.'); });
    }).catch(function () { toast('Could not turn on notifications. Close the app and open it again.'); });
  }
  /** Tapped a notification: '' = just open, 'status' = list of statuses, 'appr' / 'cal' = report */
  function openFrom(what) {
    if (!session || !what) return;
    if (what === 'status') { if (!live && !dayOf(dayKey(Date.now())).dayStatus) { if (!$('report').hidden) closeReport(); closeSheets(); pickStatus(false); } }
    else openReport(what);
  }

  // ------------------------------------------------------------------ updates
  var reg = null, waiting = null, lastCheck = 0, reloading = false;
  function offer(w) { waiting = w; $('update').hidden = !!live; }
  function watchWorker(w) {
    if (!w) return;
    var ready = function () { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); };
    ready(); w.addEventListener('statechange', ready);
  }
  function check(manual) {
    if (live) { if (manual) toast('Updates are paused during a trip. End the trip first.'); return; }
    if (waiting) return offer(waiting);
    if (!reg) { if (manual) toast('Could not check for updates. Check your internet.'); return; }
    if (!manual && Date.now() - lastCheck < 15 * 60000) return;
    lastCheck = Date.now();
    reg.update().then(function () { if (reg.waiting) offer(reg.waiting); else if (manual && !reg.installing) toast('You already have the latest version.'); })
      .catch(function () { if (manual) toast('Could not check for updates. Check your internet.'); });
  }
  if (!shell && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', function () { if (reloading) location.reload(); });
    navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.open != null) openFrom(e.data.open); });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (r) {
      reg = r; lastCheck = Date.now();
      r.addEventListener('updatefound', function () { watchWorker(r.installing); });
      watchWorker(r.waiting || r.installing);
    }).catch(function () {});
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});

  // ------------------------------------------------------------------ start
  function resume() {
    if (live) gpsOn();
    if (!session) return;
    if (shell) native('opened').then(function (what) { if (what) openFrom(what); }, function () {});
    planReminders(); drawToday(); syncNow(); badge(); pushBanner(); check(false);
  }
  function showHome() {
    $('login').hidden = true; $('home').hidden = false;
    drawAccount(); drawToday(); drawHistory(); refresh(); mapReady(); if (map) map.invalidateSize(); resume();
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { saveLive(true); return; }
    if (!$('home').hidden) resume();
  });
  window.addEventListener('pagehide', function () { saveLive(true); });

  $('go').onclick = toggle; $('today').onclick = function () { pickStatus(false); }; $('account').onclick = askLogout;
  $('openReport').onclick = function () { openReport(/Approvals/.test(this.textContent) ? 'appr' : ''); };
  $('mapTap').onclick = function () { bigMap(true); }; $('mapClose').onclick = function () { bigMap(false); };
  $('notif').onclick = askPush; $('version').textContent = 'v' + VERSION + (shell ? '' : '  •  Update check'); if (!shell) $('version').onclick = function () { check(true); };
  $('updGo').onclick = function () { this.textContent = 'Updating…'; reloading = true; waiting.postMessage('update'); };
  $('updLater').onclick = function () { $('update').hidden = true; };
  $('loc').onclick = function () {
    if (shell) return ask('Location', 'For km that are counted also when the iPhone is locked: iPhone Settings > Wellcon Expense > Location > Always, and Precise Location On.', [['Open Settings', function () { native('settings'); }], ['Cancel']]);
    ask('Location on iPhone', '1. iPhone Settings > Privacy & Security > Location Services: On.\n2. In the same list open Safari Websites (and Wellcon Expense, if it is there): While Using the App, Precise Location On.\n\n' +
      'An iPhone gives this app its location only while the app is open on the screen. Keep it open while you travel. If you must lock the phone, open the app at every place you visit: the road distance in between is added.', [['OK', function () {}]]);
  };
  $('lform').onsubmit = function (e) { e.preventDefault(); loginGo(); }; $('llink').onclick = loginLink; $('lback').onclick = function () { go('email'); };
  $('gskip').onclick = function () { $('guide').hidden = true; };
  $('guide').hidden = !(apple && !installed);
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

  if (!URL_) { showLogin('Server is not set up yet. Add the SHEET_API_URL secret on GitHub and run the build again.'); $('lgo').disabled = true; }
  else if (session || live) {
    showHome();
    var m = /[?&]open=(\w*)/.exec(location.search);
    if (m) { history.replaceState(null, '', './'); openFrom(m[1]); }
  } else showLogin();
})();
