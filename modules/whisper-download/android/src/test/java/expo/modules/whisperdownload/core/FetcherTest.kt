package expo.modules.whisperdownload.core

import java.io.File
import java.io.IOException
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private val MAGIC = "LITERTLM".toByteArray()
private const val MB = 1 shl 20

/** Serves [body] the way Hugging Face does: /file sends you on to a signed link. Misbehaves on request. */
private class Server(val body: ByteArray) : AutoCloseable {
  private val socket = ServerSocket(0)
  val url = "http://localhost:${socket.localPort}/file"
  val requests: MutableList<String> = Collections.synchronizedList(mutableListOf())
  val open = AtomicInteger()
  @Volatile var most = 0

  @Volatile var status = 200
  @Volatile var ranges = true
  @Volatile var checksum: String? = MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }
  /** Signed links with a lower number than this have expired. */
  @Volatile var signature = 1
  /** Hang up after so many bytes of an answer; 0 for never. */
  @Volatile var dropAfter = 0
  /** Bytes per second and connection; 0 for as fast as it goes. */
  @Volatile var speed: (Int) -> Int = { 0 }
  @Volatile var down = false
  private val served = AtomicInteger()

  init {
    thread(isDaemon = true) {
      while (true) {
        val s = try {
          socket.accept()
        } catch (e: IOException) {
          break
        }
        thread(isDaemon = true) { s.use { answer(it) } }
      }
    }
  }

  private fun answer(s: Socket) {
    if (down) return
    try {
      val lines = generateSequence(s.getInputStream().bufferedReader()::readLine).takeWhile { it.isNotEmpty() }.toList()
      val path = lines[0].split(" ")[1]
      val range = lines.firstOrNull { it.startsWith("Range:", true) }?.substringAfter('=')
      requests += "$path ${range ?: "-"}"
      val out = s.getOutputStream()
      fun head(code: Int, vararg h: String) = out.write(("HTTP/1.1 $code X\r\nConnection: close\r\n" + h.joinToString("") { "$it\r\n" } + "\r\n").toByteArray())
      if (path == "/file" && status != 200) return head(status, "Content-Length: 0")
      if (path == "/file") {
        val sum = checksum?.let { arrayOf("X-Linked-ETag: \"$it\"") } ?: emptyArray()
        return head(302, "Location: /signed?s=$signature", "Content-Length: 0", *sum)
      }
      if (path.substringAfter("s=").toInt() < signature) return head(403, "Content-Length: 0")
      val (first, last) = if (range != null && ranges) range.split("-").map { it.toInt() } else listOf(0, body.size - 1)
      if (range != null && ranges) {
        head(206, "Content-Range: bytes $first-$last/${body.size}", "Content-Length: ${last - first + 1}")
      } else {
        head(200, "Content-Length: ${body.size}")
      }
      val number = served.incrementAndGet()
      synchronized(this) { most = maxOf(most, open.incrementAndGet()) }
      try {
        var at = first
        while (at <= last) {
          if (down || (dropAfter > 0 && at - first >= dropAfter)) return
          val n = minOf(16 * 1024, last - at + 1)
          out.write(body, at, n)
          at += n
          speed(number).let { if (it > 0) Thread.sleep(n * 1000L / it) }
        }
      } finally {
        open.decrementAndGet()
      }
    } catch (e: IOException) {
      // the client has gone
    }
  }

  override fun close() = socket.close()
}

class FetcherTest {
  private val dir: File = Files.createTempDirectory("fetch").toFile()
  private val target = File(dir, "models/m.litertlm")
  private val part = File(dir, "models/m.litertlm.part")
  private val body = MAGIC + Random(7).nextBytes(12 * MB)
  private val server = Server(body)

  @After fun tidy() {
    server.close()
    dir.deleteRecursively()
  }

  private fun fetcher(giveUpMs: Long = 20_000, saveEveryMs: Long = 20) = Fetcher(
    server.url,
    target,
    Fetcher.Options(magic = MAGIC, smallestShare = 64 * 1024L, timeoutMs = 2000, longestWaitMs = 50, giveUpMs = giveUpMs, saveEveryMs = saveEveryMs),
  )

  private fun assertComplete() {
    assertArrayEquals(body, target.readBytes())
    assertEquals(listOf(target.name), target.parentFile!!.list()!!.toList())
  }

  /** Runs until [enough] bytes are there, then stops. */
  private fun startAndStop(enough: Int) {
    val f = fetcher()
    val t = thread { assertThrows(StoppedException::class.java) { f.run() } }
    while (f.bytes < enough) Thread.sleep(2)
    f.stop()
    t.join(3000)
    assertFalse("did not stop", t.isAlive)
  }

  @Test fun `fetches the file over several connections`() {
    server.speed = { 4 * MB }
    val f = fetcher()
    f.run()
    assertComplete()
    assertEquals(8, server.most)
    assertEquals(body.size.toLong(), f.total)
  }

  @Test fun `goes on where it stopped`() {
    server.speed = { 2 * MB }
    startAndStop(5 * MB)
    assertFalse(target.exists())
    val there = Progress.bytesOf(part)
    assertTrue("$there", there >= 5 * MB)
    server.requests.clear()
    server.speed = { 0 }
    fetcher().run()
    assertComplete()
    // What was asked for again is what was missing, give or take a stretch that was handed on.
    val first = server.requests.filter { it.startsWith("/signed") }.map { it.substringAfter(' ').split("-") }
    assertFalse("started again from the beginning", first.drop(1).any { it[0] == "0" })
  }

