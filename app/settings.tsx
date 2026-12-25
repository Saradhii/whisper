// Settings: the small set of controls a daily user needs: how it looks, reply
// style and length, instructions of one's own, and the way to voice and activity.
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import * as Settings from '@/src/settings/store';
import { radius, semibold, Touchable, type, useTheme, useThemedStyles, type Appearance, type Colors } from '@/src/theme';
import { Card, Rule } from '@/src/ui/Card';
import { Icon, type IconName } from '@/src/ui/Icon';
import { GUTTER, Screen } from '@/src/ui/Screen';
import { Segmented } from '@/src/ui/Segmented';
import * as TtsStore from '@/src/voice/tts/TtsStore';
import { VOICES } from '@/src/voice/tts/voices';

const APPEARANCES: { label: string; value: Appearance }[] = [
  { label: 'System', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
];

const TEMPS = [
  { label: 'Precise', value: 0.3 },
  { label: 'Balanced', value: 0.7 },
  { label: 'Creative', value: 1.0 },
];

const LENGTHS = [
  { label: 'Short', value: 512 },
  { label: 'Normal', value: 1024 },
  { label: 'Long', value: Settings.MAX_REPLY },
];

export default function SettingsScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  useSyncExternalStore(Settings.subscribe, Settings.getVersion);
  useSyncExternalStore(TtsStore.subscribe, TtsStore.getVersion);
  const s = Settings.get();

  useEffect(() => {
    void Settings.init();
    void TtsStore.init();
  }, []);

  return (
    <Screen title="Settings">
      <KeyboardAwareScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled">
        <Card>
          <LinkRow icon="volume-2" label="Voice and speech" hint={voiceLine()} onPress={() => router.push('/voice-settings')} />
          <Rule inset={50} />
          <LinkRow icon="activity" label="Activity and speed" hint="What it did, step by step" onPress={() => router.push('/activity')} />
        </Card>

        <Section title="Appearance">
          <Segmented label="Appearance" options={APPEARANCES} value={s.appearance} onChange={(appearance) => Settings.set({ appearance })} />
        </Section>
        <Section title="Reply style">
          <Segmented label="Reply style" options={TEMPS} value={s.temperature} onChange={(temperature) => Settings.set({ temperature })} />
        </Section>
        <Section title="Reply length">
          <Segmented label="Reply length" options={LENGTHS} value={s.maxTokens} onChange={(maxTokens) => Settings.set({ maxTokens })} />
        </Section>

        <Section title="Your instructions">
          <TextInput
            style={styles.input}
            value={s.personaExtra}
            onChangeText={(text) => Settings.set({ personaExtra: text })}
            placeholder="For every chat. For example: Answer briefly. I’m a nurse; use plain language."
            placeholderTextColor={colors.ink3}
            cursorColor={colors.orange}
            accessibilityLabel="Your instructions"
            multiline
            textAlignVertical="top"
            maxLength={600}
          />
        </Section>

        <Text style={styles.privacy}>
          Chats, voice and settings stay on this phone. Whisper only goes online to download models
          and, when a request needs it, to search the web, read a page or look up an address.
        </Text>
        <Text style={styles.version}>{versionLine()}</Text>
      </KeyboardAwareScrollView>
    </Screen>
  );
}

function voiceLine(): string {
  const tts = TtsStore.get();
  if (!tts.enabled) return 'Off';
  const name = VOICES.find((v) => v.sid === tts.voiceSid)?.name ?? '';
  return tts.autoSpeak ? `${name} · reads replies aloud` : name;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

function LinkRow({ icon, label, hint, onPress }: { icon: IconName; label: string; hint: string; onPress: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Touchable style={styles.link} onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}>
      <Icon name={icon} size={20} color={colors.ink2} />
      <View style={styles.linkWords}>
        <Text style={styles.linkLabel}>{label}</Text>
        <Text style={styles.linkHint}>{hint}</Text>
      </View>
      <Icon name="chevron-right" size={18} color={colors.ink4} />
    </Touchable>
  );
}

/**
 * "Whisper 1.1.0 (9)" — the app.json version plus the Android build number, so
 * a screenshot of this screen is enough to reproduce a bug report against the
 * exact build. expoConfig is null in Expo Go, where the line simply doesn't
 * render.
 */
function versionLine(): string {
  const version = Constants.expoConfig?.version;
  if (!version) return '';
  const code = Constants.expoConfig?.android?.versionCode;
  return `Whisper ${version}${code ? ` (${code})` : ''}`;
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    content: { paddingHorizontal: GUTTER, paddingTop: 4 },
    link: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingHorizontal: 16, paddingVertical: 10 },
    linkWords: { flex: 1 },
    linkLabel: { ...type.row, color: colors.ink },
    linkHint: { ...type.meta, color: colors.ink3 },
    section: { marginTop: 24, gap: 9 },
    sectionTitle: { ...type.ui, ...semibold, color: colors.ink2, marginLeft: 4 },
    input: {
      ...type.body,
      color: colors.ink,
      fontSize: 15,
      lineHeight: 22,
      minHeight: 76,
      backgroundColor: colors.sheet,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.line,
      paddingHorizontal: 16,
      paddingVertical: 13,
    },
    privacy: { ...type.meta, color: colors.ink3, marginTop: 24, marginHorizontal: 4 },
    version: { ...type.meta, color: colors.ink3, marginTop: 10, marginHorizontal: 4 },
  });
