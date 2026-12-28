/**
 * Trip recording for the iPhone app. Same rules and numbers as TripStore.kt (Android): change both together.
 * No screen or storage code here, so it can be tested on its own.
 */
(function (root) {
  'use strict';
  var STOP_RADIUS_M = 500, MIN_STOP_MS = 10 * 60000, START_ZONE_M = 100, HOME_RADIUS_M = 100, MIN_TRIP_FOR_AUTO_END_MS = 60 * 60000,
      MIN_MOVE_M = 25, SETTLE_M = 100, MAX_SPEED_MS = 70, GAP_MS = 60000, GAP_MIN_M = 300, STOPPED_SPEED_MS = 2;

  /** Extra km for the total of a day (all its trips together). Same table as extraKm() in Code.gs and TripStore.kt. */
  function extraKm(km) { km = Number(km) || 0; return km > 100 ? 15 : km >= 70 ? 7 : km >= 50 ? 5 : km >= 25 ? 2 : 0; }

  // A point is [lat, lng, time]; a stop is [lat, lng, from, to]; a gap is [lat1, lng1, lat2, lng2, metres, time]
  function haversine(la1, lo1, la2, lo2) {
    var k = Math.PI / 180, s1 = Math.sin((la2 - la1) * k / 2), s2 = Math.sin((lo2 - lo1) * k / 2);
    return 2 * 6371000 * Math.asin(Math.sqrt(s1 * s1 + Math.cos(la1 * k) * Math.cos(la2 * k) * s2 * s2));
  }
  function dist(a, b) { return haversine(a[0], a[1], b[0], b[1]); }
  function speed(a, b) { return dist(a, b) / Math.max(1, (b[2] - a[2]) / 1000); }

  function begin(now) {
    return { start: now, end: 0, dist: 0, pts: [], stops: [], gaps: [], cur: -1, left: false, sp: null, anchor: null, aIdx: 0, lf: null };
  }

  /** New GPS fix. Returns true when the person is back at the start point and the trip should end by itself. */
  function add(s, lat, lng, accuracy, t) {
    var p = [lat, lng, t];
    if (!s.sp) { s.sp = p; s.pts.push(p); s.anchor = p; s.aIdx = 0; s.lf = p; return false; }
    var last = s.pts[s.pts.length - 1], dLast = dist(last, p), dt = (t - last[2]) / 1000;
    if (dt > 0 && dLast / dt > MAX_SPEED_MS && dLast > 300) return false;          // bad GPS jump
    var silent = t - s.lf[2];                                                      // how long there was no GPS
    if (!s.left) {
      if (dist(s.sp, p) <= START_ZONE_M) { s.lf = p; return false; }
      s.left = true; s.anchor = p; s.aIdx = s.pts.length - 1; s.lf = p;
    }
    var prev = s.lf, a = s.anchor, near = dist(a, p) <= STOP_RADIUS_M;

    // Stops: they only label the day
    if (near) {
      if (s.cur < 0 && (t - a[2] >= MIN_STOP_MS || t - prev[2] >= MIN_STOP_MS)) confirmStop(s, a, t, p);
      if (s.cur >= 0) s.stops[s.cur][3] = t;
    } else {
      if (s.cur < 0 && t - prev[2] >= MIN_STOP_MS && speed(prev, p) < STOPPED_SPEED_MS) confirmStop(s, a, t, prev);
      if (s.cur >= 0) s.stops[s.cur][3] = Math.max(s.stops[s.cur][3], prev[2]);
      s.cur = -1;
    }

    // Distance
    var lastOk = s.pts[s.pts.length - 1], d = dist(lastOk, p);
    if (d >= (s.cur >= 0 ? Math.max(SETTLE_M, 2.5 * accuracy) : Math.max(MIN_MOVE_M, accuracy))) {
      // No GPS for a while (iPhone locked or app closed): the server puts the road distance here.
      // Unlike Android this also covers the very first stretch, when the phone was locked right after START.
      if (silent > GAP_MS && d > GAP_MIN_M) s.gaps.push([lastOk[0], lastOk[1], lat, lng, d, t]);
      s.dist += d; s.pts.push(p);
    }
    if (!near) { s.anchor = p; s.aIdx = s.pts.length - 1; }
    s.lf = p;
    return s.left && t - s.start >= MIN_TRIP_FOR_AUTO_END_MS && dist(s.sp, p) <= HOME_RADIUS_M;
  }

  /** Removes only the GPS drift near the stop, the real way to it stays */
  function confirmStop(s, a, now, here) {
    var i = s.pts.length - 1, drift = 0, k;
    while (i > s.aIdx && dist(s.pts[i - 1], here) <= SETTLE_M) i--;
    for (k = i + 1; k < s.pts.length; k++) drift += dist(s.pts[k - 1], s.pts[k]);
    s.dist = Math.max(0, s.dist - drift);
    s.pts.length = i + 1;
    var c = s.pts[i];
    s.gaps = s.gaps.filter(function (g) { return g[5] <= c[2]; });
    s.stops.push([c[0], c[1], a[2], now]);
    s.cur = s.stops.length - 1;
  }

  /** The finished trip as it is saved on the phone, or null when nothing was recorded */
  function finish(s, now, auto, email) {
    if (s.cur >= 0) s.stops[s.cur][3] = now;
    if (s.pts.length < 2 && !s.stops.length) return null;
    var km = s.dist / 1000;
    return { start: s.start, end: now, km: km, dayExtra: true, pts: s.pts, stops: s.stops, gaps: s.gaps, auto: !!auto, email: email, synced: false };
  }

  root.Trip = { begin: begin, add: add, finish: finish, extraKm: extraKm, haversine: haversine };
})(typeof window === 'undefined' ? module.exports : window);
