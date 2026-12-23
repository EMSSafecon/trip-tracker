package com.triptracker.app

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Date-wise report and the day expense form.
 * The screen is assets/report.html (the same page also runs in the browser from Apps Script).
 */
class ReportActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null

    private val pickPhoto = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val uri = if (r.resultCode == RESULT_OK) r.data?.data ?: cameraUri else null
        fileCallback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        fileCallback = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        web.setBackgroundColor(0xFF0F172A.toInt())
        setContentView(web)
        web.settings.javaScriptEnabled = true
        web.settings.allowFileAccess = false      // android_asset still works
        web.settings.domStorageEnabled = true     // last report is kept, so it opens at once
        web.addJavascriptInterface(Bridge(), "Android")
        web.webViewClient = object : WebViewClient() {
            // Links (Google Maps, bill photos) open outside; only our own page runs in here
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.scheme == "https") {
                    try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (_: Exception) {}
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    val dir = File(cacheDir, "bills").apply { mkdirs() }
                    val uri = FileProvider.getUriForFile(
                        this@ReportActivity, "$packageName.files", File(dir, "bill-${System.currentTimeMillis()}.jpg")
                    )
                    cameraUri = uri
                    val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
                        .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    camera.clipData = android.content.ClipData.newRawUri("bill", uri)
                    val gallery = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*")
                    pickPhoto.launch(
                        Intent.createChooser(gallery, "Bill photo").putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
                    )
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    false
                }
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.__back ? __back() : false") { if (it != "true") finish() }
            }
        })
        web.loadUrl("file:///android_asset/report.html" + if (intent.getStringExtra("tab") == "appr") "#appr" else "")
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    private inner class Bridge {
        @JavascriptInterface
        fun call(id: Int, action: String, json: String) {
            Thread {
                val res = try {
                    handle(action, JSONObject(json))
                } catch (e: Api.ApiException) {
                    if (e.authFailed) Session.clear(applicationContext)
                    JSONObject().put("ok", false).put("error", e.message)
                } catch (e: Exception) {
                    JSONObject().put("ok", false).put("error", "No internet connection. Please try again.")
                }
                runOnUiThread {
                    if (!isDestroyed) web.evaluateJavascript("__cb($id, ${JSONObject.quote(res.toString())})", null)
                }
            }.start()
        }
    }

    private fun handle(action: String, req: JSONObject): JSONObject = when (action) {
        "local" -> local()
        "map" -> {
            startActivity(
                Intent(this, MainActivity::class.java).putExtra("showTrip", req.getLong("start"))
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            )
            JSONObject().put("ok", true)
        }
        "close" -> { runOnUiThread { finish() }; JSONObject().put("ok", true) }
        "teamReport", "exportSheet", "documents", "photo" -> {
            val token = Session.token(this) ?: throw Api.ApiException("Please log in again")
            Api.call(req.put("action", action).put("token", token))
        }
        "report", "saveExpense", "linkEmployee", "carRequest", "decide", "setStatus", "editExpense" -> {
            val token = Session.token(this) ?: throw Api.ApiException("Please log in again")
            Sync.uploadAll(applicationContext)     // the sheet must have the latest trips first
            val r = try {
                Api.call(req.put("action", action).put("token", token))
            } catch (e: Api.ApiException) {
                // The day's trips went to the sheet of an older version: send them again once, then retry (the server skips copies)
                if (action == "saveExpense" && Regex("Nothing is recorded|No trip has been uploaded").containsMatchIn(e.message ?: "") &&
                    Sync.resend(applicationContext, setOf(req.optString("date"))) > 0) Api.call(req) else throw e
            }
            if (action == "report" || action == "linkEmployee") Config.save(this, r)
            // Status changed in the report for a day: keep the phone in step (already on the server)
            if (action == "setStatus" && r.optBoolean("ok")) Attendance.setDayStatus(this, req.getString("dayStatus"), req.getString("date"), synced = true)
            r
        }
        else -> throw Api.ApiException("Unknown action")
    }

    /** Everything that is on the phone itself, so the report also opens without internet. */
    private fun local(): JSONObject {
        val email = Session.email(this) ?: ""
        val trips = JSONArray()
        val arr = TripStore.loadArray(this)
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            val owner = o.optString("email", "")
            if (owner.isNotEmpty() && owner != email) continue
            val t = Sync.toUpload(o).put("synced", o.optBoolean("synced", false))
            val stops = JSONArray()
            TripStore.parseStops(o.optJSONArray("stops")).forEach { s ->
                stops.put(JSONObject().put("lat", s.lat).put("lng", s.lng).put("start", s.start).put("end", s.end))
            }
            trips.put(t.put("stops", stops))
        }
        val since = TripStore.runningSince(this)
        val cfg = Config.load(this)
        return JSONObject().put("ok", true).put("email", email).put("trips", trips)
            .put("attendance", Attendance.list(this))
            .put("tracking", since != null).put("trackingStart", since ?: 0L)
            .put("profile", cfg.opt("profile") ?: JSONObject.NULL)
            .put("holidays", cfg.optJSONArray("holidays") ?: JSONArray())
    }
}
