package com.triptracker.app

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * Present / Late / Leave for every day.
 * No trip started by 9:30 AM -> the day is marked Leave and a notification is shown.
 * Starting a trip later on the same day changes Leave to Late.
 */
object Attendance {

    // ===== Settings (change these if needed) =====
    const val CUTOFF_HOUR = 9
    const val CUTOFF_MINUTE = 30
    /** No leave is marked on this weekday */
    const val WEEKLY_OFF = Calendar.SUNDAY

    private const val MAX_DAYS_BACK = 31

    private fun prefs(c: Context) = c.getSharedPreferences("attendance", Context.MODE_PRIVATE)
    private fun who(c: Context) = Session.email(c) ?: ""

    fun dayKey(t: Long): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(t))

    fun cutoffOf(t: Long): Long = Calendar.getInstance().run {
        timeInMillis = t
        set(Calendar.HOUR_OF_DAY, CUTOFF_HOUR); set(Calendar.MINUTE, CUTOFF_MINUTE)
        set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        timeInMillis
    }

    private fun plusDays(t: Long, n: Int): Long = Calendar.getInstance().run {
        timeInMillis = t
        add(Calendar.DAY_OF_YEAR, n)
        timeInMillis
    }

    /**
     * 9:30 times that are over but not decided yet.
     * [checkedTill] = last decided 9:30 (null = app just installed, nothing before now counts).
     */
    fun pendingCutoffs(checkedTill: Long?, now: Long): List<Long> {
        if (checkedTill == null) return emptyList()
        val out = ArrayList<Long>()
        var day = cutoffOf(now)
        if (day > now) day = cutoffOf(plusDays(day, -1))
        while (day > checkedTill && out.size < MAX_DAYS_BACK) {
            out.add(0, day)
            day = cutoffOf(plusDays(day, -1))
        }
        return out
    }

    fun isOff(cutoff: Long, holidays: Set<String>): Boolean {
        val c = Calendar.getInstance()
        c.timeInMillis = cutoff
        return c.get(Calendar.DAY_OF_WEEK) == WEEKLY_OFF || dayKey(cutoff) in holidays
    }

    /** Was a trip running at [cutoff], or started earlier the same day? trips = (start, end) */
    fun wasWorking(cutoff: Long, trips: List<Pair<Long, Long>>) = trips.any { (start, end) ->
        start <= cutoff && (end >= cutoff || dayKey(start) == dayKey(cutoff))
    }

    @Synchronized
    private fun put(c: Context, date: String, status: String, startedAt: Long) {
        val all = load(c)
        all.put(who(c) + "|" + date, JSONObject().put("email", who(c)).put("date", date)
            .put("status", status).put("startedAt", startedAt).put("synced", false))
        prefs(c).edit().putString("days", all.toString()).commit()
    }

    private fun load(c: Context): JSONObject = try {
        JSONObject(prefs(c).getString("days", "{}") ?: "{}")
    } catch (e: Exception) {
        JSONObject()
    }

    private fun statusOn(c: Context, date: String) =
        load(c).optJSONObject(who(c) + "|" + date)?.optString("status")

    /** Today's status of the logged-in person: Present, Late, Leave or null */
    fun today(c: Context): String? = statusOn(c, dayKey(System.currentTimeMillis()))

    /** All days of the logged-in person */
    fun list(c: Context, onlyUnsynced: Boolean = false): JSONArray {
        val all = load(c)
        val out = JSONArray()
        for (k in all.keys()) {
            val o = all.getJSONObject(k)
            if (o.optString("email") != who(c)) continue
            if (onlyUnsynced && o.optBoolean("synced")) continue
            out.put(o)
        }
        return out
    }

    @Synchronized
    fun markSynced(c: Context, sent: JSONArray) {
        val all = load(c)
        for (i in 0 until sent.length()) {
            val s = sent.getJSONObject(i)
            val o = all.optJSONObject(s.getString("email") + "|" + s.getString("date")) ?: continue
            // Changed while uploading (Leave -> Late)? then it has to be sent again
            if (o.optString("status") == s.getString("status")) o.put("synced", true)
        }
        prefs(c).edit().putString("days", all.toString()).commit()
    }

    /** Called when START TRIP is pressed */
    fun onTripStart(c: Context, t: Long) {
        val date = dayKey(t)
        val old = statusOn(c, date)
        if (old == "Present" || old == "Late") return
        val late = t > cutoffOf(t) && !isOff(cutoffOf(t), Config.holidays(c))
        put(c, date, if (late) "Late" else "Present", t)
        c.getSystemService(NotificationManager::class.java).cancel(NOTIF_ID)
    }

    /** Decide every 9:30 that has passed. Safe to call any number of times. */
    @Synchronized
    fun check(c: Context) {
        if (Api.configured && !Session.isLoggedIn(c)) return
        val now = System.currentTimeMillis()
        val k = "checked_" + who(c)
        val last = if (prefs(c).contains(k)) prefs(c).getLong(k, 0L) else null
        if (last == null) {
            prefs(c).edit().putLong(k, now).commit()
            return
        }
        val trips = ArrayList<Pair<Long, Long>>()
        val saved = TripStore.loadArray(c)
        for (i in 0 until saved.length()) {
            val o = saved.getJSONObject(i)
            val owner = o.optString("email", "")
            if (owner.isEmpty() || owner == who(c)) trips.add(Pair(o.getLong("start"), o.getLong("end")))
        }
        TripStore.runningSince(c)?.let { trips.add(Pair(it, now)) }

        val holidays = Config.holidays(c)
        var leaveToday = false
        for (cutoff in pendingCutoffs(last, now)) {
            val date = dayKey(cutoff)
            if (!isOff(cutoff, holidays) && statusOn(c, date) == null) {
                if (wasWorking(cutoff, trips)) put(c, date, "Present", 0L)
                else {
                    put(c, date, "Leave", 0L)
                    if (date == dayKey(now)) leaveToday = true
                }
            }
            prefs(c).edit().putLong(k, cutoff).commit()
        }
        if (leaveToday) notifyLeave(c)
    }

    /** Wake up at the next 9:30, also when the app is closed. */
    fun schedule(c: Context) {
        val am = c.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        var at = cutoffOf(now)
        if (at <= now) at = cutoffOf(plusDays(at, 1))
        val pi = PendingIntent.getBroadcast(
            c, 930, Intent(c, AttendanceReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        try {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        } catch (e: SecurityException) {
            // Exact alarms switched off in phone settings -> may come a few minutes late
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        }
    }

    private const val NOTIF_ID = 3

    private fun notifyLeave(c: Context) {
        val nm = c.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel("leave_alert", "Leave alert", NotificationManager.IMPORTANCE_HIGH)
            )
        }
        val open = PendingIntent.getActivity(
            c, 0, Intent(c, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val time = String.format(Locale.US, "%d:%02d", CUTOFF_HOUR, CUTOFF_MINUTE)
        val text = "No trip was started by $time AM. If you are working, open the app and tap START TRIP."
        nm.notify(
            NOTIF_ID, NotificationCompat.Builder(c, "leave_alert")
                .setContentTitle("You are marked on Leave today")
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setSmallIcon(R.drawable.ic_launcher)
                .setContentIntent(open)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .build()
        )
    }
}

/** Runs at 9:30, after a phone restart, after an app update and when the clock is changed. */
class AttendanceReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val ctx = c.applicationContext
        val pending = goAsync()
        Thread {
            try {
                Attendance.schedule(ctx)
                Attendance.check(ctx)
                Sync.uploadAll(ctx)
            } catch (_: Exception) {
                // No internet: it is uploaded when the app is opened next time
            } finally {
                pending.finish()
            }
        }.start()
    }
}
