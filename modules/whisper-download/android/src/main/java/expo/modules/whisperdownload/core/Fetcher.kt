package expo.modules.whisperdownload.core

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.security.MessageDigest

/** Trying again does not help: the link is wrong, the file is not a model, the storage is full. */
class RefusedException(message: String) : IOException(message)

/** [Fetcher.stop] was called. What is on disk stays there. */
class StoppedException : IOException("stopped")

/**
 * Downloads one big file over several connections.
 *
 * One connection is held back by distance: a lost packet makes it slow down, and
 * it takes many round trips to recover. Several of them do not all slow down at
 * once. (Measured with 250 ms and 0.1 % loss on 100 Mbit/s: 0.4 MB/s with one,
 * 5 MB/s with eight.) Each fetches its own stretch of the file; one that is
 * done takes over half of the longest stretch that is left, so they all finish
 * together. HttpURLConnection is used because it speaks HTTP/1.1: over HTTP/2
 * all the requests would share a single connection.
 *
 * [run] blocks until the file is complete. A dropped connection is tried again
 * for as long as [Options.giveUpMs] allows. Nothing in here is Android.
 */
class Fetcher(
  private val url: String,
  private val target: File,
  private val options: Options = Options(),
  private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
  class Options(
    val connections: Int = 8,
    /** What the file has to start with. */
    val magic: ByteArray? = null,
    /** A stretch shorter than twice this is not worth sharing. */
    val smallestShare: Long = 256 * 1024L,
    val timeoutMs: Int = 20_000,
    val longestWaitMs: Long = 30_000,
    /** Without a single byte for this long, it fails … */
    val giveUpMs: Long = 30 * 60_000L,
    /** … or this long when nothing has ever arrived: the address may be wrong. */
    val giveUpAtFirstMs: Long = 2 * 60_000L,
    val saveEveryMs: Long = 5_000,
  )

  private class Source(val total: Long, val sha256: String?, val ranges: Boolean)

  private val part = partFor(target)
  private val lock = Object()
  private val active = HashSet<HttpURLConnection>()
  @Volatile private var stopped = false
  @Volatile private var failure: IOException? = null
  /** Where the link leads. Such links are signed and expire, so it is only a shortcut. */
  @Volatile private var direct: URL? = null
  @Volatile private var progress: Progress? = null
  @Volatile private var lastByteAt = now()
  private var savedAt = now()

  /** The server has answered. */
  val started get() = progress != null
  /** Everything has arrived and is being compared with the checksum. */
  @Volatile var checking = false
    private set
  val bytes: Long get() = progress?.bytes ?: Progress.bytesOf(part)
  /** 0 while it is not known. */
  val total: Long get() = progress?.total?.coerceAtLeast(0) ?: 0
  /** For how long nothing has arrived. */
  val silentMs: Long get() = now() - lastByteAt

  /** Give up now, from any thread. Keeps what is on disk. */
  fun stop() {
    synchronized(lock) {
      stopped = true
      lock.notifyAll()
    }
    hangUp()
  }

  /** The network has changed: open new connections, without sitting out a wait. */
  fun reconnect() {
    synchronized(lock) { lock.notifyAll() }
    hangUp()
  }

  fun run() {
    lastByteAt = now()
    target.parentFile?.mkdirs()
    val source = persist { probe() }
    if (!source.ranges) return finish(source, persist { fetchInOneGo(source) })

    val p = plan(source)
    progress = p
    RandomAccessFile(part, "rw").use { file ->
      val workers = List(options.connections) { i ->
        Thread({ work(p, file.channel) }, "whisper-download-$i").apply { start() }
      }
      try {
        workers.forEach { it.join() }
      } finally {
        try {
          save(p, file.channel)
        } catch (e: IOException) {
          // The note from a few seconds ago still holds.
        }
      }
    }
    failure?.let { throw it }
    if (stopped) throw StoppedException()
    finish(source, p.bytes)
  }

  // -- what there is to fetch ------------------------------------------------

  private fun plan(source: Source): Progress {
    if (Progress.fileFor(part).exists()) {
      val old = Progress.load(part)
      if (old != null && old.total == source.total && old.sha256 == source.sha256) return old
      Progress.delete(part) // another version of the file, or a note that makes no sense
    }
    // Without a note: left behind by a version that wrote from front to back.
    val front = part.length().coerceAtMost(source.total)
    val spans = mutableListOf<Span>()
    if (front > 0) spans += Span(0, front, front)
    val n = options.connections
    val share = maxOf((source.total - front) / n, options.smallestShare)
    var at = front
    while (at < source.total) {
      val end = if (spans.size >= n || source.total - at < 2 * share) source.total else at + share
      spans += Span(at, at, end)
      at = end
    }
    return Progress(source.total, source.sha256, spans).also { it.save(part) }
  }

  private fun probe(): Source {
    var sha: String? = null
    val c = connect(URL(url), 0, 7) { hop ->
      // Hugging Face names the checksum of the file on the way to it.
      hop.getHeaderField("X-Linked-ETag")?.trim('"')?.let { if (SHA256.matches(it)) sha = it }
    }
    try {
      val head = ByteArray(8)
      var n = 0
      c.inputStream.use { while (n < 8) n += it.read(head, n, 8 - n).also { r -> if (r < 0) return@use } }
      val magic = options.magic
      if (magic != null && !head.copyOf(magic.size).contentEquals(magic)) throw notAModel()
      lastByteAt = now()
      if (c.responseCode == 206) {
        val total = c.getHeaderField("Content-Range")?.substringAfter('/')?.toLongOrNull()
        if (total != null && total > 0) return Source(total, sha, true)
      }
      return Source(c.getHeaderField("Content-Length")?.toLongOrNull().takeIf { c.responseCode == 200 } ?: -1, sha, false)
    } finally {
      close(c)
    }
  }

  // -- the connections -------------------------------------------------------

  private fun work(p: Progress, out: FileChannel) {
    var failures = 0
    while (!stopped && failure == null) {
      val span = take(p) ?: return
      val before = span.pos
      try {
        stream(p, span, out)
      } catch (e: RefusedException) {
        fail(e)
      } catch (e: Exception) { // Android's connections also throw others when they are closed from outside
        if (span.pos > before) failures = 0
        if (hopeless()) fail(e as? IOException ?: IOException(e)) else pause(failures++)
      } finally {
        synchronized(p.spans) { span.taken = false }
      }
    }
  }

  /** An open stretch, or half of the longest one somebody else is on. */
  private fun take(p: Progress): Span? = synchronized(p.spans) {
    p.spans.firstOrNull { !it.taken && it.left > 0 }?.let {
      it.taken = true
      return it
    }
    val longest = p.spans.maxByOrNull { it.left } ?: return null
    if (longest.left < 2 * options.smallestShare) return null
    val middle = longest.pos + longest.left / 2
    val half = Span(middle, middle, longest.end).apply { taken = true }
    longest.end = middle
    p.spans.add(p.spans.indexOf(longest) + 1, half)
    half
  }

  private fun stream(p: Progress, span: Span, out: FileChannel) {
    val shortcut = direct
    val c = connect(shortcut ?: URL(url), span.pos, span.end - 1, shortcut != null)
    try {
      val range = c.getHeaderField("Content-Range") ?: ""
      if (c.responseCode != 206 || !range.startsWith("bytes ${span.pos}-") || !range.endsWith("/${p.total}")) {
        throw IOException("The server sent another part of the file than the one asked for.")
      }
      val buffer = ByteArray(BUFFER)
      c.inputStream.use { input ->
        while (span.left > 0) {
          if (stopped || failure != null) throw StoppedException()
          val n = input.read(buffer)
          if (n < 0) throw IOException("The connection was closed early.")
          // `end` may have moved closer meanwhile. Writing a little past it is
          // harmless: they are the same bytes the other connection will write.
          write(out, buffer, n, span.pos)
          synchronized(p.spans) { span.pos = minOf(span.pos + n, span.end) }
          lastByteAt = now()
          saveNowAndThen(p, out)
        }
      }
    } finally {
      close(c)
    }
  }

  /** For a server that cannot send parts: one connection, from the start every time. */
  private fun fetchInOneGo(source: Source): Long {
    val p = Progress(source.total, null, mutableListOf(Span(0, 0, Long.MAX_VALUE)))
    val span = p.spans[0]
    progress = p
    Progress.delete(part)
    val c = connect(URL(url), null, null)
    try {
      if (c.responseCode != 200) throw IOException("HTTP ${c.responseCode}")
      RandomAccessFile(part, "rw").use { file ->
        val buffer = ByteArray(BUFFER)
        c.inputStream.use { input ->
          while (true) {
            if (stopped) throw StoppedException()
            val n = input.read(buffer)
            if (n < 0) break
            write(file.channel, buffer, n, span.pos)
            synchronized(p.spans) { span.pos += n }
            lastByteAt = now()
          }
        }
      }
      if (source.total >= 0 && span.pos != source.total) throw IOException("The connection was closed early.")
      return span.pos
    } finally {
      close(c)
    }
  }

  /** Follows redirects by hand, to see the headers on the way and to remember where they lead. */
  private fun connect(
    from: URL,
    first: Long?,
    last: Long?,
    shortcut: Boolean = false,
    onHop: (HttpURLConnection) -> Unit = {},
  ): HttpURLConnection {
    var at = from
    for (hop in 0..MAX_HOPS) {
      if (stopped) throw StoppedException()
      val c = open(at)
      synchronized(lock) { active += c }
      var keep = false
      try {
        c.instanceFollowRedirects = false
        c.connectTimeout = options.timeoutMs
        c.readTimeout = options.timeoutMs
        c.setRequestProperty("Accept-Encoding", "identity")
        if (first != null) c.setRequestProperty("Range", "bytes=$first-$last")
        val code = c.responseCode
        onHop(c)
        when {
          code in 300..399 -> {
            val next = URL(at, c.getHeaderField("Location") ?: throw IOException("A redirect that leads nowhere."))
            if (at.protocol == "https" && next.protocol != "https") throw RefusedException("The link leads to an unprotected address.")
            at = next
          }
          code == 200 || code == 206 -> {
            if (hop > 0) direct = at
            keep = true
            return c
          }
          // The shortcut has expired: take the long way round again.
          code in 400..499 && shortcut -> {
            if (direct === from) direct = null
            throw IOException("HTTP $code")
          }
          code in 400..499 && code != 408 && code != 429 -> throw RefusedException("The server refused the download (HTTP $code).")
          else -> throw IOException("HTTP $code")
        }
      } finally {
        if (!keep) close(c)
      }
    }
    throw RefusedException("The link leads round in circles.")
  }

  private fun close(c: HttpURLConnection) {
    synchronized(lock) { active -= c }
    c.disconnect()
  }

  /** Reads do not notice a flag. Closing a connection may use the network, which Android forbids on the main thread. */
  private fun hangUp() {
    val open = synchronized(lock) { active.toList() }
    if (open.isNotEmpty()) Thread { open.forEach { runCatching { it.disconnect() } } }.start()
  }

  // -- when things go wrong --------------------------------------------------

  private fun fail(e: IOException) {
    synchronized(lock) {
      if (failure == null) failure = e
      lock.notifyAll()
    }
    hangUp()
  }

  private fun hopeless() = silentMs > if (bytes > 0) options.giveUpMs else minOf(options.giveUpMs, options.giveUpAtFirstMs)

  /** 1, 2, 4 … seconds, cut short by [reconnect], [stop] and [fail]. */
  private fun pause(failures: Int) = synchronized(lock) {
    if (!stopped && failure == null) lock.wait(minOf(1000L shl failures.coerceAtMost(10), options.longestWaitMs))
  }

  private fun <T> persist(attempt: () -> T): T {
    var failures = 0
    while (true) {
      if (stopped) throw StoppedException()
      try {
        return attempt()
      } catch (e: RefusedException) {
        throw e
      } catch (e: Exception) {
        if (!stopped && hopeless()) throw e
        pause(failures++)
      }
    }
  }

  // -- the disk --------------------------------------------------------------

  private fun <T> disk(work: () -> T): T = try {
    work()
  } catch (e: IOException) {
    val full = (part.parentFile?.usableSpace ?: Long.MAX_VALUE) < LITTLE_SPACE
    throw if (full) RefusedException("The storage of this phone is full.") else e
  }

  private fun write(out: FileChannel, buffer: ByteArray, n: Int, at: Long) = disk {
    val b = ByteBuffer.wrap(buffer, 0, n)
    while (b.hasRemaining()) out.write(b, at + b.position())
  }

  private fun saveNowAndThen(p: Progress, out: FileChannel) {
    synchronized(lock) {
      if (now() - savedAt < options.saveEveryMs) return
      savedAt = now()
    }
    disk { save(p, out) }
  }

  /** The bytes first, then the note that they are there. */
  private fun save(p: Progress, out: FileChannel) = synchronized(p) {
    val claim = Progress(p.total, p.sha256, synchronized(p.spans) { p.spans.map { Span(it.start, it.pos, it.end) }.toMutableList() })
    out.force(false)
    claim.save(part)
  }

  private fun finish(source: Source, size: Long) {
    if (source.sha256 != null) {
      checking = true
      if (sha256(size) != source.sha256) {
        Progress.delete(part)
        throw RefusedException("The file did not arrive in one piece. Please download it again.")
      }
    }
    if (!part.renameTo(target)) throw IOException("Could not put ${target.name} in its place.")
    Progress.delete(part)
  }

  private fun sha256(size: Long): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(1 shl 20)
    part.inputStream().use { input ->
      var left = size
      while (left > 0) {
        if (stopped) throw StoppedException()
        val n = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
        if (n < 0) break
        digest.update(buffer, 0, n)
        left -= n
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  private fun notAModel() = RefusedException("This is not a model file. The server may have sent an error page.")

  companion object {
    private const val BUFFER = 64 * 1024
    private const val MAX_HOPS = 5
    private const val LITTLE_SPACE = 16L shl 20
    private val SHA256 = Regex("[0-9a-f]{64}")

    /** Where the file grows until it is complete. */
    fun partFor(target: File) = File(target.path + ".part")

    private fun now() = System.nanoTime() / 1_000_000
  }
}
