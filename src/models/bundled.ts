// The model shipped INSIDE the APK, so a fresh install can chat with no
// download. Chosen 2026-12-04 by the real-model corpus (82 turns + 3) run on
// every bundle-sized candidate:
//
//   model            size     right tool  right call  right answer
//   Qwen3 1.7B       1.11 GB  75          65          65
//   Qwen3.5 2B       1.28 GB  77          66          63   (~3.5x slower on host)
//   Llama 3.2 1B     0.81 GB  61          49          55
//   Qwen3.5 0.8B     0.53 GB  53          40          40
//   LFM2.5 1.2B      0.73 GB  18          18          36
//
// The GGUF is put in android/app/src/main/assets/models/ at prebuild by
// plugins/withBundledModel.js (stored uncompressed). llama.rn cannot read an
// Android asset directly (is_model_asset is iOS-only in RNLlamaJSI.cpp), so on
// first launch ModelManager copies it into the models dir once.
export const BUNDLED_MODEL_ID = 'qwen3-1.7b-q4km';

/** Path inside the APK's assets. Must match plugins/withBundledModel.js. */
export const bundledAssetPath = (filename: string) => `models/${filename}`;
