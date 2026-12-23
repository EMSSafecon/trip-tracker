package com.triptracker.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

/**
 * Push notifications (Firebase Cloud Messaging), like WhatsApp:
 * approvers get "Expense for approval", employees get "Approved / Rejected".
 * Works only when the app was built with google-services.json; otherwise it does nothing.
 */
object Push {
    private fun prefs(c: Context) = c.getSharedPreferences("push", Context.MODE_PRIVATE)

    fun ready(c: Context) = try { FirebaseApp.getApps(c).isNotEmpty() } catch (e: Throwable) { false }

    /** Called when the app opens: sends this phone's token to the server (once a day, or when it changed) */
    fun register(c: Context) {
        if (!ready(c) || !Session.isLoggedIn(c)) return
        try {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { t -> if (t != null) send(c.applicationContext, t, force = false) }
        } catch (e: Throwable) {}
    }

    /** This phone's token, given to [done] on the main thread (null if Firebase could not give one) */
    fun token(done: (String?) -> Unit) {
        try {
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { t -> done(t) }
                .addOnFailureListener { done(null) }
        } catch (e: Throwable) { done(null) }
    }

    fun send(c: Context, push: String, force: Boolean) {
        val who = Session.token(c) ?: return   // per login: a new login is a new session row on the server
        val p = prefs(c)
        val same = p.getString("sent", "") == "$who|$push"
        if (!force && same && System.currentTimeMillis() - p.getLong("at", 0L) < 86400_000L) return
        Thread {
            try {
                val token = Session.token(c) ?: return@Thread
                Api.call(JSONObject().put("action", "pushToken").put("token", token).put("push", push))
                p.edit().putString("sent", "$who|$push").putLong("at", System.currentTimeMillis()).apply()
            } catch (e: Exception) {
                // tried again next time the app opens
            }
        }.start()
    }

    fun show(c: Context, title: String, body: String, open: String) {
        val nm = c.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel("approvals", "Approvals and updates", NotificationManager.IMPORTANCE_HIGH)
            )
        }
        val id = (System.currentTimeMillis() % 100000).toInt() + 100
        val tap = PendingIntent.getActivity(
            c, id, Intent(c, MainActivity::class.java).putExtra("open", open)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        nm.notify(
            id, NotificationCompat.Builder(c, "approvals")
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setSmallIcon(R.drawable.ic_notification).setColor(0xFF00795A.toInt())
                .setContentIntent(tap)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .build()
        )
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        Push.send(applicationContext, token, force = true)
    }

    override fun onMessageReceived(m: RemoteMessage) {
        val d = m.data
        Push.show(applicationContext, d["title"] ?: "Wellcon Expense", d["body"] ?: "", d["open"] ?: "")
    }
}
