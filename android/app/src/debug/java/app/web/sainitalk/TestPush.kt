package app.web.sainitalk

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Test version only: adb shell am broadcast -n app.web.sainitalk/.TestPush --es type siren --es call x --es title … */
class TestPush : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) = Push.handle(c.applicationContext, i.extras!!.keySet().associateWith { i.getStringExtra(it) ?: "" })
}
