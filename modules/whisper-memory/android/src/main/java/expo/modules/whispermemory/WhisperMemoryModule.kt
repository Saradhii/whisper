package expo.modules.whispermemory

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Hands memory that native code has freed back to Android.
 *
 * The allocator keeps freed pages for the next request, and counts on there
 * being one. After something as large as the voice is gone there is not:
 * measured on Android 14, 65 MB stayed with the app, empty, until this.
 */
class WhisperMemoryModule : Module() {
  // Loaded when it is needed. Without it there is only less to give back.
  private val loaded by lazy { runCatching { System.loadLibrary("whispermemory") }.isSuccess }

  private external fun purge(): Boolean

  override fun definition() = ModuleDefinition {
    Name("WhisperMemory")

    AsyncFunction("giveBack") { loaded && purge() }
  }
}
