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
/**
 * Day statuses (Working, Leave, WFH ...). The list and its rules come from the "Day Status" sheet
 * (sent by the server); these defaults are used until the app has received it.
 */
object DayStatus {
    data class Rule(val name: String, val needsTrip: Boolean, val countsAs: String)

    private val DEFAULTS = listOf(
        Rule("Working", true, "Present"), Rule("Transit", true, "Present"), Rule("Day Meeting", true, "Present"),
        Rule("HQ Meeting", true, "Present"), Rule("Stockist Meeting", true, "Present"),
        Rule("Work But Zero Calls", true, "Present"), Rule("In House Meeting", false, "Present"),
        Rule("WFH", false, "Present"), Rule("Off Duty", false, "Off"), Rule("Holiday", false, "Off"),
        Rule("Leave", false, "Leave"), Rule("Compensatory Leave", false, "Leave")
    )

    fun all(c: Context): List<Rule> {
        val a = Config.load(c).optJSONArray("statuses") ?: return DEFAULTS
        val out = (0 until a.length()).map { a.getJSONObject(it) }
            .map { Rule(it.optString("name"), it.optBoolean("needsTrip"), it.optString("countsAs", "Present")) }
            .filter { it.name.isNotBlank() }
        return out.ifEmpty { DEFAULTS }
    }

    fun rule(c: Context, name: String?): Rule? = all(c).firstOrNull { it.name.equals(name, ignoreCase = true) }
}

object Attendance {

    // ===== Settings (change these if needed) =====
    /** Reminder to choose the day status, if not chosen yet */
    const val REMIND_HOUR = 9
    const val REMIND_MINUTE = 0
    /** No trip started by this time (and no off / leave status chosen) = Leave */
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

    /** Sets attendance (and / or the day status) of a date; keeps what is not given */
    @Synchronized
    private fun put(c: Context, date: String, status: String?, startedAt: Long, dayStatus: String? = null, synced: Boolean = false) {
        val all = load(c)
        val key = who(c) + "|" + date
        val o = all.optJSONObject(key) ?: JSONObject().put("email", who(c)).put("date", date)
        if (status != null) o.put("status", status)
        if (startedAt > 0) o.put("startedAt", startedAt)
        if (dayStatus != null) o.put("dayStatus", dayStatus)
        o.put("synced", synced)
        all.put(key, o)
        prefs(c).edit().putString("days", all.toString()).commit()
    }

    fun dayStatus(c: Context, date: String = dayKey(System.currentTimeMillis())): String? =
        load(c).optJSONObject(who(c) + "|" + date)?.optString("dayStatus")?.ifBlank { null }

    /** The person chose today's status on the home screen */
    fun setDayStatus(c: Context, name: String, date: String = dayKey(System.currentTimeMillis()), synced: Boolean = false) {
        val r = DayStatus.rule(c, name)
        val old = statusOn(c, date)
        val att = when {
            r == null -> null
            r.countsAs == "Leave" || r.countsAs == "Off" -> r.countsAs
            !r.needsTrip -> "Present"
            old == "Leave" || old == "Off" -> null          // decided again when the trip starts
            else -> null
        }
        put(c, date, att, 0L, name, synced)
        if (r != null && (!r.needsTrip || old == null)) c.getSystemService(NotificationManager::class.java).cancel(NOTIF_ID)
    }

    private fun load(c: Context): JSONObject = try {
        JSONObject(prefs(c).getString("days", "{}") ?: "{}")
    } catch (e: Exception) {
        JSONObject()
    }

