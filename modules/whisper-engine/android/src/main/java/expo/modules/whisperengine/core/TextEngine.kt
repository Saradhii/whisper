package expo.modules.whisperengine.core

import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.ExperimentalApi
import com.google.ai.edge.litertlm.ExperimentalFlags
import com.google.ai.edge.litertlm.InputData
import com.google.ai.edge.litertlm.LogSeverity
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.ResponseCallback
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.Session
import com.google.ai.edge.litertlm.SessionConfig
import com.google.ai.edge.litertlm.SpeculativeDecodingConfig
import com.google.ai.edge.litertlm.SpeculativeDecodingMode
import java.io.File
import java.util.concurrent.CountDownLatch

/**
 * One model, one running text.
 *
 * The whole latency design is in the shape of this class. The model's state is
 * append-only: a turn adds the user's words, the model adds its own, and
 * nothing already evaluated is ever evaluated again. So a message costs only
 * its own few tokens, however long the instructions or the conversation are.
 *
 *   setPreface  evaluate the instructions and tool list once, kept as `base`
 *   open        start a chat: copy `base`, add the stored history
 *   generate    add text, stream what the model says next
 *   append      add text without asking for a reply (an action's outcome)
 *
 * It knows nothing about prompt formats, tools or chat roles: those are plain
 * text decided by the caller (src/engine). It has no Android imports either,
 * so the desktop host in ../../host runs this exact file against real models.
 *
 * Calls block and must come from one thread. Only [stop] may come from another.
 */
@OptIn(ExperimentalApi::class)
class TextEngine : AutoCloseable {
  data class LoadOptions(
    val modelPath: String,
    /** Writable directory for compiled GPU programs and packed weights. */
    val cacheDir: String,
    /** "auto" tries the GPU and falls back; "gpu" and "cpu" insist. */
    val backend: String = "auto",
    val threads: Int = 4,
    /** Context window: everything the model can remember, in tokens. */
    val contextTokens: Int = 4096,
    /** The model file carries a small draft model that speeds up replies. */
    val drafter: Boolean = false,
    val vision: Boolean = false,
    /**
     * Start a chat by copying the evaluated instructions. Has to be false for
     * models that keep a running state (Qwen3.5, LFM): LiteRT-LM 0.21.0 does not
     * copy that state, so a chat would go on from the one before it
     * (github.com/google-ai-edge/LiteRT-LM/issues/3165). The instructions are
     * then evaluated again for every chat. That is not enough by itself: a second
     * chat in the same engine still took things from the first now and then, or
     * never started. Only a new engine for every chat is safe for these models.
     */
    val copies: Boolean = true,
  )

  /** How replies are written. */
  data class Style(
    val temperature: Double = 0.7,
    val topK: Int = 40,
    val topP: Double = 0.95,
    val maxTokens: Int = 1024,
  ) {
    internal val sampler get() = SamplerConfig(topK, topP, temperature)
  }

  data class LoadInfo(val backend: String, val ms: Long, val gpuError: String?)

  /** What one step cost. `position` is how much of the context is now used. */
  data class Stats(
    val position: Int,
    val inputTokens: Int,
    val inputMs: Long,
    val firstTextMs: Long,
    val outputTokens: Int,
    val totalMs: Long,
    val stopped: Boolean,
  )

  private var engine: Engine? = null
  private var options: LoadOptions? = null
  private var gpuMark: File? = null
  private var style = Style()
  private var base: Session? = null
  private var baseTokens = 0
  private var preface = ""
  private var position = 0

  // `live` is read by stop() from another thread.
  private val lock = Any()
  private var live: Session? = null
  private var picture: Conversation? = null
  private var generating = false
  private var stopRequested = false

  val isLoaded: Boolean get() = engine != null
  val isOpen: Boolean get() = synchronized(lock) { live != null }

