package app.web.sainitalk

import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlin.math.ceil

/** A sound that loops as an alarm, so it is heard on silent too. The person's own alarm volume comes back once nothing sounds any more. */
class Loud(private val c: Context, private val loudness: Float, private val pattern: LongArray) {
    private var player: MediaPlayer? = null
    private var wake: PowerManager.WakeLock? = null
    private var on = false

    /** Plays the first of [sources] that works. */
    fun start(maxMs: Long, silent: Boolean, vararg sources: (MediaPlayer) -> Unit) {
        if (on) return
        on = true
        wake = c.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sainitalk:sound").apply { acquire(maxMs + 5_000) }
        runCatching { c.getSystemService(Vibrator::class.java).vibrate(VibrationEffect.createWaveform(pattern, 0)) }
        if (silent) return
        raise(c, loudness)
        player = sources.firstNotNullOfOrNull { source ->
            val p = MediaPlayer()
            runCatching {
                p.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                source(p); p.isLooping = true; p.prepare(); p.start(); p
            }.onFailure { p.release() }.getOrNull()
        }
        if (player == null) lower(c).also { raised = false } else raised = true
    }
    private var raised = false
    fun stop() {
        if (!on) return
        on = false
        runCatching { player?.stop() }; player?.release(); player = null
        c.getSystemService(Vibrator::class.java).cancel()
        if (raised) { lower(c); raised = false }
        runCatching { if (wake?.isHeld == true) wake?.release() }
    }
    /** Shared: a siren may sound while a call rings, and only the last one puts the volume back. */
    private companion object {
        var users = 0; var before = 0
        @Synchronized fun raise(c: Context, loudness: Float) {
            val a = c.getSystemService(AudioManager::class.java)
            if (users++ == 0) before = a.getStreamVolume(AudioManager.STREAM_ALARM)
            val want = ceil(a.getStreamMaxVolume(AudioManager.STREAM_ALARM) * loudness).toInt()
            if (a.getStreamVolume(AudioManager.STREAM_ALARM) < want) runCatching { a.setStreamVolume(AudioManager.STREAM_ALARM, want, 0) }
        }
        @Synchronized fun lower(c: Context) { if (--users == 0) runCatching { c.getSystemService(AudioManager::class.java).setStreamVolume(AudioManager.STREAM_ALARM, before, 0) } }
    }
}

/** A call coming in: the phone's own ringtone, on silent too, until it is answered, declined, silenced or over. */
object Ringing {
    const val MS = 60_000L
    var now: String? = null; private set
    /** Each call once, whether heard of by push or by the open app. False if Android refused. */
    @Synchronized fun start(c: Context, id: String, title: String, body: String, group: String): Boolean {
        val p = c.getSharedPreferences("calls", Context.MODE_PRIVATE); val done = p.getString("done", "")!!.split(",")
        if (id.isEmpty() || id in done) return true
        val i = Intent(c, RingService::class.java).putExtra("title", title).putExtra("body", body).putExtra("group", group)
        if (runCatching { ContextCompat.startForegroundService(c, i) }.isFailure) return false
        now = id
        p.edit().putString("done", (done + id).takeLast(20).joinToString(",")).apply()
        return true
    }
    /** Also keeps a push that comes later from ringing for [id]. */
    fun stop(c: Context, id: String? = now) {
        if (id != null && id != now) {
            val p = c.getSharedPreferences("calls", Context.MODE_PRIVATE)
            p.edit().putString("done", (p.getString("done", "")!!.split(",") + id).takeLast(20).joinToString(",")).apply()
        } else if (now != null) RingService.end(c)
    }
    internal fun ended() { now = null }
}

