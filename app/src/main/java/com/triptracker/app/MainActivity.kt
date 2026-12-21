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
import android.text.InputType
import android.widget.EditText
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import java.io.File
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
    private var meterDialogOpen = false
    private var mapBig = false

    // Meter photo from the camera
    private var photoTmp: File? = null
    private var photoDone: ((String?) -> Unit)? = null
    private val takePhoto = registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val f = photoTmp
        val cb = photoDone
        photoDone = null
        cb?.invoke(if (ok && f != null) Photos.shrink(this, f) else null)
    }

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
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        showRequestedTrip(intent)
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
        askPendingEndReading()
        syncTrips()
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
            .setNegativeButton("Cancel", null)
            .show()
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
            if (TripStore.tracking) 0xFFDC2626.toInt() else 0xFF16A34A.toInt()
        )
    }

    private fun toggle() {
        if (!TripStore.tracking) {
            if (!hasFineLocation()) { ensurePerms(); return }
            askBattery()
            val last = lastEndReading()
            meterDialog(
                "Vehicle meter (start)",
                "Enter the odometer reading. Your km are taken from it." +
                        (if (last != null) "\nLast trip's end reading: ${num(last)}" else ""),
                min = null, ok = "▶ START"
            ) { odo, photo -> startTrip(odo, photo) }
        } else {
            val start = TripStore.startOdo
            if (start == null) { endTrip(null, null); return }
            meterDialog(
                "Vehicle meter (end)",
                "Start reading: ${num(start)}   •   GPS: ${String.format(Locale.US, "%.1f", TripStore.distanceM / 1000.0)} km",
                min = start, ok = "■ END"
            ) { odo, photo -> endTrip(odo, photo) }
        }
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
        v.visibility = View.VISIBLE
        v.text = when {
            TripStore.tracking -> "● On trip"
            st == "Present" -> "● Present"
            st == "Late" -> "● Late"
            st == "Leave" -> "● Leave"
            else -> "○ Not started"
        }
        v.setTextColor(when {
            TripStore.tracking || st == "Present" -> 0xFF4ADE80.toInt()
            st == "Late" -> 0xFFFBBF24.toInt()
            st == "Leave" -> 0xFFF87171.toInt()
            else -> 0xFF94A3B8.toInt()
        })
    }

    private fun startTrip(odo: Double?, photo: String?) {
        if (TripStore.tracking) return
        TripStore.begin(this, odo, photo)
        clearMap()
        ContextCompat.startForegroundService(this, Intent(this, LocationService::class.java))
        wasTracking = true
        updateButton()
        showToday()
        refresh()
    }

    private fun endTrip(odo: Double?, photo: String?) {
        if (!TripStore.tracking) return
        // End the trip first (this stops the timer), then the service
        TripStore.finish(this, auto = false, endOdo = odo, endOdoPhoto = photo)
        stopService(Intent(this, LocationService::class.java))
        wasTracking = false
        onTripEnded(auto = false)
        updateButton()
        refresh()
    }

    private fun num(v: Double) = if (v % 1.0 == 0.0) v.toLong().toString() else v.toString()

    private fun lastEndReading(): Double? {
        val arr = TripStore.loadArray(this)
        for (i in arr.length() - 1 downTo 0) {
            val o = arr.getJSONObject(i)
            if (o.has("endOdo")) return o.getDouble("endOdo")
        }
        return null
    }

    /** Trip ended by itself (back at start) -> ask the end reading now */
    private fun askPendingEndReading() {
        if (TripStore.tracking || meterDialogOpen) return
        val arr = TripStore.loadArray(this)
        for (i in arr.length() - 1 downTo 0) {
            val o = arr.getJSONObject(i)
            if (!TripStore.needsEndOdo(o)) continue
            val start = o.getDouble("startOdo")
            meterDialog(
                "Trip ended automatically",
                "${fmtDate(o.getLong("start"))}, at ${fmtTime(o.getLong("end"))}.\nStart reading: ${num(start)}   •   GPS: " +
                        String.format(Locale.US, "%.1f", o.optDouble("km", 0.0)) + " km\nPlease enter the end meter reading.",
                min = start, ok = "Save"
            ) { odo, photo ->
                TripStore.setEndOdo(this, o.getLong("start"), odo, photo)
                renderHistory()
                syncTrips()
            }
            return
        }
    }

    /** Asks the meter reading (and an optional photo). odo = null when the person has no reading. */
    private fun meterDialog(title: String, msg: String, min: Double?, ok: String, done: (Double?, String?) -> Unit) {
        val box = LinearLayout(this)
        box.orientation = LinearLayout.VERTICAL
        box.setPadding(56, 8, 56, 0)
        val input = EditText(this)
        input.inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        input.hint = "Meter reading (km)"
        val photoBtn = Button(this)
        photoBtn.text = "📷 Take meter photo"
        box.addView(input)
        box.addView(photoBtn)
        var photo: String? = null
        var finished = false
        photoBtn.setOnClickListener {
            capture { p ->
                if (p != null) {
                    Photos.delete(photo)
                    photo = p
                    photoBtn.text = "✓ Photo taken (retake)"
                }
            }
        }
        val dlg = AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(msg)
            .setView(box)
            .setPositiveButton(ok, null)
            .setNeutralButton("No reading") { _, _ ->
                finished = true
                Photos.delete(photo)
                done(null, null)
            }
            .setNegativeButton("Cancel", null)
            .create()
        dlg.setOnShowListener {
            dlg.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val v = input.text.toString().trim().toDoubleOrNull()
                input.error = when {
                    v == null || v < 0 -> "Enter the reading"
                    min != null && v < min -> "Can't be less than the start reading (${num(min)})"
                    min != null && v - min > 2000 -> "${num(v - min)} km in one trip? Please check the reading"
                    else -> null
                }
                if (input.error == null && v != null) {
                    finished = true
                    dlg.dismiss()
                    done(v, photo)
                }
            }
        }
        dlg.setOnDismissListener {
            meterDialogOpen = false
            if (!finished) Photos.delete(photo)
        }
        meterDialogOpen = true
        dlg.show()
    }

    private fun capture(done: (String?) -> Unit) {
        try {
            val dir = File(cacheDir, "bills").apply { mkdirs() }
            val f = File(dir, "odo-tmp-${System.currentTimeMillis()}.jpg")
            photoTmp = f
            photoDone = done
            takePhoto.launch(FileProvider.getUriForFile(this, "$packageName.files", f))
        } catch (e: Exception) {
            photoDone = null
            toast("Could not open the camera")
        }
    }

    /** Battery saving pauses GPS on many phones, which makes km come out lower than the meter. */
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
            askPendingEndReading()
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

        kmView.text = String.format("%.2f km", TripStore.distanceM / 1000.0)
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
            pl.outlinePaint.color = 0xFF38BDF8.toInt()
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
            t.setTextColor(0xFF94A3B8.toInt())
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
                    "${String.format("%.2f", km)} km   •   ${fmtDur(end - start)}"
            if (stops.isNotEmpty()) {
                txt += "\n⏸ ${stops.size} stops  •  ${fmtMin(stops.sumOf { it.durationMs })}  (tap to view)"
            }
            if (o.has("startOdo")) {
                txt += "\n🚗 Meter: ${num(o.getDouble("startOdo"))} → " +
                        (if (o.has("endOdo")) "${num(o.getDouble("endOdo"))} = ${num(o.getDouble("endOdo") - o.getDouble("startOdo"))} km"
                        else "end reading pending")
            }
            if (o.optBoolean("auto", false)) txt += "\n✓ Ended automatically on return to start"
            if (Api.configured) {
                txt += if (o.optBoolean("synced", false)) "\n☁ Uploaded to sheet" else "\n⏳ Waiting to upload"
            }
            tv.text = txt
            tv.setTextColor(0xFFE2E8F0.toInt())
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
            pl.outlinePaint.color = 0xFF38BDF8.toInt()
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
