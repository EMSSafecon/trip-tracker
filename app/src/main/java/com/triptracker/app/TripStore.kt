package com.triptracker.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

data class Pt(val lat: Double, val lng: Double, val t: Long)

/** A place where the user stopped. start/end = arrival and departure time. */
data class Stop(val lat: Double, val lng: Double, val start: Long, var end: Long) {
    val durationMs get() = end - start
}

/** GPS was missing between two points. The server replaces this straight line with the road distance. */
data class Gap(val lat1: Double, val lng1: Double, val lat2: Double, val lng2: Double, val m: Double, val t: Long)

/** Holds all trip data. Used by both the Service and the Activity. */
object TripStore {

    // ===== Settings (change these if needed) =====
    /** Staying within this many meters counts as "one place" */
    const val STOP_RADIUS_M = 500.0
    /** Minimum time in one place to count as a stop */
    const val MIN_STOP_MS = 10 * 60 * 1000L          // 10 minute
    /** km start counting only after moving further than this from the start point */
    const val START_ZONE_M = 100.0
    /** Returning within this many meters of the start ends the trip automatically */
    const val HOME_RADIUS_M = 100.0
    /** ...but only if at least this much time has passed since START */
    const val MIN_TRIP_FOR_AUTO_END_MS = 60 * 60 * 1000L   // 1 hour
    /** Ignore small GPS drift when adding distance */
    private const val MIN_MOVE_M = 25.0
    /** At a stop, GPS wobble smaller than this is not counted as km (moving further is counted) */
    private const val SETTLE_M = 100.0
    /** Jumps faster than this are GPS errors (≈250 km/h) */
    private const val MAX_SPEED_MS = 70.0
    /** No GPS for this long, then this far away = a gap (the server adds the road distance) */
    private const val GAP_MS = 60_000L
    private const val GAP_MIN_M = 300.0
    /** Slower than this on average across a long gap = the person was stopped, not driving */
    private const val STOPPED_SPEED_MS = 2.0

    var tracking = false
    var startTime = 0L
    var endTime = 0L
    var points = ArrayList<Pt>()
    var distanceM = 0.0
    var stops = ArrayList<Stop>()
    var gaps = ArrayList<Gap>()
    var currentStop: Stop? = null
    var lastAutoEnded = false
    /** Odometer (meter) reading typed at START, and the photo file */
    var startOdo: Double? = null
    var startOdoPhoto: String? = null

    private var startPt: Pt? = null
    private var leftStart = false   // true once the user moved > START_ZONE_M from start

    /** false while still within 100 m of the start point (km not counting yet) */
    val departed get() = leftStart
    private var anchor: Pt? = null       // where a possible stop began
    private var anchorDist = 0.0         // distance at that moment
    private var anchorIdx = 0            // points-list index at that moment
    private var lastFix: Pt? = null
    private var lastLiveSave = 0L

    /** Start a new trip */
    fun begin(c: Context?, odo: Double? = null, odoPhoto: String? = null) {
        tracking = true
        startTime = System.currentTimeMillis()
        endTime = 0L
        points = ArrayList()
        distanceM = 0.0
        stops = ArrayList()
        gaps = ArrayList()
        currentStop = null
        startPt = null
        leftStart = false
        anchor = null
        anchorDist = 0.0
        anchorIdx = 0
        lastFix = null
        lastAutoEnded = false
        startOdo = odo
        startOdoPhoto = odoPhoto
        saveLive(c, force = true)
        if (c != null) Attendance.onTripStart(c, startTime)
    }

    /** Extra km for the total of a day (all its trips together). Same table as extraKm() in Code.gs / Report.html and ios/trip.js. */
    fun extraKm(km: Double): Int = when {
        km > 100 -> 15
        km >= 70 -> 7
        km >= 50 -> 5
        km >= 25 -> 2
        else -> 0
    }

    /** km of a saved trip; once uploaded, the km the server worked out (with the road distance where GPS was off) */
    fun tripKm(o: JSONObject) = o.optDouble("finalKm", o.optDouble("km", 0.0))

    /** Saved after the extra km rule came? Older days keep their km. */
    fun hasDayExtra(o: JSONObject) = o.optBoolean("dayExtra", false) || o.has("extraKm")