    private fun statusOn(c: Context, date: String) =
        load(c).optJSONObject(who(c) + "|" + date)?.optString("status")?.ifBlank { null }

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
            if (o.optString("status") == s.optString("status") && o.optString("dayStatus") == s.optString("dayStatus")) o.put("synced", true)
        }
        prefs(c).edit().putString("days", all.toString()).commit()
    }

    /** Called when START TRIP is pressed */
    fun onTripStart(c: Context, t: Long) {
        val date = dayKey(t)
        val old = statusOn(c, date)
        if (dayStatus(c, date) == null) put(c, date, null, 0L, "Working")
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
            val chosen = DayStatus.rule(c, dayStatus(c, date))
            if (chosen != null && !chosen.needsTrip) {
                // Leave, WFH, Off Duty ... chosen: no Leave marking, no notification
                if (statusOn(c, date) == null) put(c, date, if (chosen.countsAs == "Present") "Present" else chosen.countsAs, 0L)
            } else if (!isOff(cutoff, holidays) && statusOn(c, date) == null) {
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

    private fun timeOn(t: Long, h: Int, m: Int): Long = Calendar.getInstance().run {
        timeInMillis = t
        set(Calendar.HOUR_OF_DAY, h); set(Calendar.MINUTE, m); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        timeInMillis
    }

    /** Wake up at the next 9:00 (status reminder) and 9:30 (leave check), also when the app is closed. */
    fun schedule(c: Context) {
        val am = c.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        listOf(Triple(930, CUTOFF_HOUR, CUTOFF_MINUTE), Triple(900, REMIND_HOUR, REMIND_MINUTE)).forEach { (code, h, m) ->
            var at = timeOn(now, h, m)
            if (at <= now) at = timeOn(plusDays(at, 1), h, m)
            val pi = PendingIntent.getBroadcast(
                c, code, Intent(c, AttendanceReceiver::class.java).putExtra("kind", if (code == 900) "remind" else "check"),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
            } catch (e: SecurityException) {
                // Exact alarms switched off in phone settings -> may come a few minutes late
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
            }
        }
    }

    /**
     * 9:00 AM, every working day: everyone who has not started work yet, i.e. no status chosen, or a
     * status that needs a trip (Working ...) but no trip started. Not for Leave / WFH / Off, Sunday, holidays.
     */
    fun remind(c: Context) {
        if (Api.configured && !Session.isLoggedIn(c)) return
        val now = System.currentTimeMillis()
        if (isOff(now, Config.holidays(c)) || TripStore.runningSince(c) != null) return
        if (today(c) != null) return                               // a trip was already done, or the day is decided
        val chosen = dayStatus(c)
        val rule = DayStatus.rule(c, chosen)
        if (chosen != null && (rule == null || !rule.needsTrip)) return
        val time = String.format(Locale.US, "%d:%02d", CUTOFF_HOUR, CUTOFF_MINUTE)
        if (chosen == null) notify(c, "You have not started work today",
            "Please set your status for today: Working, Leave, WFH or other. " +
                "If you do not set a status or start a trip by $time AM, today will be marked as Leave.", pickStatus = true)
        else notify(c, "You have not started work today",
            "Your status is \"$chosen\", but no trip has been started. Tap START TRIP or change your status " +
                "by $time AM, otherwise today will be marked as Leave.")
    }

    private const val NOTIF_ID = 3

    private fun notifyLeave(c: Context) {
        val time = String.format(Locale.US, "%d:%02d", CUTOFF_HOUR, CUTOFF_MINUTE)
        val why = dayStatus(c)?.let { "your status is \"$it\"" } ?: "no status was chosen"
        notify(c, "You are marked on Leave today",
            "No trip was started by $time AM and $why. If you are working, open the app and tap START TRIP.")
    }

    /** [pickStatus]: tapping the notification opens the list of statuses directly */
    private fun notify(c: Context, title: String, text: String, pickStatus: Boolean = false) {
        val nm = c.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel("leave_alert", "Attendance", NotificationManager.IMPORTANCE_HIGH)
            )
        }
        val open = PendingIntent.getActivity(
            c, 0, Intent(c, MainActivity::class.java).putExtra("pickStatus", pickStatus)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        nm.notify(
            NOTIF_ID, NotificationCompat.Builder(c, "leave_alert")
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setSmallIcon(R.drawable.ic_notification).setColor(0xFF00795A.toInt())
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
                if (i.getStringExtra("kind") == "remind") Attendance.remind(ctx) else Attendance.check(ctx)
                Sync.uploadAll(ctx)
            } catch (_: Exception) {
                // No internet: it is uploaded when the app is opened next time
            } finally {
                pending.finish()
            }
        }.start()
    }
}