  @Test fun `goes on after the app was killed`() {
    server.speed = { 2 * MB }
    val f = fetcher()
    val t = thread { runCatching { f.run() } }
    while (f.bytes < 4 * MB) Thread.sleep(2)
    // What a killed process leaves behind: the files as they are at some moment.
    val note = Progress.fileFor(part).readBytes()
    val bytes = part.readBytes()
    f.stop()
    t.join()
    part.writeBytes(bytes)
    Progress.fileFor(part).writeBytes(note)
    server.speed = { 0 }
    fetcher().run()
    assertComplete()
  }

  @Test fun `continues a file that an older version began`() {
    part.parentFile!!.mkdirs()
    part.writeBytes(body.copyOf(7 * MB + 123))
    assertEquals(7L * MB + 123, Progress.bytesOf(part))
    fetcher().run()
    assertComplete()
    val firsts = server.requests.filter { it.startsWith("/signed") }.map { it.substringAfter(' ').substringBefore('-').toInt() }
    assertEquals(7 * MB + 123, firsts.filter { it > 0 }.min())
  }

  @Test fun `survives connections that keep dropping`() {
    server.dropAfter = 700_000
    fetcher().run()
    assertComplete()
  }

  @Test fun `waits for the network to come back`() {
    server.speed = { 2 * MB }
    val f = fetcher()
    val t = thread { f.run() }
    while (f.bytes < 3 * MB) Thread.sleep(2)
    server.down = true
    Thread.sleep(400)
    val before = f.bytes
    assertTrue("${f.silentMs}", f.silentMs > 100)
    server.down = false
    f.reconnect()
    t.join(20_000)
    assertTrue(before < body.size)
    assertComplete()
  }

  @Test fun `gets a new link when the signed one expires`() {
    server.speed = { 2 * MB }
    server.dropAfter = MB
    val f = fetcher()
    val t = thread { f.run() }
    while (f.bytes < 3 * MB) Thread.sleep(2)
    server.signature = 2
    t.join(20_000)
    assertComplete()
  }

  @Test fun `others take over from a slow connection`() {
    // The second answer (the first is the probe) crawls: alone it would need 40 s for its share.
    server.speed = { n -> if (n == 2) 50_000 else 8 * MB }
    val from = System.nanoTime()
    fetcher().run()
    assertComplete()
    val seconds = (System.nanoTime() - from) / 1e9
    assertTrue("$seconds s", seconds < 15)
  }

  @Test fun `gives up when nothing arrives for long`() {
    server.speed = { 2 * MB }
    val f = fetcher(giveUpMs = 500)
    var error: Throwable? = null
    val t = thread { error = runCatching { f.run() }.exceptionOrNull() }
    while (f.bytes < 2 * MB) Thread.sleep(2)
    server.down = true
    t.join(10_000)
    assertTrue("$error", error is IOException && error !is RefusedException && error !is StoppedException)
    assertTrue(Progress.bytesOf(part) >= 2 * MB)
  }

  @Test fun `gives up sooner when nothing has ever arrived`() {
    server.down = true
    val f = Fetcher(server.url, target, Fetcher.Options(longestWaitMs = 50, giveUpAtFirstMs = 200))
    val t = thread { assertThrows(IOException::class.java) { f.run() } }
    t.join(5000)
    assertFalse(t.isAlive)
  }

  @Test fun `changes over to another network`() {
    server.speed = { 2 * MB }
    val f = fetcher()
    val t = thread { f.run() }
    while (f.bytes < 3 * MB) Thread.sleep(2)
    f.reconnect()
    t.join(20_000)
    assertComplete()
  }

  @Test fun `throws away a file that does not match its checksum`() {
    server.checksum = "0".repeat(64)
    assertThrows(RefusedException::class.java) { fetcher().run() }
    assertEquals(0, target.parentFile!!.list()!!.size)
  }

  @Test fun `starts over when the file on the server has changed`() {
    part.parentFile!!.mkdirs()
    part.writeBytes(ByteArray(5 * MB))
    Progress(body.size.toLong(), "1".repeat(64), mutableListOf(Span(0, 5L * MB, body.size.toLong()))).save(part)
    fetcher().run()
    assertComplete()
  }

  @Test fun `does without parts when the server cannot send them`() {
    server.ranges = false
    fetcher().run()
    assertComplete()
    server.checksum = null
    target.delete()
    server.dropAfter = 0
    fetcher().run()
    assertComplete()
  }

  @Test fun `refuses what is not a model, without fetching it`() {
    val page = Server("<html>Please sign in</html>".toByteArray())
    val f = Fetcher(page.url, target, Fetcher.Options(magic = MAGIC))
    val e = assertThrows(RefusedException::class.java) { f.run() }
    assertTrue(e.message!!, e.message!!.contains("not a model"))
    assertFalse(part.exists())
    page.close()
  }

  @Test fun `does not insist when the file is gone`() {
    server.status = 404
    val e = assertThrows(RefusedException::class.java) { fetcher().run() }
    assertTrue(e.message!!, e.message!!.contains("404"))
    assertEquals(1, server.requests.size)
  }

  @Test fun `tries again when the server is busy`() {
    server.status = 503
    val f = fetcher()
    val t = thread { f.run() }
    Thread.sleep(200)
    server.status = 200
    t.join(20_000)
    assertComplete()
  }

  @Test fun `does not trust a damaged note`() {
    part.parentFile!!.mkdirs()
    part.writeBytes(ByteArray(1000))
    val note = Progress.fileFor(part)
    for (bad in listOf("", "whisper-download 1\n", "whisper-download 1\n10 -\n0 5 4\n4 4 10\n", "whisper-download 1\n10 -\n0 5 6\n7 7 10\n", "whisper-download 1\n9000 -\n0 9000 9000\n")) {
      note.writeText(bad)
      assertNull(bad, Progress.load(part))
      assertEquals(0L, Progress.bytesOf(part))
    }
    fetcher().run()
    assertComplete()
  }
}