    /** For the timer: running time while tracking, fixed duration once ended */
    fun elapsedMs(): Long = when {
        tracking && startTime > 0 -> System.currentTimeMillis() - startTime
        endTime > 0 && startTime > 0 -> endTime - startTime
        else -> 0L
    }

    /**
     * New GPS fix. Returns true when the user is back at the start point
     * and the trip should end automatically.
     */
    fun add(c: Context?, lat: Double, lng: Double, accuracy: Float, t: Long): Boolean {
        if (!tracking) return false
        val p = Pt(lat, lng, t)

        if (startPt == null) {
            startPt = p
            points.add(p)
            anchor = p; anchorDist = 0.0; anchorIdx = 0; lastFix = p
            saveLive(c, force = true)
            return false
        }

        // Ignore bad GPS jumps
        val last = points[points.size - 1]
        val dLast = dist(last, p)
        val dt = (t - last.t) / 1000.0
        if (dt > 0 && dLast / dt > MAX_SPEED_MS && dLast > 300) return false

        // Still within 100 m of the start point -> don't count km yet
        if (!leftStart) {
            if (dist(startPt!!, p) <= START_ZONE_M) {
                lastFix = p
                saveLive(c)
                return false
            }
            leftStart = true
            anchor = p
            anchorDist = distanceM
            anchorIdx = points.size - 1
            lastFix = p
        }

        val prev = lastFix ?: last
        val a = anchor ?: last.also { anchor = it; anchorDist = distanceM; anchorIdx = points.size - 1 }
        val inCluster = dist(a, p) <= STOP_RADIUS_M
        var changed = false

        // ----- Stops (where and how long). These only label the day, they don't stop km counting.
        if (inCluster) {
            // 10 min in the 500 m area, or no fixes for 10 min (phone asleep)
            if (currentStop == null && (t - a.t >= MIN_STOP_MS || t - prev.t >= MIN_STOP_MS)) {
                confirmStop(a, t, p)
                changed = true
            }
            currentStop?.end = t
        } else {
            // Left the 500 m area. A long silence before that was a stop only if the
            // average speed over it was walking speed (otherwise the person was driving)
            if (currentStop == null && t - prev.t >= MIN_STOP_MS && speed(prev, p) < STOPPED_SPEED_MS) {
                confirmStop(a, t, prev)
                changed = true
            }
            currentStop?.let { it.end = maxOf(it.end, prev.t) }
            currentStop = null
        }

        // ----- Distance. Counted whenever the person really moves, also inside a stop area.
        val lastAccepted = points[points.size - 1]
        val d = dist(lastAccepted, p)
        val minMove = max(MIN_MOVE_M, accuracy.toDouble())
        // While stopped, GPS wobbles around; only a real move away from the last counted point is km
        val moving = d >= (if (currentStop != null) max(SETTLE_M, 2.5 * accuracy) else minMove)
        if (moving) {
            if (t - prev.t > GAP_MS && d > GAP_MIN_M) {
                gaps.add(Gap(lastAccepted.lat, lastAccepted.lng, lat, lng, d, t))
            }
            distanceM += d
            points.add(p)
        }

        if (!inCluster) {
            anchor = p
            anchorDist = distanceM
            anchorIdx = points.size - 1
        }
        lastFix = p
        saveLive(c, force = changed)
        return checkHome(p)
    }

    private fun speed(a: Pt, b: Pt) = dist(a, b) / max(1.0, (b.t - a.t) / 1000.0)

    /**
     * Confirm a stop. Remove only the GPS-drift distance near the stop,
     * keeping the real route that led there.
     */
    private fun confirmStop(a: Pt, now: Long, here: Pt) {
        var i = points.size - 1
        while (i > anchorIdx && dist(points[i - 1], here) <= SETTLE_M) i--
        var drift = 0.0
        for (k in i + 1 until points.size) drift += dist(points[k - 1], points[k])
        distanceM = max(0.0, distanceM - drift)
        while (points.size > i + 1) points.removeAt(points.size - 1)
        val center = points[i]
        gaps.removeAll { it.t > center.t }
        val s = Stop(center.lat, center.lng, a.t, now)
        stops.add(s)
        currentStop = s
    }

    /** Back within 100 m of the start, after having left it, and at least 1 hour after START */
    private fun checkHome(p: Pt): Boolean {
        val s = startPt ?: return false
        if (!leftStart) return false
        if (p.t - startTime < MIN_TRIP_FOR_AUTO_END_MS) return false
        return dist(s, p) <= HOME_RADIUS_M
    }

