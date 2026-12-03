// Live voice mode: a hands-free spoken conversation, on device. All of the
// conversation logic lives in src/voice/liveSession.ts; this screen renders
// its state: the orb, what the user said, what the assistant is saying, and a
// fix for whatever went wrong. Tap the orb to interrupt a reply (or to end
// your turn early); End leaves. No emoji.
import { Ionicons } from '@expo/vector-icons';
import { useKeepAwake } from 'expo-keep-awake';
import { router } from 'expo-router';
import { useVoiceAmplitude } from 'expo-thinking-orbs';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import LiveOrb, { type OrbPhase } from '@/src/voice/LiveOrb';
import { LiveSession, type LivePhase, type LiveState } from '@/src/voice/liveSession';

const ORB: Record<LivePhase, OrbPhase> = {
  preparing: 'connecting',
  paused: 'connecting',
  listening: 'listening',
  hearing: 'listening',
  transcribing: 'thinking',
  thinking: 'thinking',
  speaking: 'speaking',
  error: 'error',
};

const PHASE_LABEL: Record<LivePhase, string> = {
  preparing: 'Getting ready…',
  paused: 'Paused',
  listening: 'Listening…',
  hearing: 'Listening…',
  transcribing: 'Heard you — transcribing…',
  thinking: 'Thinking…',
  speaking: 'Speaking — tap the orb to interrupt',
  error: 'Live conversation stopped',
};

function diagLine(s: LiveState): string {
  const d = s.diag;
  if (d.health === 'closed') return 'mic: closed';
  return (
    `mic (${d.source}): ${d.health} · ${d.frames} frames · ${d.fps}/s · ` +
    `level ${d.levelDb} dB · floor ${d.floorDb} dB · speech > ${d.onDb} dB · peak ${d.peakDb} dB`
  );
}

export default function Live() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  // A hands-free conversation must not be ended by the screen dozing off.
  useKeepAwake();
  // Mic level lives in a SharedValue read by the orb on the UI thread, so
  // ten level updates a second never re-render this screen.
  const mic = useVoiceAmplitude();
  const [session] = useState(() => new LiveSession((unit) => mic.set(unit)));
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const [showDiag, setShowDiag] = useState(false);

  useEffect(() => {
    void session.start();
    return () => session.dispose();
  }, [session]);

  const exit = () => {
    session.dispose();
    router.back();
  };

  const { phase, problem } = state;
  const userLine = state.heard && phase !== 'hearing' ? state.heard : '';
  const replyLine = phase === 'listening' || phase === 'hearing' ? '' : state.reply;
  const statusLine = problem?.message ?? state.status ?? PHASE_LABEL[phase];
  // Diagnostics are shown whenever something is wrong with listening, and on
  // demand (long-press the title) otherwise.
  const diagVisible = showDiag || problem?.kind === 'mic' || (!!state.hint && phase === 'listening');

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <Pressable
        style={styles.top}
        onLongPress={() => setShowDiag((v) => !v)}
        accessibilityHint="Long-press to show microphone diagnostics">
        <Text style={styles.title}>Live</Text>
      </Pressable>

      <View style={styles.center}>
        <Pressable
          onPress={() => session.tap()}
          accessibilityRole="button"
          accessibilityLabel={
            phase === 'speaking' || phase === 'thinking' ? 'Interrupt' : 'Voice orb'
          }>
          <LiveOrb phase={ORB[phase]} level={mic.level} />
        </Pressable>

        <View style={styles.captions}>
          {userLine ? (
            <Text style={styles.heard} numberOfLines={3}>
              {`“${userLine}”`}
            </Text>
          ) : null}
          {replyLine ? (
            <Text style={styles.reply} numberOfLines={6}>
              {replyLine}
            </Text>
          ) : null}
          <Text style={[styles.status, problem ? styles.problem : null]} numberOfLines={4}>
            {statusLine}
          </Text>
          {state.hint && !problem ? (
            <Text style={styles.hint} numberOfLines={3}>
              {state.hint}
            </Text>
          ) : null}
          {diagVisible ? (
            <Text style={styles.diag} numberOfLines={3}>
              {diagLine(state)}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.controls}>
        {problem?.kind === 'permission' ? (
          <Action
            label="Open settings"
            icon="settings-outline"
            color={colors.primary}
            iconColor={colors.onPrimary}
            onPress={() => void Linking.openSettings()}
            styles={styles}
          />
        ) : null}
        {problem?.kind === 'mic' ? (
          <Action
            label="Restart mic"
            icon="mic-outline"
            color={colors.primary}
            iconColor={colors.onPrimary}
            onPress={() => void session.restartMic()}
            styles={styles}
          />
        ) : null}
        {problem && problem.kind !== 'no-model' && problem.kind !== 'mic' ? (
          <Action
            label="Retry"
            icon="refresh-outline"
            color={colors.primary}
            iconColor={colors.onPrimary}
            onPress={() => session.retry()}
            styles={styles}
          />
        ) : null}
        <Action
          label="End"
          icon="close-outline"
          color={colors.danger}
          iconColor={colors.onPrimary}
          onPress={exit}
          styles={styles}
        />
      </View>
    </View>
  );
}

function Action({
  label,
  icon,
  color,
  iconColor,
  onPress,
  styles,
}: {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
  iconColor: string;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <View style={styles.controlCol}>
      <Touchable
        style={[styles.actionBtn, { backgroundColor: color }]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}>
        <Ionicons name={icon} size={26} color={iconColor} />
      </Touchable>
      <Text style={styles.actionLabel}>{label}</Text>
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg, alignItems: 'center' },
    top: { paddingVertical: 12, paddingHorizontal: 24 },
    title: { color: colors.text, fontSize: 16, fontWeight: '700' },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 32,
      paddingHorizontal: 28,
      alignSelf: 'stretch',
    },
    captions: { alignItems: 'center', gap: 10, minHeight: 120, alignSelf: 'stretch' },
    heard: {
      color: colors.textSecondary,
      fontSize: 15,
      lineHeight: 21,
      textAlign: 'center',
      fontStyle: 'italic',
    },
    reply: { color: colors.text, fontSize: 18, lineHeight: 25, textAlign: 'center' },
    status: { color: colors.textSecondary, fontSize: 15, lineHeight: 21, textAlign: 'center' },
    problem: { color: colors.danger },
    hint: { color: colors.warn, fontSize: 14, lineHeight: 20, textAlign: 'center' },
    diag: { color: colors.textFaint, fontSize: 11, lineHeight: 15, textAlign: 'center' },
    controls: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'center',
      gap: 32,
      paddingBottom: 24,
    },
    controlCol: { alignItems: 'center', gap: 8 },
    actionBtn: {
      width: 64,
      height: 64,
      borderRadius: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionLabel: { color: colors.textSecondary, fontSize: 13 },
  });
