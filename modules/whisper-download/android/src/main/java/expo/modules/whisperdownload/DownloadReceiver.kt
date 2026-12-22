package expo.modules.whisperdownload

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The Pause button on the notification. */
class DownloadReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    intent.getStringExtra("id")?.let { Downloads.get(context).pause(it, notify = true) }
  }
}
