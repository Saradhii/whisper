package expo.modules.whisperdownload

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import expo.modules.whisperdownload.News.State
import kotlin.math.roundToInt

/**
 * The notifications: one with the progress, which belongs to the job or the
 * service, and one for what is left to say when neither is running.
 */
internal class Notes(private val app: Context) {
  private val manager = app.getSystemService(NotificationManager::class.java)

  fun show(news: News, working: Boolean) {
    val number = Downloads.numberOf(news.item.id)
    // The service keeps its notification while it waits for a network. A job has ended by then.
    val idle = news.state == State.STARTING || news.state == State.WAITING
    if (working || (idle && !Downloads.USES_JOBS)) return manager.notify(number, build(news))
    manager.cancel(number)
    // Whoever is looking at the app sees it there.
    if (news.state == State.DONE && onScreen()) return
    manager.notify(STATUS, number, build(news))
  }

  fun clearStatus(item: Item) = manager.cancel(STATUS, Downloads.numberOf(item.id))

  fun clear(item: Item) {
    clearStatus(item)
    manager.cancel(Downloads.numberOf(item.id))
  }

  fun build(news: News): Notification {
    val name = news.item.title
    val done = news.state == State.DONE
    val b = builder(if (done) READY else PROGRESS)
      .setSmallIcon(if (done) android.R.drawable.stat_sys_download_done else android.R.drawable.stat_sys_download)
      .setColor(BRAND)
      .setOnlyAlertOnce(true)
      .setContentIntent(if (done) open(news.item) else open(news.item, "whisper://models"))
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)

    val amount = amount(news)
    when (news.state) {
      State.DONE -> return b.setContentTitle("$name is ready").setContentText("Tap to start chatting.").setAutoCancel(true).build()
      State.FAILED -> b.setContentTitle("$name: download stopped").setContentText(news.item.error).setStyle(Notification.BigTextStyle().bigText(news.item.error))
      State.PAUSED -> b.setContentTitle("$name: paused").setContentText(amount)
      State.WAITING -> b.setContentTitle("$name: waiting for ${if (news.item.mobile) "a connection" else "Wi-Fi"}").setContentText(amount)
      State.CHECKING -> b.setContentTitle("Checking $name").setContentText("Almost done.")
      State.RECONNECTING -> b.setContentTitle("Downloading $name").setContentText("$amount · reconnecting…")
      else -> b.setContentTitle("Downloading $name").setContentText(listOfNotNull(amount, pace(news)).joinToString(" · "))
    }
    val permille = if (news.total > 0) (news.bytes * 1000 / news.total).toInt() else 0
    b.setProgress(1000, permille, news.state == State.CHECKING || news.total <= 0)
    if (news.total > 0 && news.state != State.CHECKING) b.setSubText("${permille / 10} %")
    when (news.state) {
      State.PAUSED, State.FAILED -> b.addAction(action("Resume", open(news.item, "whisper://models?resume=${Uri.encode(news.item.id)}")))
      State.CHECKING -> b.setOngoing(true)
      else -> b.setOngoing(true).addAction(action("Pause", pause(news.item)))
    }
    return b.build()
  }

  private fun builder(channel: String): Notification.Builder {
    if (Build.VERSION.SDK_INT < 26) {
      @Suppress("DEPRECATION")
      return Notification.Builder(app).setShowWhen(false)
    }
    val c = if (channel == READY) NotificationChannel(READY, "Model is ready", NotificationManager.IMPORTANCE_DEFAULT)
    else NotificationChannel(PROGRESS, "Model downloads", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
    manager.createNotificationChannel(c) // does nothing when it is there
    return Notification.Builder(app, channel).setShowWhen(false)
  }

  private fun action(label: String, intent: PendingIntent) = Notification.Action.Builder(null, label, intent).build()

  /** The screen behind [link], or the app as it was left. */
  private fun open(item: Item, link: String? = null): PendingIntent {
    val intent = if (link == null) app.packageManager.getLaunchIntentForPackage(app.packageName)!!
    else Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(app.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(app, Downloads.numberOf(item.id), intent, FLAGS)
  }

  private fun pause(item: Item): PendingIntent {
    val intent = Intent(app, DownloadReceiver::class.java).putExtra("id", item.id)
    return PendingIntent.getBroadcast(app, Downloads.numberOf(item.id), intent, FLAGS)
  }

  private fun onScreen(): Boolean {
    val me = RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(me)
    return me.importance == RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun amount(news: News) = if (news.total > 0) "${size(news.bytes)} of ${size(news.total)}" else size(news.bytes)

  private fun pace(news: News): String? {
    if (news.speed <= 0) return null
    val left = (news.total - news.bytes) / news.speed
    return "${size(news.speed)}/s" + if (left > 0) " · ${time(left)} left" else ""
  }

  // The same figures as in the app (formatBytes and formatDuration there).
  private fun size(bytes: Long): String {
    val mb = bytes / 1048576.0
    return when {
      mb >= 1024 -> "%.1f GB".format(mb / 1024)
      mb < 10 -> "%.1f MB".format(mb)
      else -> "${mb.roundToInt()} MB"
    }
  }

  private fun time(seconds: Long) = when {
    seconds < 60 -> "${maxOf(1, seconds)} s"
    seconds < 3600 -> "${(seconds + 30) / 60} min"
    else -> "${seconds / 3600} h ${seconds % 3600 / 60} min"
  }

  private companion object {
    const val PROGRESS = "whisper-downloads"
    const val READY = "whisper-download-ready"
    const val STATUS = "status"
    const val BRAND = 0xFFE5322B.toInt()
    const val FLAGS = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  }
}
