package com.triptracker.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority

/** Foreground service: keeps capturing location in the background (screen off or app closed). */
class LocationService : Service() {

    private lateinit var client: FusedLocationProviderClient
    private lateinit var callback: LocationCallback
    private var requested = false
    /** Keeps the CPU awake during a trip, so phones don't pause GPS (pauses make km too low) */
    private var wake: PowerManager.WakeLock? = null

    override fun onCreate() {
        super.onCreate()
        client = LocationServices.getFusedLocationProviderClient(this)
        callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                for (loc in result.locations) handle(loc)
            }
        }
    }

    private fun handle(loc: Location) {
        if (!TripStore.tracking) { stopTracking(); return }
        if (loc.accuracy > 50f) return
        val reachedStart = TripStore.add(this, loc.latitude, loc.longitude, loc.accuracy, System.currentTimeMillis())
        if (reachedStart) {
            TripStore.finish(this, auto = true)
            showEndedNotif()
            Sync.start(this)   // send the trip to the Google Sheet
            stopTracking()
            return
        }
        updateNotif()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startForeground(1, buildNotif())
        } catch (e: Exception) {
            // Not allowed to start a location service from the background
            stopSelf()
            return START_NOT_STICKY
        }
        // Android restarted the service after killing the app -> restore the unfinished trip
        if (!TripStore.tracking && !TripStore.restoreLive(this)) {
            stopTracking()
            return START_NOT_STICKY
        }

        if (wake == null) {
            wake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TripTracker:trip").apply {
                    setReferenceCounted(false)
                    acquire(16 * 3600_000L)
                }
        }
        if (!requested) {
            val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 5000L)
                .setMinUpdateIntervalMillis(3000L)
                .build()
            try {
                client.requestLocationUpdates(req, callback, mainLooper)
                requested = true
            } catch (e: SecurityException) {
                // permission not granted
            }
        }
        return START_STICKY
    }

    private fun stopTracking() {
        if (requested) client.removeLocationUpdates(callback)
        requested = false
        releaseWake()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        if (requested) client.removeLocationUpdates(callback)
        requested = false
        releaseWake()
        super.onDestroy()
    }

    private fun releaseWake() {
        wake?.let { if (it.isHeld) it.release() }
        wake = null
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun channelId(): String {
        val id = "trip_tracking"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(id, "Trip Tracking", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
        }
        return id
    }

    private fun openAppIntent() = PendingIntent.getActivity(
        this, 0, Intent(this, MainActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    private fun buildNotif(): Notification {
        val km = String.format("%.1f", TripStore.distanceM / 1000.0)
        val stop = TripStore.currentStop
        val text = if (stop != null)
            "Distance: $km km  •  Stopped here for ${fmtMin(stop.durationMs)}"
        else "Distance: $km km  •  Stops: ${TripStore.stops.size}"
        return NotificationCompat.Builder(this, channelId())
            .setContentTitle("Trip in progress")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_notification).setColor(0xFF00795A.toInt())
            .setContentIntent(openAppIntent())
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
    }

    private fun updateNotif() {
        getSystemService(NotificationManager::class.java).notify(1, buildNotif())
    }

    private fun showEndedNotif() {
        val km = String.format("%.1f", TripStore.distanceM / 1000.0)
        val n = NotificationCompat.Builder(this, channelId())
            .setContentTitle("Trip ended automatically")
            .setContentText("Back at the starting point  •  $km km  •  ${TripStore.stops.size} stops")
            .setSmallIcon(R.drawable.ic_notification).setColor(0xFF00795A.toInt())
            .setContentIntent(openAppIntent())
            .setAutoCancel(true)
            .build()
        getSystemService(NotificationManager::class.java).notify(2, n)
    }

    companion object {
        fun fmtMin(ms: Long): String {
            val m = ms / 60000
            return if (m >= 60) "${m / 60} h ${m % 60} min" else "$m min"
        }
    }
}
