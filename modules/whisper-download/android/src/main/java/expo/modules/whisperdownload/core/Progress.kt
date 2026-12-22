package expo.modules.whisperdownload.core

import java.io.File
import java.io.IOException

/** A stretch of the file: bytes from [start] up to [pos] are on disk, the rest up to [end] is still to come. */
internal class Span(val start: Long, @Volatile var pos: Long, @Volatile var end: Long) {
  /** Somebody is fetching it. */
  var taken = false
  val left get() = end - pos
}

/**
 * Which parts of a file are on disk. Several connections write in several
 * places at once, so the size of the file does not say. Kept in a small text
 * file next to it, so that a stopped download goes on where it was.
 */
internal class Progress(val total: Long, val sha256: String?, val spans: MutableList<Span>) {
  val bytes: Long get() = synchronized(spans) { spans.sumOf { it.pos - it.start } }

  fun save(part: File) {
    val text = synchronized(spans) {
      "$HEADER\n$total ${sha256 ?: "-"}\n" + spans.joinToString("") { "${it.start} ${it.pos} ${it.end}\n" }
    }
    val file = fileFor(part)
    val fresh = File(file.path + ".new")
    fresh.writeText(text)
    if (!fresh.renameTo(file)) throw IOException("Could not save the progress of ${part.name}.")
  }

  companion object {
    private const val HEADER = "whisper-download 1"

    fun fileFor(part: File) = File(part.path + ".map")

    /** Null when nothing usable is on disk. */
    fun load(part: File): Progress? {
      if (!part.exists()) return null
      val lines = try {
        fileFor(part).readLines()
      } catch (e: IOException) {
        return null
      }
      return try {
        require(lines[0] == HEADER)
        val (total, sha) = lines[1].split(" ")
        val spans = lines.drop(2).map { l -> l.split(" ").map(String::toLong).let { Span(it[0], it[1], it[2]) } }
        // The stretches have to follow each other without a gap from the first byte to the last.
        require(spans.first().start == 0L && spans.last().end == total.toLong())
        spans.forEachIndexed { i, s ->
          require(s.start <= s.pos && s.pos <= s.end && s.pos <= maxOf(part.length(), s.start))
          require(i == 0 || spans[i - 1].end == s.start)
        }
        Progress(total.toLong(), sha.takeIf { it != "-" }, spans.toMutableList())
      } catch (e: RuntimeException) {
        null
      }
    }

    /**
     * How much of [part] is there. Without a map it was written from front to
     * back by one connection, as versions up to 2.0.0 did.
     */
    fun bytesOf(part: File): Long = when {
      !part.exists() -> 0
      fileFor(part).exists() -> load(part)?.bytes ?: 0
      else -> part.length()
    }

    fun delete(part: File) {
      part.delete()
      fileFor(part).delete()
    }
  }
}
