import { InstrumentSans_600SemiBold } from '@expo-google-fonts/instrument-sans/600SemiBold';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { Component, useCallback, useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { installLifecycle } from '@/src/engine/runtime';
import * as ModelManager from '@/src/models/ModelManager';
import * as Settings from '@/src/settings/store';
import AnimatedSplash, { SYSTEM_FADE_MS, type Opening } from '@/src/splash/AnimatedSplash';
import { ThemeProvider, Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';

// Hold the native splash (a blank frame in the opening's ground colour,
// cold-start only by OS design) until the font is ready and it is known which
// opening to play, then hand off to the animated overlay with the same first
// frame — the app mounts and starts loading the model underneath it.
SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ duration: SYSTEM_FADE_MS });

// A notification may open another screen first. The way back is still the chat.
export const unstable_settings = { initialRouteName: 'index' };

// Without a handler, scheduled reminders are silently suppressed while the
// app is foregrounded (SDK 52+ default) — a "remind me in 2 minutes" that the
// user watches never appear reads as the assistant lying.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

// Last-resort error boundary: a render throw (e.g. markdown parsing a
// pathological model reply) becomes a recoverable screen, not a white screen.
// Styles arrive as a prop because a class component can't call useTheme.
class ErrorBoundary extends Component<
  { children: ReactNode; styles: BoundaryStyles },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { styles } = this.props;
    if (this.state.error) {
      return (
        <View style={styles.root}>
          <Text style={styles.title}>Something went wrong</Text>
          <Text style={styles.detail}>{this.state.error.message}</Text>
          <Touchable style={styles.btn} onPress={() => this.setState({ error: null })}>
            <Text style={styles.btnText}>Try again</Text>
          </Touchable>
        </View>
      );
    }
    return this.props.children;
  }
}

type BoundaryStyles = ReturnType<typeof createBoundaryStyles>;

const createBoundaryStyles = (colors: Colors) =>
  StyleSheet.create({
    root: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      gap: 12,
      backgroundColor: colors.bg,
    },
    title: { color: colors.text, fontSize: 17, fontWeight: '700' },
    detail: { color: colors.textSecondary, fontSize: 13, textAlign: 'center' },
    btn: {
      backgroundColor: colors.primary,
      borderRadius: 18,
      paddingHorizontal: 20,
      paddingVertical: 12,
      marginTop: 8,
    },
    btnText: { color: colors.onPrimary, fontWeight: '600' },
  });

export default function RootLayout() {
  const [fontsLoaded, fontsFailed] = useFonts({ InstrumentSans_600SemiBold });
  const [opening, setOpening] = useState<Opening | null>(null);
  const [splashDone, setSplashDone] = useState(false);
  const canOpen = (fontsLoaded || fontsFailed !== null) && opening !== null;

  useEffect(() => {
    if (canOpen) SplashScreen.hideAsync().catch(() => {});
  }, [canOpen]);

  useEffect(() => {
    installLifecycle();
  }, []);

  // Loaded at the root, not per screen: the chosen appearance has to be known
  // before the first frame or the app flashes light and then repaints. The
  // opening depends on it too, and on whether there is a model to talk to.
  useEffect(() => {
    void Promise.allSettled([Settings.init(), ModelManager.init()]).then(() => setOpening(whichOpening()));
  }, []);

  const finishOpening = useCallback(() => {
    setSplashDone(true);
    if (!Settings.get().seenOpening) Settings.set({ seenOpening: true });
  }, []);

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <KeyboardProvider>
          <ThemedRoot opening={canOpen && !splashDone ? opening : null} onOpened={finishOpening} covered={!splashDone} />
        </KeyboardProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function whichOpening(): Opening {
  if (Settings.get().seenOpening) return 'short';
  const started = ModelManager.allModels().some((m) => {
    const s = ModelManager.getStatus(m.id);
    return s.installed || s.downloading || s.paused;
  });
  return started ? 'full' : 'welcome';
}

// Split out so it can read the theme that RootLayout provides.
function ThemedRoot({
  opening,
  onOpened,
  covered,
}: {
  /** The opening to play, or null when there is none on screen. */
  opening: Opening | null;
  onOpened: () => void;
  /** The app cannot be seen yet, so a screen reader should not find it either. */
  covered: boolean;
}) {
  const { colors, scheme } = useTheme();
  const boundaryStyles = useThemedStyles(createBoundaryStyles);

  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <View
        style={rootStyles.fill}
        importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={covered}>
        <ErrorBoundary styles={boundaryStyles}>
          <Stack
            screenOptions={{
              headerShown: false,
              // Without this the navigator's own background stays white and
              // flashes between screens on dark.
              contentStyle: { backgroundColor: colors.bg },
            }}
          />
        </ErrorBoundary>
      </View>
      {opening ? <AnimatedSplash opening={opening} onDone={onOpened} /> : null}
    </>
  );
}

const rootStyles = StyleSheet.create({ fill: { flex: 1 } });
