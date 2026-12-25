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
 * Only what the person chose (or a trip they started) is saved. Nothing is marked automatically:
 * no status and no trip = nothing is saved for that day, not even Leave.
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
    /** A trip started after this time = Late */
    const val CUTOFF_HOUR = 9
    const val CUTOFF_MINUTE = 30
    /** No reminder and no Late on this weekday */
    const val WEEKLY_OFF = Calendar.SUNDAY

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

    fun isOff(cutoff: Long, holidays: Set<String>): Boolean {
        val c = Calendar.getInstance()
        c.timeInMillis = cutoff
        return c.get(Calendar.DAY_OF_WEEK) == WEEKLY_OFF || dayKey(cutoff) in holidays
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
            old == "Leave" || old == "Off" -> ""            // changed to a working status: decided when the trip starts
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

    /** Older versions marked Leave by themselves at 9:30. Drops such entries from this phone; a Leave the person chose stays. */
    @Synchronized
    fun removeAutoLeave(c: Context) {
        val all = load(c)
        var changed = false
        for (k in all.keys().asSequence().toList()) {
            val o = all.getJSONObject(k)
            if (o.optString("status") != "Leave") continue
            val ds = o.optString("dayStatus")
            if (ds.isBlank()) all.remove(k)
            else if (DayStatus.rule(c, ds)?.countsAs.let { it == null || it == "Leave" }) continue
            else o.remove("status")
            changed = true
        }
        if (changed) prefs(c).edit().putString("days", all.toString()).commit()
    }

    private fun timeOn(t: Long, h: Int, m: Int): Long = Calendar.getInstance().run {
        timeInMillis = t
        set(Calendar.HOUR_OF_DAY, h); set(Calendar.MINUTE, m); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        timeInMillis
    }

    /** Wake up at the next 9:00 (status reminder), also when the app is closed. */
    fun schedule(c: Context) {
        val am = c.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        var at = timeOn(now, REMIND_HOUR, REMIND_MINUTE)
        if (at <= now) at = timeOn(plusDays(at, 1), REMIND_HOUR, REMIND_MINUTE)
        val pi = PendingIntent.getBroadcast(
            c, 900, Intent(c, AttendanceReceiver::class.java).putExtra("kind", "remind"),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        try {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        } catch (e: SecurityException) {
            // Exact alarms switched off in phone settings -> may come a few minutes late
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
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
        if (chosen == null) notify(c, "You have not started work today",
            "Please set your status for today: Working, Leave, WFH or other. " +
                "If you do not choose a status, nothing will be saved for today.", pickStatus = true)
        else notify(c, "You have not started work today",
            "Your status is \"$chosen\", but no trip has been started. Tap START TRIP, " +
                "or change your status if you are not working today.")
    }

    private const val NOTIF_ID = 3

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

/** Runs at 9:00, after a phone restart, after an app update and when the clock is changed. */
class AttendanceReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val ctx = c.applicationContext
        val pending = goAsync()
        Thread {
            try {
                Attendance.schedule(ctx)
                Attendance.removeAutoLeave(ctx)
                if (i.getStringExtra("kind") == "remind") Attendance.remind(ctx)
                Sync.uploadAll(ctx)
            } catch (_: Exception) {
                // No internet: it is uploaded when the app is opened next time
            } finally {
                pending.finish()
            }
        }.start()
    }
}
