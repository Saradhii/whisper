// Live voice mode: a hands-free spoken conversation, on device. All of the
// conversation logic lives in src/voice/liveSession.ts; this screen renders its
// state: the flower, what the user said, what the assistant is saying, and a
// fix for whatever went wrong. Tap the flower to interrupt a reply (or to end
// your turn early); End leaves. No emoji.
import { useKeepAwake } from 'expo-keep-awake';
import { router } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

import { medium, mono, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import { Button } from '@/src/ui/Button';
import { Glow } from '@/src/ui/Glow';
import { Icon } from '@/src/ui/Icon';
import { LiveSession, type LivePhase, type LiveState } from '@/src/voice/liveSession';
import VoiceFlower, { FLOWER_BOX, type FlowerMood } from '@/src/voice/VoiceFlower';

const MOOD: Record<LivePhase, FlowerMood> = {
  preparing: 'waiting',
  paused: 'waiting',
  listening: 'listening',
  hearing: 'listening',
  transcribing: 'thinking',
  thinking: 'thinking',
  speaking: 'speaking',
  error: 'stopped',
};

const PHASE_LABEL: Record<LivePhase, string> = {
  preparing: 'Getting ready',
  paused: 'Paused',
  listening: 'Listening',
  hearing: 'Listening',
  transcribing: 'Writing it down',
  thinking: 'Thinking',
  speaking: 'Tap the flower to interrupt',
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
  const { height } = useSafeAreaFrame();
  // A hands-free conversation must not be ended by the screen dozing off.
  useKeepAwake();
  // The mic's level lives in a shared value that the flower reads on the UI
  // thread, so ten updates a second never re-render this screen.
  const level = useSharedValue(0);
  const [session] = useState(() => new LiveSession((unit) => level.set(Math.min(1, Math.max(0, unit || 0)))));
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
      <Glow name="voice" />

      <View style={styles.top}>
        <Touchable style={styles.leave} onPress={exit} accessibilityRole="button" accessibilityLabel="Back to the chat">
          <Icon name="chevron-down" size={22} color={colors.ink} />
        </Touchable>
        <Pressable onLongPress={() => setShowDiag((v) => !v)} accessibilityHint="Long-press to show microphone diagnostics">
          <Text style={styles.title}>Live</Text>
        </Pressable>
        <View style={styles.leave} />
      </View>

      <View style={styles.center}>
        <Pressable
          onPress={() => session.tap()}
          accessibilityRole="button"
          accessibilityLabel={phase === 'speaking' || phase === 'thinking' ? 'Interrupt' : 'I am done talking'}>
          <VoiceFlower mood={MOOD[phase]} level={level} size={Math.min(FLOWER_BOX, height * 0.41)} />
        </Pressable>

        <View style={styles.captions}>
          {userLine ? (
            <Text style={replyLine ? styles.asked : styles.said} numberOfLines={replyLine ? 2 : 4}>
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
            <Text style={styles.diag} numberOfLines={4}>
              {diagLine(state)}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.controls}>
        {problem?.kind === 'permission' ? (
          <Button size="lg" icon="settings-2" label="Open settings" onPress={() => void Linking.openSettings()} />
        ) : null}
        {problem?.kind === 'mic' ? (
          <Button size="lg" icon="mic" label="Restart mic" onPress={() => void session.restartMic()} />
        ) : null}
        {problem && problem.kind !== 'no-model' && problem.kind !== 'mic' ? (
          <Button size="lg" icon="rotate-cw" label="Retry" kind={problem.kind === 'permission' ? 'quiet' : 'solid'} onPress={() => session.retry()} />
        ) : null}
        <Button size="lg" icon="x" label="End" kind={problem && problem.kind !== 'no-model' ? 'quiet' : 'solid'} onPress={exit} />
      </View>
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 58, paddingHorizontal: 4 },
    leave: { width: 50, height: 50, alignItems: 'center', justifyContent: 'center' },
    title: { ...type.heading, color: colors.ink, padding: 8 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    captions: { alignItems: 'center', gap: 12, minHeight: 150, alignSelf: 'stretch', paddingHorizontal: 28 },
    said: { ...type.quote, color: colors.ink, textAlign: 'center' },
    asked: { ...type.note, color: colors.ink2, textAlign: 'center' },
    reply: { ...type.body, ...medium, color: colors.ink, fontSize: 19, lineHeight: 26, letterSpacing: -0.38, textAlign: 'center' },
    // Not ink3: this one lies on the light, not on the plain page.
    status: { ...type.row, color: colors.ink2, fontSize: 15, textAlign: 'center' },
    problem: { ...type.body, color: colors.danger },
    hint: { ...type.note, color: colors.ink, textAlign: 'center' },
    diag: { ...mono, color: colors.ink2, fontSize: 11, lineHeight: 16, textAlign: 'center' },
    controls: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 26 },
  });
