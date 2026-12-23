package com.triptracker.app

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Geocoder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.net.Uri
import android.provider.Settings
import android.preference.PreferenceManager
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import org.osmdroid.config.Configuration
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker
import org.osmdroid.views.overlay.Polyline
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private lateinit var map: MapView
    private lateinit var btn: Button
    private lateinit var kmView: TextView
    private lateinit var timeView: TextView
    private lateinit var stopInfo: TextView
    private lateinit var history: LinearLayout

    private val handler = Handler(Looper.getMainLooper())
    private var line: Polyline? = null
    private val liveStopMarkers = ArrayList<Marker>()
    private var liveStopsDrawn = -1
    private var wasTracking = false
    private var mapBig = false


    private val tick = object : Runnable {
        override fun run() {
            refresh()
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Not logged in -> show the login screen first (but never interrupt a running trip)
        if (Api.configured && !Session.isLoggedIn(this) && !TripStore.tracking && !TripStore.hasLiveTrip(this)) {
            openLogin()
            return
        }
        Configuration.getInstance().load(this, PreferenceManager.getDefaultSharedPreferences(this))
        Configuration.getInstance().userAgentValue = packageName
        setContentView(R.layout.activity_main)

        map = findViewById(R.id.map)
        map.setTileSource(TileSourceFactory.MAPNIK)
        map.setMultiTouchControls(true)
        map.controller.setZoom(5.0)
        map.controller.setCenter(GeoPoint(22.97, 78.65))

        btn = findViewById(R.id.btn)
        kmView = findViewById(R.id.km)
        timeView = findViewById(R.id.time)
        stopInfo = findViewById(R.id.stopInfo)
        history = findViewById(R.id.history)

        btn.setOnClickListener { toggle() }
        findViewById<View>(R.id.mapTap).setOnClickListener { setMapBig(true) }
        findViewById<View>(R.id.mapClose).setOnClickListener { setMapBig(false) }
        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (mapBig) setMapBig(false) else { isEnabled = false; onBackPressedDispatcher.onBackPressed() }
            }
        })
        findViewById<Button>(R.id.report).setOnClickListener {
            startActivity(Intent(this, ReportActivity::class.java))
        }
        findViewById<Button>(R.id.bg).setOnClickListener { requestBackground() }
        val ver = findViewById<TextView>(R.id.version)
        ver.text = "v${BuildConfig.VERSION_CODE}  •  Update check"
        ver.setOnClickListener {
            if (TripStore.tracking) toast("Updates are paused during a trip. End the trip first.")
            else Updater.check(this, manual = true)
        }

        findViewById<TextView>(R.id.account).setOnClickListener { askLogout() }
        updateAccount()

        ensurePerms()

        // A trip was left unfinished because the phone/app was closed -> resume it
        if (!TripStore.tracking && TripStore.hasLiveTrip(this) && hasFineLocation()) {
            if (TripStore.restoreLive(this)) {
                ContextCompat.startForegroundService(this, Intent(this, LocationService::class.java))
                toast("Unfinished trip resumed")
            }
        }
        wasTracking = TripStore.tracking
        renderHistory()
        showRequestedTrip(intent)
        openFromNotification(intent)
        askStatus(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        showRequestedTrip(intent)
        openFromNotification(intent)
        askStatus(intent)
    }

    /** "See route on map" in the report */
    private fun showRequestedTrip(i: Intent?) {
        val start = i?.getLongExtra("showTrip", 0L) ?: 0L
        if (start == 0L) return
        i?.removeExtra("showTrip")
        if (TripStore.tracking) { toast("End the running trip to see old routes"); return }
        val arr = TripStore.loadArray(this)
        for (n in 0 until arr.length()) {
            val o = arr.getJSONObject(n)
            if (o.optLong("start") == start) { map.post { showTrip(o, showList = false) }; return }
        }
    }

    override fun onResume() {
        super.onResume()
        map.onResume()
        updateButton()
        handler.post(tick)
        if (!TripStore.tracking) Updater.check(this)
        updateAccount()
        Attendance.schedule(this)
        Attendance.check(this)
        showToday()
        syncTrips()
        Push.register(this)
        checkNotifications()
        loadBadge()
    }

    /** Notifications switched off for this app -> show a banner that opens the setting */
    private fun checkNotifications() {
        val v = findViewById<TextView>(R.id.notifOff)
        val on = androidx.core.app.NotificationManagerCompat.from(this).areNotificationsEnabled()
        v.visibility = if (on) View.GONE else View.VISIBLE
        v.setOnClickListener {
            try {
                startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            } catch (e: Exception) {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            }
        }
    }

    /** "Report & Expense  •  3" when 3 items wait for this person's approval */
    private fun loadBadge() {
        val token = Session.token(this) ?: return
        Thread {
            val n = try { Api.call(JSONObject().put("action", "inbox").put("token", token)).optInt("waiting", 0) } catch (e: Exception) { -1 }
            if (n < 0) return@Thread
            runOnUiThread {
                if (!isDestroyed) findViewById<Button>(R.id.report).text = if (n > 0) "📊 Approvals  •  $n" else "📊 Report & Expense"
            }
        }.start()
    }

    /** Tapped a notification: open the report (or the approvals) */
    private fun openFromNotification(i: Intent?) {
        val open = i?.getStringExtra("open") ?: return
        i.removeExtra("open")
        if (open.isNotBlank()) startActivity(Intent(this, ReportActivity::class.java).putExtra("tab", open))
    }

    /** Tapped the 9:00 reminder: show the list of statuses, if today's is still not chosen */
    private fun askStatus(i: Intent?) {
        if (i?.getBooleanExtra("pickStatus", false) != true) return
        i.removeExtra("pickStatus")
        btn.post {
            if (!isFinishing && !isDestroyed && !TripStore.tracking && Attendance.dayStatus(this) == null) pickStatus(startAfter = false)
        }
    }

    private fun openLogin() {
        startActivity(Intent(this, LoginActivity::class.java))
        finish()
    }

    private fun updateAccount() {
        val v = findViewById<TextView>(R.id.account)
        val e = Session.email(this)
        v.text = when {
            !Api.configured -> "Offline mode (Google Sheet not set up)"
            e != null -> "$e  •  Logout"
            else -> "Not logged in — finish the trip, then log in"
        }
    }

    private fun askLogout() {
        if (!Session.isLoggedIn(this)) {
            if (!TripStore.tracking && Api.configured) openLogin()
            return
        }
        if (TripStore.tracking) { toast("End the trip before logging out"); return }
        AlertDialog.Builder(this)
            .setTitle("Log out?")
            .setMessage("Logged in as ${Session.email(this)}.\nTrips not uploaded yet will upload when this person logs in again.")
            .setPositiveButton("Log out") { _, _ ->
                Session.clear(this)
                openLogin()
            }
            .setNeutralButton("Test notification") { _, _ -> testNotification() }
            .setNegativeButton("Cancel", null)
            .show()
    }

    /** Asks the server to send a push to this phone, and shows a full check: server, this phone, the approver */
    private fun testNotification() {
        if (!Push.ready(this)) {
            report("✗ This app was built without Firebase.\nAdd the GOOGLE_SERVICES_JSON secret on GitHub, build again and install the new app (Part B of NOTIFICATIONS-SETUP.md).")
            return
        }
        val token = Session.token(this) ?: return
        val on = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        toast("Checking notifications…")
        Push.token { push ->
            Thread {
                val msg = if (push == null) "✗ This phone could not get a Firebase token. Check internet and Google Play services, then retry." else try {
                    val r = Api.call(JSONObject().put("action", "pushTest").put("token", token).put("push", push))
                    if (r.optBoolean("ok")) r.optString("report") else "✗ " + r.optString("error")
                } catch (e: Exception) { "✗ " + (e.message ?: "No internet") }
                val all = (if (on) "✓ App has notification permission\n" else "✗ Notifications are OFF for this app: allow them in phone Settings ▸ Apps ▸ Wellcon Expense ▸ Notifications\n") + msg
                runOnUiThread { report(all) }
            }.start()
        }
    }

    private fun report(text: String) {
        if (isFinishing) return
        AlertDialog.Builder(this).setTitle("Notification check").setMessage(text).setPositiveButton("OK", null).show()
    }

    /** Upload finished trips to the Google Sheet (in the background). */
    private fun syncTrips() {
        Sync.start(this) { uploaded, error ->
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                if (uploaded > 0) toast("$uploaded trip(s) uploaded to Google Sheet")
                if (!Session.isLoggedIn(this) && !TripStore.tracking && Api.configured) {
                    toast(error ?: "Please log in again")
                    openLogin()
                    return@runOnUiThread
                }
                renderHistory()
            }
        }
    }

    override fun onPause() {
        super.onPause()
        map.onPause()
        handler.removeCallbacks(tick)
    }

    private fun hasFineLocation() =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED

    private fun ensurePerms() {
        val need = ArrayList<String>()
        if (!hasFineLocation()) need.add(Manifest.permission.ACCESS_FINE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) need.add(Manifest.permission.POST_NOTIFICATIONS)
        if (need.isNotEmpty()) ActivityCompat.requestPermissions(this, need.toTypedArray(), 1)
    }

    private fun requestBackground() {
        if (Build.VERSION.SDK_INT >= 29 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(
                this, arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), 2
            )
            toast("Choose \"Allow all the time\"")
        } else {
            toast("Background location is already allowed")
        }
    }

    private fun updateButton() {
        btn.text = if (TripStore.tracking) "■ END TRIP" else "▶ START TRIP"
        btn.backgroundTintList = android.content.res.ColorStateList.valueOf(
            if (TripStore.tracking) 0xFFDC2626.toInt() else 0xFF008A63.toInt()
        )
    }

    private fun toggle() {
        if (TripStore.tracking) { endTrip(); return }
        if (!hasFineLocation()) { ensurePerms(); return }
        askBattery()
        val st = DayStatus.rule(this, Attendance.dayStatus(this))
        when {
            st == null -> pickStatus(startAfter = true)          // status not chosen yet: choose, then start
            !st.needsTrip -> AlertDialog.Builder(this)
                .setTitle("Today is ${st.name}")
                .setMessage("A trip is not needed for ${st.name}. Change today's status to start a trip?")
                .setPositiveButton("Change status") { _, _ -> pickStatus(startAfter = true) }
                .setNegativeButton("Cancel", null)
                .show()
            else -> startTrip()
        }
    }

    /** Today's status: Working, Leave, WFH ... (list from the "Day Status" sheet) */
    private fun pickStatus(startAfter: Boolean) {
        if (TripStore.tracking && !startAfter) { toast("A trip is running. Today is a working day."); return }
        val list = DayStatus.all(this)
        val names = list.map { it.name }.toTypedArray()
        val cur = names.indexOfFirst { it == (Attendance.dayStatus(this) ?: if (startAfter) "Working" else "") }
        AlertDialog.Builder(this)
            .setTitle("Today's status")
            .setSingleChoiceItems(names, cur) { d, which ->
                d.dismiss()
                val r = list[which]
                Attendance.setDayStatus(this, r.name)
                showToday()
                syncTrips()
                if (startAfter && r.needsTrip) startTrip()
                else if (startAfter) toast("${r.name} saved. No trip needed today.")
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    /** Small map on the home screen; big when tapped (history is hidden then) */
    private fun setMapBig(big: Boolean) {
        mapBig = big
        val card = findViewById<View>(R.id.mapCard)
        val lp = card.layoutParams as LinearLayout.LayoutParams
        lp.height = if (big) 0 else (150 * resources.displayMetrics.density).toInt()
        lp.weight = if (big) 1f else 0f
        card.layoutParams = lp
        findViewById<View>(R.id.mapTap).visibility = if (big) View.GONE else View.VISIBLE
        findViewById<View>(R.id.mapClose).visibility = if (big) View.VISIBLE else View.GONE
        findViewById<View>(R.id.histHead).visibility = if (big) View.GONE else View.VISIBLE
        findViewById<View>(R.id.histScroll).visibility = if (big) View.GONE else View.VISIBLE
        map.post { map.invalidate() }
    }

    private fun showToday() {
        val v = findViewById<TextView>(R.id.today)
        val st = Attendance.today(this)
        val ds = Attendance.dayStatus(this)
        v.visibility = View.VISIBLE
        v.text = when {
            TripStore.tracking -> "● On trip  ▾"
            ds != null -> "● $ds" + (if (st == "Late") " (Late)" else "") + "  ▾"
            st == "Leave" -> "● Leave  ▾"
            else -> "○ Choose status  ▾"
        }
        v.setOnClickListener { pickStatus(startAfter = false) }
        v.setTextColor(when {
            st == "Leave" || st == "Off" -> 0xFFC62828.toInt()
            ds == null && !TripStore.tracking -> 0xFF5B6865.toInt()
            TripStore.tracking || st == "Present" || ds != null -> 0xFF00795A.toInt()
            st == "Late" -> 0xFF945200.toInt()
            st == "Leave" -> 0xFFC62828.toInt()
            else -> 0xFF5B6865.toInt()
        })
    }

    private fun startTrip() {
        if (TripStore.tracking) return
        TripStore.begin(this)
        clearMap()
        ContextCompat.startForegroundService(this, Intent(this, LocationService::class.java))
        wasTracking = true
        updateButton()
        showToday()
        refresh()
    }

    private fun endTrip() {
        if (!TripStore.tracking) return
        // End the trip first (this stops the timer), then the service
        TripStore.finish(this, auto = false)
        stopService(Intent(this, LocationService::class.java))
        wasTracking = false
        onTripEnded(auto = false)
        updateButton()
        refresh()
    }

    /** Battery saving pauses GPS on many phones, which makes km come out lower than the real distance. */
    private fun askBattery() {
        val pm = getSystemService(PowerManager::class.java)
        if (pm.isIgnoringBatteryOptimizations(packageName)) return
        val p = getSharedPreferences("ui", MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (now - p.getLong("batteryAsked", 0L) < 3 * 86400_000L) return
        p.edit().putLong("batteryAsked", now).apply()
        try {
            startActivity(
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))
            )
        } catch (_: Exception) {}
    }

    private fun onTripEnded(auto: Boolean) {
        renderHistory()
        syncTrips()
        if (auto) {
            toast("Back at the starting point — trip ended automatically")
        }
        // Show the trip that just ended on the map, with its stops
        val arr = TripStore.loadArray(this)
        if (arr.length() > 0) showTrip(arr.getJSONObject(arr.length() - 1), showList = TripStore.stops.isNotEmpty())
    }

    private fun clearMap() {
        map.overlays.clear()
        line = null
        liveStopMarkers.clear()
        liveStopsDrawn = -1
        map.invalidate()
    }

    private fun refresh() {
        // The service ended the trip automatically (returned to start point)
        if (wasTracking && !TripStore.tracking) {
            wasTracking = false
            updateButton()
            onTripEnded(auto = TripStore.lastAutoEnded)
        }

        kmView.text = String.format("%.1f km", TripStore.distanceM / 1000.0)
        timeView.text = fmtDur(TripStore.elapsedMs())

        if (TripStore.tracking) {
            val cur = TripStore.currentStop
            val n = TripStore.stops.size
            val txt = when {
                !TripStore.departed -> "Waiting — km will count after you move 100 m from the start point"
                cur != null -> "⏸ Stopped here for ${fmtMin(cur.durationMs)} (since ${fmtTime(cur.start)})" +
                        if (n > 1) "  •  $n stops in total" else ""
                n > 0 -> "$n stops so far  •  Total ${fmtMin(TripStore.stops.sumOf { it.durationMs })}"
                else -> ""
            }
            stopInfo.text = txt
            stopInfo.visibility = if (txt.isEmpty()) View.GONE else View.VISIBLE
            if (TripStore.points.isNotEmpty()) drawLive()
        } else {
            stopInfo.visibility = View.GONE
        }
    }

    private fun drawLive() {
        val pts = TripStore.points.map { GeoPoint(it.lat, it.lng) }
        if (line == null) {
            val pl = Polyline()
            pl.outlinePaint.strokeWidth = 12f
            pl.outlinePaint.color = 0xFF00795A.toInt()
            map.overlays.add(pl)
            line = pl
        }
        line!!.setPoints(pts)

        // Stop markers (redrawn only when they change)
        val stops = TripStore.stops
        if (stops.size != liveStopsDrawn) {
            for (m in liveStopMarkers) map.overlays.remove(m)
            liveStopMarkers.clear()
            stops.forEachIndexed { idx, s ->
                liveStopMarkers.add(addMarker(GeoPoint(s.lat, s.lng), "Stop ${idx + 1}", ""))
            }
            liveStopsDrawn = stops.size
        }
        stops.forEachIndexed { idx, s ->
            if (idx < liveStopMarkers.size) liveStopMarkers[idx].snippet = stopLine(s)
        }

        if (pts.isNotEmpty()) map.controller.animateTo(pts[pts.size - 1])
        map.invalidate()
    }

    private fun renderHistory() {
        history.removeAllViews()
        val arr = TripStore.loadArray(this)
        if (arr.length() == 0) {
            val t = TextView(this)
            t.text = "No saved trips yet"
            t.setTextColor(0xFF5B6865.toInt())
            t.setPadding(28, 28, 28, 28)
            history.addView(t)
            return
        }
        for (idx in arr.length() - 1 downTo 0) {
            val o = arr.getJSONObject(idx)
            val km = o.getDouble("km")
            val start = o.getLong("start")
            val end = o.getLong("end")
            val stops = TripStore.parseStops(o.optJSONArray("stops"))
            val tv = TextView(this)
            var txt = "${fmtDate(start)}\n${fmtTime(start)} → ${fmtTime(end)}   •   " +
                    "${Math.round(km)} km   •   ${fmtDur(end - start)}"
            if (stops.isNotEmpty()) {
                txt += "\n⏸ ${stops.size} stops  •  ${fmtMin(stops.sumOf { it.durationMs })}  (tap to view)"
            }
            if (o.optBoolean("auto", false)) txt += "\n✓ Ended automatically on return to start"
            if (Api.configured) {
                txt += if (o.optBoolean("synced", false)) "\n☁ Uploaded to sheet" else "\n⏳ Waiting to upload"
            }
            tv.text = txt
            tv.setTextColor(0xFF0B0F0E.toInt())
            tv.textSize = 14.5f
            tv.setLineSpacing(4f, 1f)
            tv.setPadding(40, 30, 40, 30)
            tv.setBackgroundResource(R.drawable.card_bg)
            tv.setOnClickListener { showTrip(o, showList = true) }
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.topMargin = 16
            history.addView(tv, lp)
        }
    }

    private fun showTrip(o: JSONObject, showList: Boolean) {
        if (TripStore.tracking) return
        setMapBig(true)
        clearMap()
        val pts = o.getJSONArray("pts")
        val geo = ArrayList<GeoPoint>()
        for (i in 0 until pts.length()) {
            val p = pts.getJSONArray(i)
            geo.add(GeoPoint(p.getDouble(0), p.getDouble(1)))
        }
        val stops = TripStore.parseStops(o.optJSONArray("stops"))
        if (geo.isEmpty() && stops.isEmpty()) return

        if (geo.size >= 2) {
            val pl = Polyline()
            pl.outlinePaint.strokeWidth = 12f
            pl.outlinePaint.color = 0xFF00795A.toInt()
            pl.setPoints(geo)
            map.overlays.add(pl)
            map.zoomToBoundingBox(pl.bounds, true, 60)
        } else if (geo.isNotEmpty()) {
            map.controller.setZoom(16.0)
            map.controller.setCenter(geo[0])
        }
        if (geo.isNotEmpty()) {
            addMarker(geo[0], "Start", fmtTime(o.getLong("start")))
            addMarker(geo[geo.size - 1], "End", fmtTime(o.getLong("end")))
        }
        stops.forEachIndexed { idx, s ->
            addMarker(GeoPoint(s.lat, s.lng), "Stop ${idx + 1}", stopLine(s))
        }
        map.invalidate()

        if (showList && stops.isNotEmpty()) showStopsDialog(stops)
    }

    private fun stopLine(s: Stop) =
        "${fmtTime(s.start)} – ${fmtTime(s.end)}  (stopped ${fmtMin(s.durationMs)})"

    /** Show where and how long the user stopped; look up place names in the background */
    private fun showStopsDialog(stops: List<Stop>) {
        val names = arrayOfNulls<String>(stops.size)
        fun build(): String {
            val sb = StringBuilder()
            stops.forEachIndexed { i, s ->
                sb.append("${i + 1}. ${stopLine(s)}\n")
                sb.append("    📍 ").append(names[i] ?: String.format("%.5f, %.5f", s.lat, s.lng)).append("\n\n")
            }
            sb.append("Total stopped: ${fmtMin(stops.sumOf { it.durationMs })}")
            return sb.toString()
        }
        val dlg = AlertDialog.Builder(this)
            .setTitle("Stops (${stops.size})")
            .setMessage(build())
            .setPositiveButton("OK", null)
            .show()

        if (!Geocoder.isPresent()) return
        Thread {
            val gc = Geocoder(this, Locale.getDefault())
            stops.forEachIndexed { i, s ->
                try {
                    @Suppress("DEPRECATION")
                    val list = gc.getFromLocation(s.lat, s.lng, 1)
                    val a = list?.firstOrNull()
                    if (a != null) {
                        names[i] = a.getAddressLine(0) ?: listOfNotNull(a.subLocality, a.locality).joinToString(", ")
                    }
                } catch (_: Exception) {}
            }
            runOnUiThread { if (dlg.isShowing) dlg.setMessage(build()) }
        }.start()
    }

    private fun addMarker(p: GeoPoint, title: String, snippet: String): Marker {
        val m = Marker(map)
        m.position = p
        m.title = title
        m.snippet = snippet
        m.setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
        map.overlays.add(m)
        return m
    }

    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()

    private fun fmtDur(ms: Long): String {
        val s = ms / 1000
        return String.format("%02d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
    }

    private fun fmtMin(ms: Long) = LocationService.fmtMin(ms)
    private fun fmtTime(t: Long) = SimpleDateFormat("hh:mm a", Locale.getDefault()).format(Date(t))
    private fun fmtDate(t: Long) = SimpleDateFormat("dd MMM yyyy", Locale.getDefault()).format(Date(t))
}
