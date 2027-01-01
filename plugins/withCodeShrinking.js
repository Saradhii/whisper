// Local Expo config plugin: leave Java and Kotlin code that nothing calls out
// of release builds (R8), and the resources only that code used.
//
// R8 follows calls from Java. It cannot see native code looking a class or a
// field up by its name, so the libraries that do that are kept whole below.
// Getting this wrong shows up as a crash when the feature is used, not when the
// app is built: after adding a native library, try it in a release build.
//
// Images and fonts named only in the JavaScript are safe: Expo's bundler lists
// them in res/raw/keep.xml.
//
// Applied during prebuild so it survives `expo prebuild --clean`.
const fs = require('fs');
const path = require('path');
const { withDangerousMod, withGradleProperties } = require('@expo/config-plugins');

// Read by the release build type in Expo's android/app/build.gradle.
const SWITCHES = ['android.enableMinifyInReleaseBuilds', 'android.enableShrinkResourcesInReleaseBuilds'];

const MARK = 'withCodeShrinking';
const RULES = `
# ${MARK}: see plugins/withCodeShrinking.js

# Names stay readable, in crash reports and for anything that looks them up.
-dontobfuscate

# The language model runtime. Ships no rules of its own.
-keep class com.google.ai.edge.litertlm.** { *; }
-keep class com.google.ai.edge.litert.** { *; }

# The voice: native code reads these classes field by field.
-keep class com.k2fsa.sherpa.onnx.** { *; }
-keep class com.sherpaonnx.** { *; }

# Speech recognition, the microphone, and the downloads of the voice library,
# which are saved to disk by field name.
-keep class com.rnwhisper.** { *; }
-keep class com.imxiqi.rnliveaudiostream.** { *; }
-keep class com.eko.** { *; }

# Drawing.
-keep class com.shopify.reactnative.skia.** { *; }
`;

function withSwitches(config) {
  return withGradleProperties(config, (cfg) => {
    cfg.modResults = cfg.modResults.filter((p) => p.type !== 'property' || !SWITCHES.includes(p.key));
    for (const key of SWITCHES) cfg.modResults.push({ type: 'property', key, value: 'true' });
    return cfg;
  });
}

function withRules(config) {
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
      const rules = fs.readFileSync(file, 'utf8');
      // Idempotent: prebuild without --clean runs over the existing file.
      if (!rules.includes(MARK)) fs.writeFileSync(file, rules + RULES);
      return cfg;
    },
  ]);
}

module.exports = function withCodeShrinking(config) {
  return withRules(withSwitches(config));
};
