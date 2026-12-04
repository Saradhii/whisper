// Local Expo config plugin: ship a GGUF inside the APK so a fresh install can
// chat with no download (see src/models/bundled.ts for the choice and for how
// the app copies it out on first launch).
//
// At prebuild it puts the file in android/app/src/main/assets/models/, from
// (in order) $WHISPER_BUNDLE_MODEL_FILE, a cache under ~/.cache/whisper-bundle/,
// or a download from Hugging Face into that cache. It also marks .gguf as
// noCompress: the weights do not compress, and a stored entry copies out of
// the APK far faster than an inflated one.
//
// WHISPER_BUNDLE_MODEL=0 builds without it (the app then offers downloads as
// before). FILENAME and URL must match the BUNDLED_MODEL_ID entry in
// src/models/catalog.ts; bundled.test.ts checks that they do.
const { execFileSync } = require('child_process');
const { Buffer } = require('buffer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { withAppBuildGradle, withDangerousMod } = require('@expo/config-plugins');

const FILENAME = 'qwen3-1.7b-q4km.gguf';
const URL = 'https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf';
const ENABLED = process.env.WHISPER_BUNDLE_MODEL !== '0';

function sourceFile() {
  if (process.env.WHISPER_BUNDLE_MODEL_FILE) return process.env.WHISPER_BUNDLE_MODEL_FILE;
  const cached = path.join(os.homedir(), '.cache', 'whisper-bundle', FILENAME);
  if (fs.existsSync(cached) && fs.statSync(cached).size > 0) return cached;
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  const part = cached + '.part';
  console.log(`[withBundledModel] downloading ${URL}`);
  execFileSync('curl', ['-fL', '--retry', '4', '--retry-delay', '5', '-o', part, URL], {
    stdio: 'inherit',
  });
  // A real GGUF starts with the magic "GGUF"; an HTML error page does not.
  const head = Buffer.alloc(4);
  const fd = fs.openSync(part, 'r');
  fs.readSync(fd, head, 0, 4, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') !== 'GGUF') throw new Error(`[withBundledModel] ${URL} is not a GGUF`);
  fs.renameSync(part, cached);
  return cached;
}

function withModelAsset(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/assets/models');
      const dest = path.join(dir, FILENAME);
      fs.mkdirSync(dir, { recursive: true });
      const src = sourceFile();
      if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(src).size) {
        fs.copyFileSync(src, dest);
      }
      return cfg;
    },
  ]);
}

function withNoCompress(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes("noCompress 'gguf'")) {
      cfg.modResults.contents += `\nandroid {\n    androidResources {\n        noCompress 'gguf'\n    }\n}\n`;
    }
    return cfg;
  });
}

module.exports = function withBundledModel(config) {
  return ENABLED ? withNoCompress(withModelAsset(config)) : config;
};
module.exports.FILENAME = FILENAME;
module.exports.URL = URL;
