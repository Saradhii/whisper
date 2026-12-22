package expo.modules.whisperdownload

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class ItemRecord : Record {
  @Field val id: String = ""
  @Field val url: String = ""
  @Field val path: String = ""
  @Field val title: String = ""
  @Field val size: Double = 0.0
  @Field val mobile: Boolean = false
}

/** The app's door to [Downloads]. */
class WhisperDownloadModule : Module() {
  private val downloads get() = Downloads.get(appContext.reactContext!!)
  private val tell: (News) -> Unit = { sendEvent("onChange", it.map()) }

  override fun definition() = ModuleDefinition {
    Name("WhisperDownload")

    Events("onChange")

    OnCreate { downloads.listener = tell }

    OnDestroy { if (downloads.listener === tell) downloads.listener = null }

    Function("connection") { downloads.connection() }

    Function("list") { downloads.list().map { it.map() } }

    Function("start") { r: ItemRecord -> downloads.start(Item(r.id, r.url, r.path, r.title, r.size.toLong(), r.mobile)) }

    Function("resume") { downloads.resume() }

    Function("pause") { id: String -> downloads.pause(id, notify = false) }

    AsyncFunction("cancel") { id: String, path: String, promise: Promise ->
      downloads.cancel(id, path) { promise.resolve(null) }
    }

    AsyncFunction("bytesOnDisk") { path: String -> downloads.bytesOnDisk(path).toDouble() }
  }

  private fun News.map() = mapOf(
    "id" to item.id,
    "state" to state.name.lowercase(),
    "bytes" to bytes.toDouble(),
    "total" to total.toDouble(),
    "speed" to speed.toDouble(),
    "mobile" to item.mobile,
    "error" to item.error,
  )
}
