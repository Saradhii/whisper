package expo.modules.whisperdownload

import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/**
 * Android 13 and earlier: a foreground service that keeps the app awake while
 * something is being downloaded, and does by hand what [DownloadJob] gets from
 * Android: it watches the network and stops and starts the downloads with it.
 */
class DownloadService : Service() {
  private val downloads by lazy { Downloads.get(this) }
  private var network: Network? = null
  private var free = false
  /** The download whose notification stands for the service. */
  private var shown: String? = null

  private val processor by lazy {
    getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "whisper:download").apply { setReferenceCounted(false) }
  }

  @Suppress("DEPRECATION")
  private val radio by lazy {
    (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
      .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "whisper:download").apply { setReferenceCounted(false) }
  }

  private val watch = object : ConnectivityManager.NetworkCallback() {
    override fun onCapabilitiesChanged(n: Network, c: NetworkCapabilities) {
      main.post {
        network = n
        free = c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        look()
      }
    }

    override fun onLost(n: Network) {
      main.post {
        if (network == n) network = null
        look()
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = this
    getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(watch)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    look()
    return START_STICKY
  }

  override fun onDestroy() {
    running = null
    getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(watch)
    downloads.wanted().forEach { downloads.interrupted(it.id, offline = false) }
    awake(false)
    super.onDestroy()
  }

  /** Compare what is wanted with what is running. On the main thread. */
  private fun look() {
    val wanted = downloads.wanted()
    if (wanted.isEmpty()) {
      // Whoever asked for the service to start is owed a notification, however short.
      if (shown == null) stand(Item("none", "", "", "Whisper", 0, false))
      @Suppress("DEPRECATION")
      stopForeground(true)
      stopSelf()
      return
    }
    if (wanted.none { it.id == shown }) if (!stand(wanted[0])) return stopSelf()
    for (item in wanted) {
      val may = network != null && (free || item.mobile)
      val runs = downloads.isRunning(item.id)
      when {
        may && !runs -> downloads.run(item, network) { main.post(::look) }
        may -> downloads.network(item.id, network)
        runs -> downloads.interrupted(item.id, offline = true)
      }
    }
    awake(wanted.any { downloads.isRunning(it.id) })
  }

  /** False when Android does not allow it, after it has restarted the service in the background. */
  private fun stand(item: Item): Boolean = try {
    startForeground(Downloads.numberOf(item.id), downloads.note(item))
    shown = item.id
    true
  } catch (e: RuntimeException) {
    false
  }

  private fun awake(on: Boolean) {
    if (on == processor.isHeld) return
    if (on) {
      processor.acquire(LONGEST_MS)
      radio.acquire()
    } else {
      processor.release()
      if (radio.isHeld) radio.release()
    }
  }

  companion object {
    private const val LONGEST_MS = 12 * 3600_000L
    private val main = Handler(Looper.getMainLooper())
    private var running: DownloadService? = null

    /** Something was paused or cancelled. */
    fun look() {
      main.post { running?.look() }
    }
  }
}
