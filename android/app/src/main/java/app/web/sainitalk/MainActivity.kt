package app.web.sainitalk

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONArray
import org.json.JSONObject

/** Saini Talk itself is the web app (web/), always the newest one. Around it: notifications, siren, ringing, sharing. */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private var files: ValueCallback<Array<Uri>>? = null
    private var asking: Pair<PermissionRequest, List<String>>? = null
    private var toOpen = ""
    private var sharedText = ""
    private var sharedFiles = listOf<Uri>()
    private var inCall = false
    private val speaker by lazy { Speaker(applicationContext) }

    private val pick = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r -> files?.onReceiveValue(chosen(r.data).takeIf { r.resultCode == RESULT_OK }); files = null }
    private val media = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { answerPage() }
    private val notifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) token() else js("onNativePush", "") }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        Push.channels(this)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this).apply {
            setBackgroundColor(ContextCompat.getColor(context, R.color.bar))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false // a call rings before anything is touched
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            addJavascriptInterface(Bridge(), "SainiNative")
            webViewClient = Client(); webChromeClient = Chrome()
        }
        setContentView(web)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) { override fun handleOnBackPressed() { if (web.canGoBack()) web.goBack() else moveTaskToBack(true) } })
        Sirens.onEnd = { js("onNativeSirenEnd", it) }
        take(intent)
        if (b == null || web.restoreState(b) == null) web.loadUrl(BuildConfig.HOME)
    }
    override fun onSaveInstanceState(b: Bundle) { super.onSaveInstanceState(b); web.saveState(b) }
    override fun onNewIntent(i: Intent) { super.onNewIntent(i); setIntent(i); if (take(i)) js("onNativeOpen", "") }
    override fun onStart() { super.onStart(); visible = true }
    override fun onStop() { visible = false; if (!inCall && Build.VERSION.SDK_INT >= 27) setShowWhenLocked(false); super.onStop() }
    override fun onDestroy() { Sirens.onEnd = null; speaker.end(); stopService(Intent(this, CallService::class.java)); web.destroy(); super.onDestroy() }

    /** A tapped notification, a ringing call, or something shared from another app. */
    private fun take(i: Intent): Boolean {
        if (i.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return false
        if (i.getBooleanExtra("call", false) && Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true); setTurnScreenOn(true)
            web.postDelayed({ if (!inCall && Ringing.now == null) setShowWhenLocked(false) }, 20_000) // nothing rings after all: the chats stay behind the lock
        }
        i.getStringExtra("group")?.let { toOpen = it; return true }
        if (i.action != Intent.ACTION_SEND && i.action != Intent.ACTION_SEND_MULTIPLE) return false
        sharedText = i.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        // Only what other apps offer: never this app's own files.
        sharedFiles = (if (i.action == Intent.ACTION_SEND) listOfNotNull(IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java))
            else IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()).filter { it.scheme == "content" && it.authority?.startsWith(packageName) != true }
        return true
    }
    private fun js(name: String, value: String) = runOnUiThread { web.evaluateJavascript("window.$name && window.$name(${JSONObject.quote(value)})", null) }
    private fun token() = Push.token { js("onNativePush", it) }
    private fun mayNotify() = getSystemService(NotificationManager::class.java).areNotificationsEnabled()

    /** What the web app can ask for: window.SainiNative, see web/src/native.ts. Only our own page is ever loaded here. */
    private inner class Bridge {
        @JavascriptInterface fun askPush() = runOnUiThread {
            if (Build.VERSION.SDK_INT >= 33 && !mayNotify()) notifications.launch(Manifest.permission.POST_NOTIFICATIONS) else if (mayNotify()) token() else js("onNativePush", "")
        }
        @JavascriptInterface fun mayPush() = mayNotify()
        @JavascriptInterface fun stopPush() { if (!BuildConfig.DEBUG) FirebaseMessaging.getInstance().run { isAutoInitEnabled = false; deleteToken() } }
        /** Android 14 may keep a siren or call from opening over the lock screen until this is allowed. */
        @JavascriptInterface fun mayFillScreen() = Build.VERSION.SDK_INT < 34 || getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
        @JavascriptInterface fun askFillScreen() = runOnUiThread { if (Build.VERSION.SDK_INT >= 34) runCatching { startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName"))) } }
        @JavascriptInterface fun chat(group: String) { chat = group; if (group.isNotEmpty() && visible) Push.clear(this@MainActivity, group) }
        @JavascriptInterface fun clear(tag: String) = Push.clear(this@MainActivity, tag)
        @JavascriptInterface fun siren(id: String, text: String) = Sirens.start(applicationContext, id, text, byPush = false)
        @JavascriptInterface fun stopSiren(id: String) = Sirens.stop(applicationContext, id)
        /** "ringing", "on" or "" when it is over. */
        @JavascriptInterface fun call(state: String, video: Boolean) = runOnUiThread {
            if (state != "ringing") Ringing.stop(this@MainActivity)
            if (state == "on") volumeControlStream = AudioManager.STREAM_VOICE_CALL else { speaker.end(); volumeControlStream = AudioManager.USE_DEFAULT_STREAM_TYPE }
            val service = Intent(this@MainActivity, CallService::class.java).putExtra("video", video)
            inCall = state.isNotEmpty()
            if (state == "on") runCatching { ContextCompat.startForegroundService(this@MainActivity, service) } else stopService(service)
            if (!inCall && Build.VERSION.SDK_INT >= 27) setShowWhenLocked(false) // the chats stay behind the lock
        }
        /** A call comes in: rings as an alarm. False if Android refused, from behind other apps; the push does it then. */
        @JavascriptInterface fun ring(id: String, title: String, body: String, group: String) = Ringing.start(applicationContext, id, title, body, group)
        @JavascriptInterface fun stopRing(id: String) = Ringing.stop(applicationContext, id)
        @JavascriptInterface fun ringingNow() = Ringing.now.orEmpty()
        /** "ear", "loud" or "auto", during a call. */
        @JavascriptInterface fun speaker(where: String) = runOnUiThread { speaker.set(where) }
        @JavascriptInterface fun takeOpen(): String = toOpen.also { toOpen = "" }
        /** {text, files: [{name, type}]}; the files themselves are read from /native-share/0, 1, … */
        @JavascriptInterface fun takeShared(): String {
            if (sharedText.isEmpty() && sharedFiles.isEmpty()) return ""
            val l = JSONArray(sharedFiles.map { JSONObject(mapOf("name" to nameOf(it), "type" to (contentResolver.getType(it) ?: "application/octet-stream"))) })
            return JSONObject(mapOf("text" to sharedText, "files" to l)).toString().also { sharedText = "" }
        }
    }
    private fun nameOf(u: Uri) = runCatching { contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } }.getOrNull() ?: "file"

    private fun ours(u: Uri?) = u != null && Uri.parse(BuildConfig.HOME).let { it.scheme == u.scheme && it.authority == u.authority }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
            if (ours(r.url)) return false
            if (r.url.scheme in listOf("https", "http", "mailto", "tel")) runCatching { startActivity(Intent(Intent.ACTION_VIEW, r.url)) }
            return true
        }
        override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? {
            if (!ours(r.url) || r.url.path?.startsWith("/native-share/") != true) return null
            val u = r.url.lastPathSegment?.toIntOrNull()?.let { sharedFiles.getOrNull(it) }
            val s = u?.let { runCatching { contentResolver.openInputStream(it) }.getOrNull() } ?: return WebResourceResponse("text/plain", null, 404, "Not found", emptyMap(), "".byteInputStream())
            return WebResourceResponse(contentResolver.getType(u) ?: "application/octet-stream", null, s)
        }
        override fun onReceivedError(v: WebView, r: WebResourceRequest, e: WebResourceError) {
            if (r.isForMainFrame) v.loadDataWithBaseURL(BuildConfig.HOME, "<meta name=viewport content='width=device-width'><body style='background:#0b7a6b;color:#fff;font:18px sans-serif;display:grid;place-items:center;height:95vh;text-align:center'><div><p>No internet connection</p><p><a style='color:#fff' href='/'>Try again</a></p></div>", "text/html", "utf-8", BuildConfig.HOME)
        }
        override fun onRenderProcessGone(v: WebView, d: android.webkit.RenderProcessGoneDetail): Boolean { recreate(); return true }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onPermissionRequest(r: PermissionRequest) = runOnUiThread {
            val need = r.resources.mapNotNull { when (it) { PermissionRequest.RESOURCE_AUDIO_CAPTURE -> Manifest.permission.RECORD_AUDIO; PermissionRequest.RESOURCE_VIDEO_CAPTURE -> Manifest.permission.CAMERA; else -> null } }
            if (!ours(r.origin) || need.isEmpty()) return@runOnUiThread r.deny()
            asking?.first?.deny()
            asking = r to need
            if (need.all(::has)) answerPage() else media.launch(need.toTypedArray())
        }
        override fun onPermissionRequestCanceled(r: PermissionRequest) { if (asking?.first === r) asking = null }
        override fun onShowFileChooser(v: WebView, back: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
            files?.onReceiveValue(null); files = back
            val types = p.acceptTypes.filter { it.contains('/') }.ifEmpty { listOf("*/*") }
            val i = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(types.singleOrNull() ?: "*/*")
                .putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray()).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
            return runCatching { pick.launch(i) }.onFailure { files?.onReceiveValue(null); files = null }.isSuccess
        }
        override fun getDefaultVideoPoster() = android.graphics.Bitmap.createBitmap(1, 1, android.graphics.Bitmap.Config.ARGB_8888)
    }
    private fun has(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED
    private fun answerPage() {
        val (r, need) = asking ?: return
        asking = null
        if (need.all(::has)) r.grant(r.resources) else r.deny()
    }
    private fun chosen(d: Intent?): Array<Uri> = d?.clipData?.let { c -> Array(c.itemCount) { c.getItemAt(it).uri } } ?: listOfNotNull(d?.data).toTypedArray()

    companion object {
        /** On screen, and with which chat open: that one needs no notification. */
        @Volatile var visible = false
        @Volatile var chat = ""
    }
}