  fun load(o: LoadOptions): LoadInfo {
    close()
    val started = System.nanoTime()
    ExperimentalFlags.enableBenchmark = true // token counts and rates
    Engine.setNativeMinLogSeverity(LogSeverity.ERROR)
    File(o.cacheDir).mkdirs()

    // A faulty GPU driver can take the whole process down instead of failing.
    // The mark is written before the GPU is touched and removed once it has
    // worked; finding it here means an attempt never came back. Once can also
    // be someone closing the app during the long first load, so it takes two.
    val mark = File(o.cacheDir, "gpu-attempt")
    val lost = unfinished(mark, o.modelPath)
    var gpuError: String? = null
    val tryGpu = when {
      o.backend == "cpu" -> false
      o.backend == "gpu" -> true
      lost >= GPU_ATTEMPTS -> { gpuError = "it stopped the app $lost times while starting"; false }
      else -> true
    }
    if (tryGpu) {
      mark.writeText("${lost + 1}\n${o.modelPath}")
      try {
        engine = create(o, Backend.GPU())
        gpuMark = mark
        options = o
        return LoadInfo("gpu", since(started), null)
      } catch (e: Throwable) {
        mark.delete()
        if (o.backend == "gpu") throw e
        gpuError = e.message ?: e.toString()
      }
    }
    engine = create(o, Backend.CPU(o.threads))
    options = o
    return LoadInfo("cpu", since(started), gpuError)
  }

  /** How many attempts at this model on the GPU were started and never finished. */
  private fun unfinished(mark: File, modelPath: String): Int {
    val lines = runCatching { mark.readLines() }.getOrNull() ?: return 0
    return if (lines.getOrNull(1) == modelPath) lines[0].toIntOrNull() ?: 0 else 0
  }

  private fun create(o: LoadOptions, backend: Backend): Engine {
    val e = Engine(
      EngineConfig(
        modelPath = o.modelPath,
        backend = backend,
        visionBackend = if (o.vision) backend else null,
        maxNumTokens = o.contextTokens,
        maxNumImages = if (o.vision) 1 else null,
        cacheDir = o.cacheDir,
        // Adaptive: drafts only while that is measured to be faster.
        speculativeDecodingConfig = if (o.drafter && backend is Backend.GPU) {
          SpeculativeDecodingConfig(SpeculativeDecodingMode.ADAPTIVE)
        } else {
          null
        },
      ),
    )
    e.initialize()
    return e
  }

  /** Evaluate the text every chat starts with, and set how replies are written. Drops the open chat. */
  fun setPreface(text: String, style: Style): Stats {
    closeLive()
    base?.close()
    base = null
    preface = ""
    this.style = style
    val t = System.nanoTime()
    val s = begin(text)
    preface = text
    base = s
    baseTokens = lastInput(s)
    gpuMark?.delete()
    gpuMark = null
    return Stats(baseTokens, baseTokens, since(t), -1, 0, since(t), false)
  }

  /** A new session that has read [text]. */
  private fun begin(text: String): Session {
    val s = checkNotNull(engine) { "No model is loaded." }.createSession(
      SessionConfig(
        samplerConfig = style.sampler,
        maxOutputTokens = style.maxTokens,
        applyPromptTemplate = false,
      ),
    )
    try {
      s.runPrefill(listOf(InputData.Text(text)))
    } catch (e: Throwable) {
      s.close()
      throw e
    }
    return s
  }

  /**
   * Start a chat from the preface plus [text], replacing the open one.
   *
   * Copying the model's state is real work (up to a second on a phone CPU) and
   * the runtime puts it off until the copy is first written to. `text` must
   * not be empty, so that it happens here, before the user has said anything,
   * and not inside their first message.
   */
  fun open(text: String): Stats {
    require(text.isNotEmpty()) { "open() needs the text that starts the first turn." }
    closeLive()
    val s = if (checkNotNull(options).copies) {
      checkNotNull(base) { "No preface has been set." }.clone()
    } else {
      // The first chat takes the session setPreface() made; later ones need their own.
      check(preface.isNotEmpty()) { "No preface has been set." }
      base.also { base = null } ?: begin(preface)
    }
    synchronized(lock) { live = s; stopRequested = false }
    position = baseTokens
    return append(text)
  }

  /** Add text the model should know about, without asking it to reply. */
  fun append(text: String): Stats {
    val s = session()
    val t = System.nanoTime()
    s.runPrefill(listOf(InputData.Text(text)))
    val n = lastInput(s)
    position += n
    return Stats(position, n, since(t), -1, 0, since(t), false)
  }

