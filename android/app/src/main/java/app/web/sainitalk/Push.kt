package app.web.sainitalk

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class PushService : FirebaseMessagingService() {
    override fun onMessageReceived(m: RemoteMessage) = Push.handle(applicationContext, m.data)
    // A new token is saved to the account at the next start: only the web part is signed in.
}

/** What functions/index.js sends: message, join, call, missed, siren. */
object Push {
    const val MESSAGES = "messages"
    const val RING = "ring"
    const val SIREN = "siren"

    /** The test version never asks Google for a real one. */
    fun token(then: (String) -> Unit) = if (BuildConfig.DEBUG) then("debug-token") else FirebaseMessaging.getInstance().run {
        isAutoInitEnabled = true; token.addOnCompleteListener { then(if (it.isSuccessful) it.result else "") }; Unit
    }
    private val inOrder = Executors.newSingleThreadExecutor()

    private fun manager(c: Context) = c.getSystemService(NotificationManager::class.java)

    fun channels(c: Context) {
        manager(c).deleteNotificationChannel("calls") // of version 1.0, not heard on silent
        manager(c).createNotificationChannels(listOf(
            NotificationChannel(MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH),
            NotificationChannel(RING, "Calls", NotificationManager.IMPORTANCE_HIGH).apply { setSound(null, null); enableVibration(false); lockscreenVisibility = Notification.VISIBILITY_PUBLIC },
            // Both silent: the services make the sound themselves, as an alarm.
            NotificationChannel(SIREN, "Siren", NotificationManager.IMPORTANCE_HIGH).apply { setSound(null, null); enableVibration(false); lockscreenVisibility = Notification.VISIBILITY_PUBLIC },
        ))
    }

    fun handle(c: Context, d: Map<String, String>) {
        channels(c)
        val group = d["group"].orEmpty(); val title = d["title"] ?: "Saini Talk"; val body = d["body"].orEmpty(); val call = "call-" + d["call"]
        when (d["type"]) {
            "siren" -> if (!Sirens.start(c, d["call"].orEmpty(), body, byPush = true) && !Sirens.sounded(c, d["call"].orEmpty()))
                notify(c, call, builder(c, MESSAGES, title, body, open(c, group)).setCategory(NotificationCompat.CATEGORY_ALARM).build()) // Android refused: at least this
            "call" -> if (!Ringing.start(c, d["call"].orEmpty(), title, body, group)) notify(c, call, builder(c, MESSAGES, title, body, open(c, group, true)).setCategory(NotificationCompat.CATEGORY_CALL).setTimeoutAfter(Ringing.MS).build())
            "missed" -> {
                if (Ringing.now == d["call"]) Ringing.stop(c)
                notify(c, call, builder(c, MESSAGES, title, body, open(c, group)).setCategory(NotificationCompat.CATEGORY_MISSED_CALL).build())
            }
            else -> if (!(MainActivity.visible && MainActivity.chat == group && group.isNotEmpty()))
                notify(c, group.ifEmpty { "other" }, builder(c, MESSAGES, title, body, open(c, group)).setCategory(NotificationCompat.CATEGORY_MESSAGE).build())
        }
    }

    fun builder(c: Context, channel: String, title: String, body: String, tap: PendingIntent) = NotificationCompat.Builder(c, channel)
        .setSmallIcon(R.drawable.ic_notification).setColor(0xFF0B7A6B.toInt()).setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(NotificationCompat.PRIORITY_HIGH).setAutoCancel(true).setContentIntent(tap)

    fun open(c: Context, group: String, call: Boolean = false) = PendingIntent.getActivity(c, (group + call).hashCode(),
        Intent(c, MainActivity::class.java).setAction("open.$group.$call").putExtra("group", group).putExtra("call", call), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun notify(c: Context, tag: String, n: Notification) = manager(c).notify(tag, 1, n)
    fun clear(c: Context, tag: String) = manager(c).cancel(tag, 1)


    /** Tells the sender that the siren sounds or was stopped. Nobody is signed in here: this phone's own push token proves who it is. */
    fun report(id: String, state: String) = token { token ->
        if (token.isNotEmpty()) inOrder.execute {
            runCatching {
                (URL(BuildConfig.SIREN).openConnection() as HttpURLConnection).run {
                    requestMethod = "POST"; doOutput = true; connectTimeout = 10_000; readTimeout = 10_000
                    setRequestProperty("Content-Type", "application/json")
                    outputStream.use { it.write(JSONObject(mapOf("id" to id, "token" to token, "state" to state)).toString().toByteArray()) }
                    responseCode; disconnect()
                }
            }
        }
    }
}
