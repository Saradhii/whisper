// Local Expo config plugin: leave out the parts of the voice library that
// Whisper does not use.
//
// react-native-sherpa-onnx ships FFmpeg, to convert MP3 and the like, and a C++
// flavour of its interface that nothing links to. Whisper writes the voice's
// samples to a WAV file and plays that. libarchive stays: the voice is
// downloaded as a .tar.bz2.
//
// Applied during prebuild so it survives `expo prebuild --clean`.
const { withAppBuildGradle, withGradleProperties } = require('@expo/config-plugins');

// The library's own switch, see its docs/disable-ffmpeg.md.
const SWITCH = { type: 'property', key: 'sherpaOnnxDisableFfmpeg', value: 'true' };

const MARK = 'withSlimVoice';
const SNIPPET = `
// ${MARK}: see plugins/withSlimVoice.js
android.packagingOptions.jniLibs.excludes.add("**/libsherpa-onnx-cxx-api.so")
`;

module.exports = function withSlimVoice(config) {
  const switched = withGradleProperties(config, (cfg) => {
    cfg.modResults = cfg.modResults.filter((p) => p.type !== 'property' || p.key !== SWITCH.key);
    cfg.modResults.push(SWITCH);
    return cfg;
  });
  return withAppBuildGradle(switched, (cfg) => {
    // Idempotent: prebuild without --clean runs over the existing file.
    if (!cfg.modResults.contents.includes(MARK)) cfg.modResults.contents += SNIPPET;
    return cfg;
  });
};
