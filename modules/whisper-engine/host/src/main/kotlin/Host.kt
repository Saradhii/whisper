import com.google.gson.Gson
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import expo.modules.whisperengine.core.TextEngine
import java.io.PrintStream
import java.util.concurrent.Executors

// Runs the app's own engine core on a desktop, driven by JSON lines: one
// request per line on stdin, replies and streamed text on stdout. The
// real-model tests (src/engine/testing/host.ts) talk to it, so the TypeScript that
// ships in the app is exercised against the model that ships in the app.
fun main() {
  val out = PrintStream(System.out, false, Charsets.UTF_8)
  val input = System.`in`.bufferedReader(Charsets.UTF_8)
  System.setOut(PrintStream(System.err)) // library chatter must not mix with replies
  val gson = Gson()
  fun send(o: JsonObject) = synchronized(out) { out.println(o); out.flush() }
  val core = TextEngine()
  val worker = Executors.newSingleThreadExecutor()
  while (true) {
    val line = input.readLine() ?: break
    if (line.isBlank()) continue
    val q = JsonParser.parseString(line).asJsonObject
    val id = q["id"].asInt
    val op = q["op"].asString
    if (op == "stop") { core.stop(); continue }
    worker.execute {
      val r = JsonObject().apply { addProperty("id", id) }
      val onText = { s: String ->
        send(JsonObject().apply { addProperty("id", id); addProperty("text", s) })
      }
      try {
        val v: Any = when (op) {
          "load" -> core.load(options(q))
          "setPreface" -> core.setPreface(q["text"].asString, style(q))
          "open" -> core.open(q["text"].asString)
          "append" -> core.append(q["text"].asString)
          "generate" -> core.generate(q["text"].asString, onText)
          "describe" -> core.describe(q["system"].asString, q["question"].asString, q["image"].asString, onText)
          "unload" -> { core.close(); true }
          else -> error("Unknown op $op")
        }
        r.add("ok", gson.toJsonTree(v))
      } catch (e: Throwable) {
        r.addProperty("error", e.message ?: e.toString())
      }
      send(r)
    }
  }
  worker.shutdown()
  Runtime.getRuntime().halt(0)
}

private fun options(q: JsonObject): TextEngine.LoadOptions {
  val d = TextEngine.LoadOptions(q["modelPath"].asString, q["cacheDir"].asString)
  return d.copy(
    backend = q["backend"]?.asString ?: d.backend,
    threads = q["threads"]?.asInt ?: d.threads,
    contextTokens = q["contextTokens"]?.asInt ?: d.contextTokens,
    drafter = q["drafter"]?.asBoolean ?: d.drafter,
    vision = q["vision"]?.asBoolean ?: d.vision,
    copies = q["copies"]?.asBoolean ?: d.copies,
  )
}

private fun style(q: JsonObject): TextEngine.Style {
  val d = TextEngine.Style()
  return TextEngine.Style(
    temperature = q["temperature"]?.asDouble ?: d.temperature,
    topK = q["topK"]?.asInt ?: d.topK,
    topP = q["topP"]?.asDouble ?: d.topP,
    maxTokens = q["maxTokens"]?.asInt ?: d.maxTokens,
  )
}
