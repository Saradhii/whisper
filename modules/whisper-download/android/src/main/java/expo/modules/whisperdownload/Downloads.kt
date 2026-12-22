package expo.modules.whisperdownload

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.PersistableBundle
import expo.modules.whisperdownload.core.Fetcher
import expo.modules.whisperdownload.core.Progress
import expo.modules.whisperdownload.core.RefusedException
import expo.modules.whisperdownload.core.StoppedException
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.util.ArrayDeque
import org.json.JSONArray
import org.json.JSONObject

/** A file somebody wants. */
data class Item(
  val id: String,
  val url: String,
  val path: String,
  val title: String,
  /** 0 when unknown. */
  val size: Long,
  /** Go on over a connection that may cost money. */
  val mobile: Boolean,
  /** Why it was given up. */
  val error: String? = null,
)

/** How a download is doing: what the app and the notification show. */
data class News(val item: Item, val state: State, val bytes: Long, val total: Long, val speed: Long = 0) {
  enum class State { STARTING, RUNNING, RECONNECTING, WAITING, CHECKING, PAUSED, FAILED, DONE, GONE }
}

/**
 * The list of wanted downloads, and the ones that are running.
 *
 * Android only lets an app keep working off screen through one of two doors:
 * [DownloadJob] on Android 14 and later, [DownloadService] before that. They
 * decide *when* a download may run and call [run] and [interrupted]; everything
 * else is the same for both and is in here. The list outlives the process, so
 * that a download goes on after a restart.
 */
class Downloads private constructor(private val app: Context) {
  private val prefs = app.getSharedPreferences("whisper-downloads", Context.MODE_PRIVATE)
  private val notes = Notes(app)
  private val items = load()
  private val sessions = HashMap<String, Session>()
  /** The last thread that works on the files of a download. The next one waits for it. */
  private val threads = HashMap<String, Thread>()

  @Volatile var listener: ((News) -> Unit)? = null

  // -- for the app -----------------------------------------------------------

  @Synchronized fun list(): List<News> = items.values.map(::news)

  /** Throws when Android does not allow it, which it always does while the app is on screen. */
  @Synchronized fun start(item: Item) {
    items[item.id] = item
    save()
    notes.clear(item)
    if (sessions[item.id] == null) {
      try {
        schedule(listOf(item))
      } catch (e: RuntimeException) {
        items.remove(item.id)
        save()
        throw e
      }
    }
    tell(news(item))
  }

  /** Go on with what was running when the process ended. */
  @Synchronized fun resume() {
    val idle = wanted().filter { sessions[it.id] == null }
    if (idle.isEmpty()) return
    try {
      schedule(idle)
    } catch (e: RuntimeException) {
      // Not on screen after all. The next time then.
    }
  }

  /** What has arrived stays on disk. */
  @Synchronized fun pause(id: String, notify: Boolean) {
    val item = items.remove(id) ?: return
    val before = news(item)
    drop(item)
    tell(before.copy(state = News.State.PAUSED, speed = 0), notify)
  }

  @Synchronized fun cancel(id: String, path: String, done: () -> Unit) {
    val item = items.remove(id) ?: Item(id, "", path, "", 0, false)
    drop(item)
    tell(News(item, News.State.GONE, 0, 0))
    chain(id) {
      Progress.delete(Fetcher.partFor(File(path)))
      done()
    }
  }

  fun bytesOnDisk(path: String) = Progress.bytesOf(Fetcher.partFor(File(path)))

