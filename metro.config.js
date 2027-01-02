// Expo's Metro config, plus one thing: a module runs when something in it is
// first used, not when the file that imports it is. Otherwise opening the app
// would also load what most launches never touch, above all the speech
// libraries (react-native-sherpa-onnx loads four of them as it is imported).
//
// So nothing may count on an import alone to do something. What has to happen
// at the start is called from app/_layout.tsx.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

const { getTransformOptions } = config.transformer;
config.transformer.getTransformOptions = async (...args) => {
  const options = await getTransformOptions?.(...args);
  return { ...options, transform: { ...options?.transform, inlineRequires: true } };
};

module.exports = config;
