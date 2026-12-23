package app.web.sainitalk

import android.app.Activity
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** The siren: 10 seconds at full alarm volume, also on silent, with the app closed or the phone locked, or until it is stopped. */
object Sirens {
    const val MS = 10_000L
    private val main = Handler(Looper.getMainLooper())
    var now: String? = null; private set
    private var byPush = false
    var onEnd: ((String) -> Unit)? = null
    var screen: Activity? = null

    /** Each siren once, whether it is first heard of by push or by the open app. False if it already sounded here. */
    @Synchronized fun start(c: Context, id: String, text: String, byPush: Boolean): Boolean {
        val p = c.getSharedPreferences("sirens", Context.MODE_PRIVATE); val done = p.getString("done", "")!!.split(",")
        if (id.isEmpty() || id in done || now != null) return false
        val started = runCatching { ContextCompat.startForegroundService(c, Intent(c, SirenService::class.java).putExtra("text", text)) }.isSuccess
        if (!started) return false
        p.edit().putString("done", (done + id).takeLast(20).joinToString(",")).apply()
        now = id; this.byPush = byPush
        if (byPush) Push.report(id, "on")
        return true
    }
    fun sounded(c: Context, id: String) = now != null || id in c.getSharedPreferences("sirens", Context.MODE_PRIVATE).getString("done", "")!!.split(",")
    fun stop(c: Context, id: String? = now) { main.post { if (id != null && id == now) c.stopService(Intent(c, SirenService::class.java)) } }
    internal fun ended() {
        val id = now ?: return
        now = null
        if (byPush) Push.report(id, "ended")
        onEnd?.invoke(id)
        screen?.finish()
    }
}

class SirenService : Service() {
    private val loud by lazy { Loud(this, 1f, longArrayOf(0, 700, 150)) }
    private var started = false
    private val main = Handler(Looper.getMainLooper())

    override fun onBind(i: Intent?) = null
    override fun onStartCommand(i: Intent?, flags: Int, startId: Int): Int {
        if (i?.action == "stop") { stopSelf(); return START_NOT_STICKY }
        val text = i?.getStringExtra("text").orEmpty()
        val flag = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val full = PendingIntent.getActivity(this, 1, Intent(this, SirenActivity::class.java).putExtra("text", text), flag)
        val stop = PendingIntent.getService(this, 2, Intent(this, SirenService::class.java).setAction("stop"), flag)
        Push.channels(this)
        val n = Push.builder(this, Push.SIREN, "🚨 Siren", text, full).setCategory(NotificationCompat.CATEGORY_ALARM).setOngoing(true).setAutoCancel(false)
            .setFullScreenIntent(full, true).setDeleteIntent(stop).addAction(0, "Stop", stop).build()
        ServiceCompat.startForeground(this, 7, n, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0)
        if (started) return START_NOT_STICKY
        started = true
        loud.start(Sirens.MS, false, { p -> resources.openRawResourceFd(R.raw.siren).use { p.setDataSource(it.fileDescriptor, it.startOffset, it.length) } })
        if (MainActivity.visible) startActivity(Intent(this, SirenActivity::class.java).putExtra("text", text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        main.postDelayed({ stopSelf() }, Sirens.MS)
        return START_NOT_STICKY
    }
    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        loud.stop()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        Sirens.ended()
        super.onDestroy()
    }
}

class SirenActivity : Activity() {
    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        if (Sirens.now == null) return finish()
        Sirens.screen = this
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.statusBarColor = RED; window.navigationBarColor = RED
        val dp = resources.displayMetrics.density
        fun words(t: String, size: Float) = TextView(this).apply { text = t; textSize = size; setTextColor(Color.WHITE); gravity = Gravity.CENTER; setPadding(0, 0, 0, (20 * dp).toInt()) }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setBackgroundColor(RED); setPadding((28 * dp).toInt(), 0, (28 * dp).toInt(), 0)
            addView(words("🚨", 90f)); addView(words(intent.getStringExtra("text").orEmpty(), 22f))
            addView(Button(this@SirenActivity).apply {
                text = "Stop"; textSize = 26f; isAllCaps = false; setTextColor(RED); setTypeface(null, Typeface.BOLD)
                background = GradientDrawable().apply { setColor(Color.WHITE); cornerRadius = 40 * dp }
                setOnClickListener { Sirens.stop(this@SirenActivity) }
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (80 * dp).toInt()).apply { topMargin = (40 * dp).toInt() })
        })
    }
    override fun onDestroy() { if (Sirens.screen === this) Sirens.screen = null; super.onDestroy() }
    private companion object { const val RED = 0xFFB3122A.toInt() }
}

/** Keeps the microphone and camera working in a call while another app is in front. */
class CallService : Service() {
    override fun onBind(i: Intent?) = null
    override fun onStartCommand(i: Intent?, flags: Int, startId: Int): Int {
        Push.channels(this)
        val tap = PendingIntent.getActivity(this, 3, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = Push.builder(this, Push.SIREN, "Saini Talk", "Call in progress", tap).setOngoing(true).setAutoCancel(false).setPriority(NotificationCompat.PRIORITY_LOW).build()
        val type = if (Build.VERSION.SDK_INT < 30) 0 else ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or if (i?.getBooleanExtra("video", false) == true) ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA else 0
        runCatching { ServiceCompat.startForeground(this, 8, n, type) }.onFailure { stopSelf() }
        return START_NOT_STICKY
    }
}