  /** The connection the phone is using: none, one that is free, or one that may cost money. */
  fun connection(): String {
    val manager = app.getSystemService(ConnectivityManager::class.java)
    val c = manager.getNetworkCapabilities(manager.activeNetwork)
    return when {
      c == null || !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) -> "none"
      c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) -> "free"
      else -> "metered"
    }
  }

  // -- for the job and the service -------------------------------------------

  @Synchronized fun wanted(): List<Item> = items.values.filter { it.error == null }

  @Synchronized fun wanted(id: String): Item? = items[id]?.takeIf { it.error == null }

  @Synchronized fun isRunning(id: String) = sessions[id] != null

  @Synchronized fun note(item: Item) = notes.build(news(item))

  /** Android lets it run. [onEnd] is called when it has ended by itself, one way or the other. */
  @Synchronized fun run(item: Item, network: Network?, onEnd: () -> Unit) {
    val session = Session(item, network, onEnd)
    sessions[item.id] = session
    notes.clearStatus(item)
    chain(item.id, session::work)
  }

  /** Android wants it to stop for now, or its network is gone ([offline]). True when it should run again later. */
  @Synchronized fun interrupted(id: String, offline: Boolean): Boolean {
    val item = wanted(id)
    val session = sessions.remove(id) ?: return item != null
    val before = session.news()
    session.stop()
    if (item != null) tell(before.copy(state = if (offline) News.State.WAITING else idleState(item), speed = 0), true)
    return item != null
  }

  @Synchronized fun network(id: String, network: Network?) {
    sessions[id]?.moveTo(network)
  }

  // -- one that is running ---------------------------------------------------

  private inner class Session(val item: Item, @Volatile private var network: Network?, private val onEnd: () -> Unit) {
    private val fetcher = Fetcher(item.url, File(item.path), Fetcher.Options(magic = MAGIC)) { url ->
      (network?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
    }
    /** Time and bytes of the last seconds, for the speed. */
    private val samples = ArrayDeque<LongArray>()
    /** What the notification shows, and since when. */
    private var shown: News? = null
    private var shownAt = 0L

    fun work() {
      val news = Thread({
        try {
          while (true) {
            report()
            Thread.sleep(REPORT_EVERY_MS)
          }
        } catch (e: InterruptedException) {
          // it has ended
        }
      }, "whisper-download-news")
      news.start()
      var error: String? = null
      var done = false
      try {
        fetcher.run()
        done = true
      } catch (e: StoppedException) {
        // whoever stopped it has told the rest
      } catch (e: RefusedException) {
        error = e.message
      } catch (e: Exception) {
        error = if (e is IOException) "The server could not be reached for a long time." else e.toString()
      } finally {
        news.interrupt()
      }
      ended(this, done, error)
    }

    fun stop() = fetcher.stop()

    fun moveTo(other: Network?) {
      if (other == network) return
      network = other
      fetcher.reconnect()
    }

    private fun report() = synchronized(this@Downloads) {
      if (sessions[item.id] !== this) return@synchronized
      val now = System.nanoTime() / 1_000_000
      samples.addLast(longArrayOf(now, fetcher.bytes))
      while (samples.size > SPEED_OVER) samples.removeFirst()
      val news = news()
      // Android puts new buttons on a notification with every update, and a tap
      // that is under way at that moment is lost. So not every second.
      val changed = shown?.let { it.state != news.state || (it.speed == 0L) != (news.speed == 0L) } ?: true
      val due = changed || now - shownAt >= NOTE_EVERY_MS
      if (due) {
        shown = news
        shownAt = now
      }
      tell(news, notify = due, working = true)
    }

    fun news(): News {
      val state = when {
        fetcher.checking -> News.State.CHECKING
        !fetcher.started -> News.State.STARTING
        fetcher.silentMs > SILENCE_MS -> News.State.RECONNECTING
        else -> News.State.RUNNING
      }
      val speed = if (samples.size < 2 || state != News.State.RUNNING) 0 else {
        val (from, to) = samples.first to samples.last
        (to[1] - from[1]).coerceAtLeast(0) * 1000 / (to[0] - from[0]).coerceAtLeast(1)
      }
      return News(item, state, fetcher.bytes, if (fetcher.started) fetcher.total else item.size, speed)
    }

    fun over() = onEnd()
  }

  private fun ended(session: Session, done: Boolean, error: String?) {
    val item = session.item
    synchronized(this) {
      val current = sessions[item.id] === session
      if (current) sessions.remove(item.id)
      if (done) {
        // Even when it was paused a moment ago: the file is there.
        items.remove(item.id)
        save()
        val size = File(item.path).length()
        tell(News(item, News.State.DONE, size, size), true)
      } else if (current) {
        val failed = item.copy(error = error)
        items[item.id] = failed
        save()
        tell(news(failed), true)
      }
      if (!current) return
    }
    session.over()
  }

  // -- the rest --------------------------------------------------------------

  private fun news(item: Item): News {
    sessions[item.id]?.let { return it.news() }
    val state = if (item.error != null) News.State.FAILED else idleState(item)
    return News(item, state, bytesOnDisk(item.path), item.size)
  }

  private fun idleState(item: Item): News.State {
    val c = connection()
    return if (c == "free" || (c == "metered" && item.mobile)) News.State.STARTING else News.State.WAITING
  }

  private fun tell(news: News, notify: Boolean = news.state == News.State.WAITING, working: Boolean = false) {
    listener?.invoke(news)
    if (notify) notes.show(news, working)
  }

  private fun drop(item: Item) {
    save()
    sessions.remove(item.id)?.stop()
    if (USES_JOBS) app.getSystemService(JobScheduler::class.java).cancel(numberOf(item.id))
    else DownloadService.look()
    notes.clear(item)
  }

  /** The work on the files of one download, one piece after the other. */
  private fun chain(id: String, work: () -> Unit) {
    val before = threads[id]
    threads[id] = Thread({
      before?.join()
      work()
    }, "whisper-download").apply { start() }
  }

  private fun schedule(list: List<Item>) {
    if (!USES_JOBS) {
      val service = Intent(app, DownloadService::class.java)
      if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(service) else app.startService(service)
      return
    }
    for (item in list) {
      val job = JobInfo.Builder(numberOf(item.id), ComponentName(app, DownloadJob::class.java))
        .setUserInitiated(true)
        .setRequiredNetworkType(if (item.mobile) JobInfo.NETWORK_TYPE_ANY else JobInfo.NETWORK_TYPE_UNMETERED)
        .setPersisted(true)
        .setExtras(PersistableBundle().apply { putString("id", item.id) })
      val left = item.size - bytesOnDisk(item.path)
      if (left > CHUNK) {
        job.setEstimatedNetworkBytes(left, 0)
        // Otherwise Android waits for a network that it thinks can do all of it in one go.
        job.setMinimumNetworkChunkBytes(CHUNK)
      }
      check(app.getSystemService(JobScheduler::class.java).schedule(job.build()) == JobScheduler.RESULT_SUCCESS) {
        "Android did not allow the download to start."
      }
    }
  }

  private fun load(): LinkedHashMap<String, Item> {
    val list = JSONArray(prefs.getString("items", "[]"))
    val all = (0 until list.length()).map { list.getJSONObject(it) }.map {
      Item(
        it.getString("id"), it.getString("url"), it.getString("path"), it.getString("title"),
        it.getLong("size"), it.getBoolean("mobile"), it.optString("error").ifEmpty { null },
      )
    }
    return all.associateByTo(LinkedHashMap()) { it.id }
  }

  private fun save() {
    val list = items.values.map {
      JSONObject()
        .put("id", it.id).put("url", it.url).put("path", it.path).put("title", it.title)
        .put("size", it.size).put("mobile", it.mobile).put("error", it.error)
    }
    prefs.edit().putString("items", JSONArray(list).toString()).apply()
  }

  companion object {
    val USES_JOBS = Build.VERSION.SDK_INT >= 34
    private val MAGIC = "LITERTLM".toByteArray()
    private const val REPORT_EVERY_MS = 1000L
    private const val NOTE_EVERY_MS = 5000L
    private const val SPEED_OVER = 10
    private const val SILENCE_MS = 5000L
    private const val CHUNK = 1L shl 20

    @Volatile private var instance: Downloads? = null

    fun get(context: Context): Downloads = instance ?: synchronized(this) {
      instance ?: Downloads(context.applicationContext).also { instance = it }
    }

    /** For jobs and notifications, which go by number. */
    fun numberOf(id: String) = (id.hashCode() and 0x0fffffff) or 0x10000000
  }
}