  /**
   * Add [text], then stream the model's continuation to [onText] until it ends
   * its turn. After a [stop] the chat is closed and must be opened again: the
   * runtime cannot continue a cancelled session.
   */
  fun generate(text: String, onText: (String) -> Unit): Stats {
    val s = session()
    // A stop that got here before the text did still counts; open() clears it.
    synchronized(lock) { generating = true }
    val t = System.nanoTime()
    var inputTokens = 0
    var inputMs = 0L
    var first = -1L
    var failure: Throwable? = null
    try {
      if (!stopping()) s.runPrefill(listOf(InputData.Text(text)))
      inputMs = since(t)
      inputTokens = lastInput(s)
      if (!stopping()) {
        val done = CountDownLatch(1)
        s.runDecodeStream(object : ResponseCallback {
          override fun onNext(response: String) {
            if (response.isEmpty()) return
            if (first < 0) first = since(t)
            onText(response)
          }
          override fun onDone() = done.countDown()
          override fun onError(throwable: Throwable) {
            failure = throwable
            done.countDown()
          }
        })
        done.await()
      }
    } catch (e: Throwable) {
      failure = e
    }
    // From here a late stop() must not touch the session: the reply is whole
    // and cancelling would only throw the chat's state away.
    val stopped = synchronized(lock) { generating = false; stopRequested }
    if (stopped || failure != null) {
      closeLive()
      if (!stopped) throw failure!!
      return Stats(0, inputTokens, inputMs, first, 0, since(t), true)
    }
    val out = runCatching { s.getBenchmarkInfo().lastDecodeTokenCount }.getOrDefault(0)
    position += inputTokens + out
    return Stats(position, inputTokens, inputMs, first, out, since(t), false)
  }

  /**
   * Answer a question about a picture. Pictures need the runtime's own image
   * pipeline, which only its Conversation API has, so this is a separate
   * one-off; the caller appends the outcome to the open chat as text.
   */
  fun describe(system: String, question: String, imagePath: String, onText: (String) -> Unit): Stats {
    val e = checkNotNull(engine) { "No model is loaded." }
    val o = checkNotNull(options)
    check(o.vision) { "This model cannot look at pictures." }
    val t = System.nanoTime()
    val c = e.createConversation(
      ConversationConfig(
        systemInstruction = Contents.of(system),
        samplerConfig = style.sampler,
        maxOutputToken = style.maxTokens,
      ),
    )
    synchronized(lock) { picture = c; stopRequested = false }
    var first = -1L
    var failure: Throwable? = null
    val done = CountDownLatch(1)
    try {
      c.sendMessageStream(
        Contents.of(Content.ImageFile(imagePath), Content.Text(question)),
        object : MessageCallback {
          override fun onMessage(message: Message) {
            val s = message.toString()
            if (s.isEmpty()) return
            if (first < 0) first = since(t)
            onText(s)
          }
          override fun onDone() = done.countDown()
          override fun onError(throwable: Throwable) {
            failure = throwable
            done.countDown()
          }
        },
      )
      done.await()
    } finally {
      synchronized(lock) { picture = null }
      c.close()
    }
    val stopped = stopping()
    failure?.let { if (!stopped) throw it }
    return Stats(position, 0, 0, first, 0, since(t), stopped)
  }

  /** Interrupt the running [generate] or [describe]. Safe from any thread. */
  fun stop() {
    synchronized(lock) {
      stopRequested = true
      if (generating) runCatching { live?.cancelProcess() }
      runCatching { picture?.cancelProcess() }
    }
  }

  /** Free the model. */
  override fun close() {
    closeLive()
    base?.close()
    base = null
    preface = ""
    baseTokens = 0
    engine?.let { if (it.isInitialized()) it.close() }
    engine = null
    options = null
    // Still there only if the GPU loaded but was never used; that is not a crash.
    gpuMark?.delete()
    gpuMark = null
  }

  private fun stopping(): Boolean = synchronized(lock) { stopRequested }

  private fun session(): Session = checkNotNull(synchronized(lock) { live }) { "No chat is open." }

  private fun closeLive() {
    val s = synchronized(lock) { live.also { live = null } }
    s?.close()
    position = 0
  }

  private fun lastInput(s: Session): Int =
    runCatching { s.getBenchmarkInfo().lastPrefillTokenCount }.getOrDefault(0)

  private fun since(t: Long) = (System.nanoTime() - t) / 1_000_000

  private companion object {
    const val GPU_ATTEMPTS = 2
  }
}