    /** End and save the trip. Does nothing if called again. */
    fun finish(c: Context, auto: Boolean = false, endOdo: Double? = null, endOdoPhoto: String? = null) {
        if (!tracking) return
        tracking = false
        endTime = System.currentTimeMillis()
        currentStop?.let { it.end = endTime }
        currentStop = null
        lastAutoEnded = auto
        saveTrip(c, auto, endOdo, endOdoPhoto)
        clearLive(c)
    }

    private fun dist(a: Pt, b: Pt) = haversine(a.lat, a.lng, b.lat, b.lng)

    fun haversine(la1: Double, lo1: Double, la2: Double, lo2: Double): Double {
        val r = 6371000.0
        val dLa = Math.toRadians(la2 - la1)
        val dLo = Math.toRadians(lo2 - lo1)
        val a = sin(dLa / 2).pow(2.0) +
                cos(Math.toRadians(la1)) * cos(Math.toRadians(la2)) * sin(dLo / 2).pow(2.0)
        return 2 * r * asin(sqrt(a))
    }

    private fun prefs(c: Context) =
        c.getSharedPreferences("trips", Context.MODE_PRIVATE)

    fun loadArray(c: Context): JSONArray {
        return try {
            JSONArray(prefs(c).getString("list", "[]"))
        } catch (e: Exception) {
            JSONArray()
        }
    }

    private fun ptsJson(list: List<Pt>): JSONArray {
        val arr = JSONArray()
        for (p in list) {
            val po = JSONArray()
            po.put(p.lat); po.put(p.lng); po.put(p.t)
            arr.put(po)
        }
        return arr
    }

    private fun stopsJson(list: List<Stop>): JSONArray {
        val arr = JSONArray()
        for (s in list) {
            val so = JSONArray()
            so.put(s.lat); so.put(s.lng); so.put(s.start); so.put(s.end)
            arr.put(so)
        }
        return arr
    }

    fun gapsJson(list: List<Gap>): JSONArray {
        val arr = JSONArray()
        for (g in list) arr.put(JSONArray().put(g.lat1).put(g.lng1).put(g.lat2).put(g.lng2).put(g.m).put(g.t))
        return arr
    }

    private fun parseGaps(arr: JSONArray?): ArrayList<Gap> {
        val out = ArrayList<Gap>()
        if (arr == null) return out
        for (i in 0 until arr.length()) {
            val g = arr.getJSONArray(i)
            out.add(Gap(g.getDouble(0), g.getDouble(1), g.getDouble(2), g.getDouble(3), g.getDouble(4), g.getLong(5)))
        }
        return out
    }

    fun parseStops(arr: JSONArray?): List<Stop> {
        val out = ArrayList<Stop>()
        if (arr == null) return out
        for (i in 0 until arr.length()) {
            val s = arr.getJSONArray(i)
            out.add(Stop(s.getDouble(0), s.getDouble(1), s.getLong(2), s.getLong(3)))
        }
        return out
    }

    /** Save the finished trip to the permanent list. */
    @Synchronized
    private fun saveTrip(c: Context, auto: Boolean, endOdo: Double?, endOdoPhoto: String?) {
        if (points.size < 2 && stops.isEmpty()) return
        val arr = loadArray(c)
        val o = JSONObject()
        o.put("start", startTime)
        o.put("end", endTime)
        o.put("km", distanceM / 1000.0)
        o.put("dayExtra", true)
        o.put("pts", ptsJson(points))
        o.put("stops", stopsJson(stops))
        o.put("gaps", gapsJson(gaps))
        o.put("auto", auto)
        o.put("email", Session.email(c) ?: "")
        o.put("synced", false)
        startOdo?.let { o.put("startOdo", it) }
        startOdoPhoto?.let { o.put("startOdoPhoto", it) }
        endOdo?.let { o.put("endOdo", it) }
        endOdoPhoto?.let { o.put("endOdoPhoto", it) }
        // Manual END already asked for the end reading. Auto END asks when the app is opened.
        o.put("odoDone", !auto)
        arr.put(o)
        prefs(c).edit().putString("list", arr.toString()).apply()
    }

    /** Trip has a start reading but the end reading was not asked yet (trip ended automatically) */
    fun needsEndOdo(o: JSONObject) = o.has("startOdo") && !o.has("endOdo") && !o.optBoolean("odoDone", true)

