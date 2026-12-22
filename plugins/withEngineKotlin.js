// Local Expo config plugin: let React Native's Kotlin compiler read LiteRT-LM.
//
// The LiteRT-LM Android library (modules/whisper-engine) is published with a
// newer Kotlin than the one React Native 0.81 builds with. The compiler
// refuses class files that are more than one version ahead unless it is told
// not to check. The library also brings its own, newer Kotlin standard library, which
// every module then compiles against, so all of them need to be told.
//
// Drop this once React Native's Kotlin has caught up.
const { withProjectBuildGradle } = require('@expo/config-plugins');

const MARK = 'withEngineKotlin';
const SNIPPET = `
// ${MARK}: see plugins/withEngineKotlin.js
allprojects {
  tasks.withType(org.jetbrains.kotlin.gradle.tasks.KotlinCompile).configureEach {
    compilerOptions.freeCompilerArgs.add("-Xskip-metadata-version-check")
  }
}
`;

module.exports = function withEngineKotlin(config) {
  return withProjectBuildGradle(config, (cfg) => {
    // Idempotent: prebuild without --clean runs over the existing file.
    if (!cfg.modResults.contents.includes(MARK)) cfg.modResults.contents += SNIPPET;
    return cfg;
  });
};
