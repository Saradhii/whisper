// Desktop build of the app's engine core, for real-model tests without a phone.
//   gradle installDist      (needs JDK 25 to run: the runtime is built for it)
plugins {
  kotlin("jvm") version "2.4.0"
  application
}

dependencies {
  // Keep in step with ../android/build.gradle.
  implementation("com.google.ai.edge.litertlm:litertlm-jvm:0.21.0")
  implementation("com.google.code.gson:gson:2.13.2")
}

sourceSets.main { kotlin.srcDir("../android/src/main/java/expo/modules/whisperengine/core") }

application {
  mainClass.set("HostKt")
  applicationDefaultJvmArgs = listOf("--enable-native-access=ALL-UNNAMED")
}
