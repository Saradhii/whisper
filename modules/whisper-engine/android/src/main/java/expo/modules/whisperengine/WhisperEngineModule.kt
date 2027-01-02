package expo.modules.whisperengine

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.whisperengine.core.TextEngine
import java.io.File
import java.util.concurrent.Executors

class LoadRecord : Record {
  @Field val modelPath: String = ""
  @Field val backend: String = "auto"
  @Field val threads: Int = 4
  @Field val contextTokens: Int = 4096
  @Field val drafter: Boolean = false
  @Field val vision: Boolean = false
  @Field val copies: Boolean = true
}

class StyleRecord : Record {
  @Field val temperature: Double = 0.7
  @Field val topK: Int = 40
  @Field val topP: Double = 0.95
  @Field val maxTokens: Int = 1024
}

/**
 * The app's door to [TextEngine]: one worker thread, promises for results and
 * an event for streamed text. Nothing else is decided here.
 */
class WhisperEngineModule : Module() {
  private val engine = TextEngine()

  // One thread, so steps run in the order they were asked for. Above normal
  // priority: this is the work the person is waiting on.
  private val worker = Executors.newSingleThreadExecutor { r ->
    Thread(r, "whisper-engine").apply { priority = Thread.MAX_PRIORITY - 2 }
  }

  override fun definition() = ModuleDefinition {
    Name("WhisperEngine")

    Events("onText")

    AsyncFunction("load") { o: LoadRecord, promise: Promise ->
      run(promise) {
        val cache = File(appContext.reactContext!!.cacheDir, "engine")
        val i = engine.load(
          TextEngine.LoadOptions(
            modelPath = o.modelPath,
            cacheDir = cache.absolutePath,
            backend = o.backend,
            threads = o.threads,
            contextTokens = o.contextTokens,
            drafter = o.drafter,
            vision = o.vision,
            copies = o.copies,
          ),
        )
        mapOf("backend" to i.backend, "ms" to i.ms.toDouble(), "gpuError" to i.gpuError)
      }
    }

    AsyncFunction("setPreface") { text: String, s: StyleRecord, promise: Promise ->
      run(promise) { engine.setPreface(text, TextEngine.Style(s.temperature, s.topK, s.topP, s.maxTokens)).map() }
    }

    AsyncFunction("open") { text: String, promise: Promise ->
      run(promise) { engine.open(text).map() }
    }

    AsyncFunction("append") { text: String, promise: Promise ->
      run(promise) { engine.append(text).map() }
    }

    AsyncFunction("generate") { id: Int, text: String, promise: Promise ->
      run(promise) {
        val out = Stream(id)
        try {
          engine.generate(text, out::add).map() + ("text" to out.all())
        } finally {
          out.flush()
        }
      }
    }

    AsyncFunction("describe") { id: Int, system: String, question: String, image: String, promise: Promise ->
      run(promise) {
        val out = Stream(id)
        try {
          engine.describe(system, question, image, out::add).map() + ("text" to out.all())
        } finally {
          out.flush()
        }
      }
    }

    Function("stop") { engine.stop() }

    AsyncFunction("unload") { promise: Promise ->
      run(promise) { engine.close(); null }
    }

    OnDestroy {
      engine.stop()
      worker.execute { engine.close() }
      worker.shutdown()
    }
  }

  private fun run(promise: Promise, work: () -> Any?) {
    worker.execute {
      try {
        promise.resolve(work())
      } catch (e: Throwable) {
        promise.reject(CodedException("ENGINE", e.message ?: e.toString(), e))
      }
    }
  }

  private fun TextEngine.Stats.map() = mapOf(
    "position" to position,
    "inputTokens" to inputTokens,
    "inputMs" to inputMs.toDouble(),
    "firstTextMs" to firstTextMs.toDouble(),
    "outputTokens" to outputTokens,
    "totalMs" to totalMs.toDouble(),
    "stopped" to stopped,
  )

  /**
   * Sends text to JavaScript. The first piece goes at once, because that is
   * the one being waited for; after that, pieces that arrive within one screen
   * frame travel together, so a fast GPU does not flood the bridge.
   */
  private inner class Stream(private val id: Int) {
    private val buf = StringBuilder()
    private val whole = StringBuilder()
    private val main = Handler(Looper.getMainLooper())
    private var waiting = false
    private var started = false

    @Synchronized
    fun add(s: String) {
      buf.append(s)
      whole.append(s)
      if (!started) {
        started = true
        flush()
      } else if (!waiting) {
        waiting = true
        main.postDelayed(::flush, FRAME_MS)
      }
    }

    @Synchronized
    fun all() = whole.toString()

    @Synchronized
    fun flush() {
      waiting = false
      if (buf.isEmpty()) return
      sendEvent("onText", mapOf("id" to id, "text" to buf.toString()))
      buf.clear()
    }
  }

  private companion object {
    const val FRAME_MS = 24L
  }
}
