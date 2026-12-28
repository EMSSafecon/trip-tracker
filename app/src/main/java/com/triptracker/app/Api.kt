package com.triptracker.app

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** The logged-in user, saved on the phone. */
object Session {
    private fun prefs(c: Context) = c.getSharedPreferences("session", Context.MODE_PRIVATE)

    fun email(c: Context): String? = prefs(c).getString("email", null)
    fun token(c: Context): String? = prefs(c).getString("token", null)
    fun isLoggedIn(c: Context) = !token(c).isNullOrBlank() && !email(c).isNullOrBlank()

    fun save(c: Context, email: String, token: String) {
        prefs(c).edit().putString("email", email).putString("token", token).apply()
    }

    fun clear(c: Context) {
        prefs(c).edit().clear().apply()
    }
}

/** Profile (Emp Code, designation, rates) and holidays, last received from the server. */
object Config {
    private fun prefs(c: Context) = c.getSharedPreferences("config", Context.MODE_PRIVATE)

    fun load(c: Context): JSONObject {
        val email = Session.email(c) ?: return JSONObject()
        return try { JSONObject(prefs(c).getString(email, "{}") ?: "{}") } catch (e: Exception) { JSONObject() }
    }

    fun save(c: Context, r: JSONObject) {
        val email = Session.email(c) ?: return
        val o = JSONObject().put("profile", r.opt("profile") ?: JSONObject.NULL)
            .put("holidays", r.optJSONArray("holidays") ?: JSONArray()).put("at", System.currentTimeMillis())
            .put("statuses", r.optJSONArray("statuses") ?: load(c).optJSONArray("statuses") ?: JSONArray())
        prefs(c).edit().putString(email, o.toString()).apply()
    }

    fun holidays(c: Context): Set<String> {
        val a = load(c).optJSONArray("holidays") ?: return emptySet()
        return (0 until a.length()).map { a.getString(it) }.toSet()
    }
}

/** Talks to the Google Apps Script web app attached to the Google Sheet. */
object Api {

    class ApiException(msg: String, val authFailed: Boolean = false) : Exception(msg)

    val configured get() = BuildConfig.SHEET_API_URL.isNotBlank()

    val device: String get() = "${Build.MANUFACTURER} ${Build.MODEL}".trim()

    /** Blocking call — run it on a background thread. */
    fun call(body: JSONObject): JSONObject {
        if (!configured) throw ApiException("Server URL is not set (SHEET_API_URL secret)")
        val payload = body.toString().toByteArray(Charsets.UTF_8)

        // Apps Script answers a POST with a redirect; the result is at the redirect URL (GET).
        var conn = URL(BuildConfig.SHEET_API_URL).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = false
        conn.requestMethod = "POST"
        conn.doOutput = true
        conn.connectTimeout = 20000
        conn.readTimeout = 40000
        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        conn.outputStream.use { it.write(payload) }

        var code = conn.responseCode
        var hops = 0
        while (code in 300..399 && hops < 5) {
            val loc = conn.getHeaderField("Location") ?: break
            conn.disconnect()
            conn = URL(URL(conn.url, loc).toString()).openConnection() as HttpURLConnection
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 20000
            conn.readTimeout = 40000
            code = conn.responseCode
            hops++
        }
        if (code != 200) throw ApiException("Server error (HTTP $code)")
        val text = conn.inputStream.bufferedReader().use { it.readText() }
        conn.disconnect()
        val json = try {
            JSONObject(text)
        } catch (e: Exception) {
            throw ApiException("Unexpected server reply. Check the web app deployment (access: Anyone).")
        }
        if (!json.optBoolean("ok", false)) {
            throw ApiException(
                json.optString("error", "Request failed"),
                authFailed = json.has("auth") && !json.optBoolean("auth", true)
            )
        }
        return json
    }

    fun requestOtp(email: String) =
        call(JSONObject().put("action", "requestOtp").put("email", email))

    fun verifyOtp(email: String, otp: String) =
        call(JSONObject().put("action", "verifyOtp").put("email", email).put("otp", otp))

    fun pin(verifyToken: String, pin: String, reset: Boolean) =
        call(
            JSONObject().put("action", "pin").put("verifyToken", verifyToken)
                .put("pin", pin).put("reset", reset).put("device", device)
        )

    fun checkEmail(email: String) =
        call(JSONObject().put("action", "checkEmail").put("email", email))

    fun loginPin(email: String, pin: String) =
        call(JSONObject().put("action", "loginPin").put("email", email)
            .put("pin", pin).put("device", device))

    fun uploadTrip(token: String, trip: JSONObject) =
        call(JSONObject().put("action", "uploadTrip").put("token", token)
            .put("trip", trip).put("device", device))

    fun attendance(token: String, days: JSONArray) =
        call(JSONObject().put("action", "attendance").put("token", token).put("days", days))

    fun config(token: String) =
        call(JSONObject().put("action", "config").put("token", token))
}

/** Uploads finished trips to the Google Sheet. Trips not uploaded yet are retried later. */
object Sync {
    @Volatile private var running = false