    /** End reading typed later. odo = null means "no reading". */
    @Synchronized
    fun setEndOdo(c: Context, start: Long, odo: Double?, photo: String?) {
        val arr = loadArray(c)
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (o.optLong("start") != start) continue
            if (odo != null) o.put("endOdo", odo)
            if (photo != null) o.put("endOdoPhoto", photo)
            o.put("odoDone", true)
        }
        prefs(c).edit().putString("list", arr.toString()).commit()
    }

    /** Mark a trip as uploaded to the Google Sheet. */
    @Synchronized
    fun markSynced(c: Context, start: Long, email: String, finalKm: Double = -1.0) {
        val arr = loadArray(c)
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (o.optLong("start") == start) {
                o.put("synced", true)
                o.put("email", email)
                if (finalKm >= 0) o.put("finalKm", finalKm)
            }
        }
        prefs(c).edit().putString("list", arr.toString()).commit()
    }

    // ===== Persist the running trip (in case Android kills the app) =====

    fun saveLive(c: Context?, force: Boolean = false) {
        if (c == null) return
        val now = System.currentTimeMillis()
        if (!force && now - lastLiveSave < 20_000) return
        lastLiveSave = now
        if (!tracking) return
        val o = JSONObject()
        o.put("start", startTime)
        o.put("dist", distanceM)
        o.put("pts", ptsJson(points))
        o.put("stops", stopsJson(stops))
        o.put("gaps", gapsJson(gaps))
        o.put("cur", if (currentStop != null) stops.indexOf(currentStop) else -1)
        o.put("left", leftStart)
        o.put("aDist", anchorDist)
        o.put("aIdx", anchorIdx)
        startOdo?.let { o.put("startOdo", it) }
        startOdoPhoto?.let { o.put("startOdoPhoto", it) }
        anchor?.let { o.put("anchor", ptsJson(listOf(it))) }
        startPt?.let { o.put("sp", ptsJson(listOf(it))) }
        lastFix?.let { o.put("lf", ptsJson(listOf(it))) }
        prefs(c).edit().putString("live", o.toString()).apply()
    }

    fun hasLiveTrip(c: Context) = prefs(c).getString("live", null) != null

    /** Start time of the unfinished trip (also when the app was killed), or null */
    fun runningSince(c: Context): Long? {
        if (tracking) return startTime
        val s = prefs(c).getString("live", null) ?: return null
        return try { JSONObject(s).getLong("start") } catch (e: Exception) { null }
    }

    fun clearLive(c: Context) {
        prefs(c).edit().remove("live").apply()
    }

    private fun onePt(o: JSONObject, key: String): Pt? {
        val a = o.optJSONArray(key) ?: return null
        val p = a.getJSONArray(0)
        return Pt(p.getDouble(0), p.getDouble(1), p.getLong(2))
    }

    /** Restore an unfinished trip when the app reopens. true = trip found */
    fun restoreLive(c: Context): Boolean {
        val s = prefs(c).getString("live", null) ?: return false
        return try {
            val o = JSONObject(s)
            startTime = o.getLong("start")
            endTime = 0L
            distanceM = o.getDouble("dist")
            points = ArrayList()
            val pa = o.getJSONArray("pts")
            for (i in 0 until pa.length()) {
                val p = pa.getJSONArray(i)
                points.add(Pt(p.getDouble(0), p.getDouble(1), p.getLong(2)))
            }
            stops = ArrayList(parseStops(o.optJSONArray("stops")))
            gaps = parseGaps(o.optJSONArray("gaps"))
            val cur = o.optInt("cur", -1)
            currentStop = if (cur in stops.indices) stops[cur] else null
            leftStart = o.optBoolean("left", false)
            anchorDist = o.optDouble("aDist", distanceM)
            anchorIdx = o.optInt("aIdx", points.size - 1).coerceIn(0, maxOf(0, points.size - 1))
            anchor = onePt(o, "anchor")
            startPt = onePt(o, "sp")
            lastFix = onePt(o, "lf")
            startOdo = if (o.has("startOdo")) o.getDouble("startOdo") else null
            startOdoPhoto = if (o.has("startOdoPhoto")) o.getString("startOdoPhoto") else null
            lastAutoEnded = false
            tracking = true
            true
        } catch (e: Exception) {
            clearLive(c)
            false
        }
    }
}