class RingService : Service() {
    private val loud by lazy { Loud(this, 0.7f, longArrayOf(0, 800, 800)) }
    private val main = Handler(Looper.getMainLooper())
    override fun onBind(i: Intent?) = null
    override fun onStartCommand(i: Intent?, flags: Int, startId: Int): Int {
        if (i?.action == "stop") { stopSelf(); return START_NOT_STICKY }
        val tap = Push.open(this, i?.getStringExtra("group").orEmpty(), true)
        val stop = PendingIntent.getService(this, 4, Intent(this, RingService::class.java).setAction("stop"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        Push.channels(this)
        val n = Push.builder(this, Push.RING, i?.getStringExtra("title").orEmpty(), i?.getStringExtra("body").orEmpty(), tap).setCategory(NotificationCompat.CATEGORY_CALL).setOngoing(true).setAutoCancel(false)
            .setFullScreenIntent(tap, true).setDeleteIntent(stop).addAction(0, "Open", tap).addAction(0, "Silence", stop).build()
        ServiceCompat.startForeground(this, 9, n, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0)
        // Over a normal phone call it only vibrates.
        loud.start(Ringing.MS, getSystemService(AudioManager::class.java).mode == AudioManager.MODE_IN_CALL,
            { it.setDataSource(this, RingtoneManager.getActualDefaultRingtoneUri(this, RingtoneManager.TYPE_RINGTONE)!!) },
            { it.setDataSource(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)!!) },
            { p -> resources.openRawResourceFd(R.raw.siren).use { p.setDataSource(it.fileDescriptor, it.startOffset, it.length) } })
        main.postDelayed({ stopSelf() }, Ringing.MS)
        return START_NOT_STICKY
    }
    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        loud.stop()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        Ringing.ended()
        super.onDestroy()
    }
    companion object {
        private val main = Handler(Looper.getMainLooper())
        /** After a start that is still on its way: Android insists on seeing its notification first. */
        fun end(c: Context) { main.postDelayed({ c.stopService(Intent(c, RingService::class.java)) }, 50) }
    }
}

/** Where a call is heard: "ear" (a headset if there is one), "loud" (the speaker), "auto" (a headset or else the speaker, for video). */
class Speaker(private val c: Context) {
    private val audio = c.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val near = c.getSystemService(PowerManager::class.java).run { if (isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "sainitalk:ear") else null }
    private var where = ""

    fun set(to: String) {
        where = to
        main.removeCallbacksAndMessages(null)
        // The web part chooses by itself when its sound starts, a little later: ours counts.
        for (ms in listOf(0L, 700L, 2500L)) main.postDelayed(::apply, ms)
    }
    private fun apply() {
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        val ear: Boolean
        if (Build.VERSION.SDK_INT >= 31) {
            val all = audio.availableCommunicationDevices
            val d = choose(where, all.map { it.type })?.let { t -> all.first { it.type == t } }
            if (d == null) audio.clearCommunicationDevice() else if (audio.communicationDevice?.id != d.id) runCatching { audio.setCommunicationDevice(d) }
            ear = d?.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
        } else @Suppress("DEPRECATION") {
            val t = choose(where, audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type })
            audio.isSpeakerphoneOn = t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
            ear = t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
        }
        // At the ear the screen goes dark, so the cheek presses nothing.
        near?.run { if (ear && !isHeld) acquire(4 * 3600_000L) else if (!ear && isHeld) release() }
    }
    fun end() {
        if (where.isEmpty()) return
        where = ""
        main.removeCallbacksAndMessages(null)
        if (near?.isHeld == true) near.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
        if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice() else @Suppress("DEPRECATION") { audio.isSpeakerphoneOn = false }
        audio.mode = AudioManager.MODE_NORMAL
    }

    companion object {
        private val HEADSETS = listOf(AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_HEARING_AID, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET)
        /** The kind of device for [where] among those there are, or null to leave it to Android. */
        fun choose(where: String, there: List<Int>): Int? {
            val headset = HEADSETS.firstOrNull { it in there }; val speaker = AudioDeviceInfo.TYPE_BUILTIN_SPEAKER.takeIf { it in there }
            return when (where) { "loud" -> speaker; "ear" -> headset ?: AudioDeviceInfo.TYPE_BUILTIN_EARPIECE.takeIf { it in there }; else -> headset ?: speaker }
        }
    }
}
