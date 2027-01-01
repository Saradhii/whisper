// On Android the fonts are built into the app (expo-font in app.json), where
// React Native finds them by file name. Nothing is left to load.
//
// The app is laid out underneath the opening. While the fonts still had to be
// loaded, some of it was measured with Android's own font and then drawn with
// ours: the first button read "Choose a", and icons lost their tops.
export const FONTS = {};