    /** Starts a background upload of every trip not yet in the sheet. */
    fun start(c: Context, onDone: ((uploaded: Int, error: String?) -> Unit)? = null) {
        val ctx = c.applicationContext
        if (running || !Api.configured || !Session.isLoggedIn(ctx)) return
        running = true
        Thread {
            var uploaded = 0
            var error: String? = null
            try {
                uploaded = uploadAll(ctx)
                try { resendOnce(ctx) } catch (e: Exception) {}
            } catch (e: Api.ApiException) {
                error = e.message
                if (e.authFailed) Session.clear(ctx)
            } catch (e: Exception) {
                error = "No internet — will retry later"
            } finally {
                running = false
            }
            onDone?.invoke(uploaded, error)
        }.start()
    }

    /**
     * Sends again trips the phone already marked as uploaded (the server skips the ones it has).
     * Needed when a trip went to the sheet of an older version. days = only these dates (yyyy-MM-dd); null = last 60 days.
     * Blocking: run it on a background thread.
     */
    fun resend(c: Context, days: Set<String>?): Int {
        if (!Api.configured) return 0
        val email = Session.email(c) ?: return 0
        val token = Session.token(c) ?: return 0
        val fmt = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
        val since = System.currentTimeMillis() - 60L * 86400_000L
        val arr = TripStore.loadArray(c)
        var n = 0
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (!o.optBoolean("synced", false)) continue
            val owner = o.optString("email", "")
            if (owner.isNotEmpty() && owner != email) continue
            val start = o.getLong("start")
            if (if (days == null) start < since else fmt.format(java.util.Date(start)) !in days) continue
            Api.uploadTrip(token, toUpload(o, withPhotos = false))
            n++
        }
        return n
    }

    /** Once per phone: trips of the last 60 days go to the new Days sheet too */
    fun resendOnce(c: Context) {
        val p = c.getSharedPreferences("sync", Context.MODE_PRIVATE)
        if (p.getBoolean("resent_days_v2", false) || !Session.isLoggedIn(c)) return
        resend(c, null)
        p.edit().putBoolean("resent_days_v2", true).apply()
    }

    /** Uploads trips, then attendance. Blocking: run it on a background thread. */
    @Synchronized
    fun uploadAll(c: Context): Int {
        if (!Api.configured) return 0
        val email = Session.email(c) ?: return 0
        val token = Session.token(c) ?: return 0
        var count = 0
        val arr = TripStore.loadArray(c)
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (o.optBoolean("synced", false)) continue
            val owner = o.optString("email", "")
            if (owner.isNotEmpty() && owner != email) continue   // someone else's trip on this phone
            // Waiting for the end meter reading (asked when the app is opened), at most 2 days
            if (TripStore.needsEndOdo(o) && System.currentTimeMillis() - o.getLong("end") < 48 * 3600_000L) continue
            val r = Api.uploadTrip(token, toUpload(o, withPhotos = true))
            TripStore.markSynced(c, o.getLong("start"), email, r.optDouble("km", -1.0))
            Photos.delete(o.optString("startOdoPhoto"))
            Photos.delete(o.optString("endOdoPhoto"))
            count++
        }
        try {
            val days = Attendance.list(c, onlyUnsynced = true)
            if (days.length() > 0) {
                Api.attendance(token, days)
                Attendance.markSynced(c, days)
            }
            if (System.currentTimeMillis() - Config.load(c).optLong("at", 0L) > 12 * 3600_000L) {
                Config.save(c, Api.config(token))
            }
        } catch (e: Api.ApiException) {
            if (e.authFailed) throw e       // otherwise: tried again next time
        }
        return count
    }

    fun toUpload(o: JSONObject, withPhotos: Boolean = false): JSONObject {
        val t = JSONObject()
        t.put("gaps", o.optJSONArray("gaps") ?: JSONArray())
        if (o.has("startOdo")) t.put("startOdo", o.getDouble("startOdo"))
        if (o.has("endOdo")) t.put("endOdo", o.getDouble("endOdo"))
        if (o.has("startOdo") && o.has("endOdo")) t.put("meterKm", o.getDouble("endOdo") - o.getDouble("startOdo"))
        if (withPhotos) {
            Photos.dataUrl(o.optString("startOdoPhoto"))?.let { t.put("startOdoPhoto", it) }
            Photos.dataUrl(o.optString("endOdoPhoto"))?.let { t.put("endOdoPhoto", it) }
        }
        t.put("start", o.getLong("start"))
        t.put("end", o.getLong("end"))
        t.put("km", o.optDouble("km", 0.0))
        t.put("dayExtra", TripStore.hasDayExtra(o))     // for the report on the phone
        if (o.has("finalKm")) t.put("roadKm", o.getDouble("finalKm"))
        t.put("auto", o.optBoolean("auto", false))
        t.put("stops", o.optJSONArray("stops") ?: JSONArray())
        val pts = o.optJSONArray("pts")
        if (pts != null && pts.length() > 0) {
            val f = pts.getJSONArray(0)
            val l = pts.getJSONArray(pts.length() - 1)
            t.put("startLat", f.getDouble(0)).put("startLng", f.getDouble(1))
            t.put("endLat", l.getDouble(0)).put("endLng", l.getDouble(1))
        }
        return t
    }
}
