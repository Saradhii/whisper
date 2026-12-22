// Desktop build of the downloader's core, for its tests.
//   gradle test
plugins { kotlin("jvm") version "2.4.0" }

dependencies { testImplementation("junit:junit:4.13.2") }

sourceSets {
  main { kotlin.srcDir("../android/src/main/java/expo/modules/whisperdownload/core") }
  test { kotlin.srcDir("../android/src/test/java") }
}
