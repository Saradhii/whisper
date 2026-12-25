// Voice (text-to-speech) settings: enable spoken replies, auto-speak toggle,
// and a voice picker where each Kokoro voice can be previewed with a fixed
// sample line before selecting. The Kokoro model downloads on first preview/use.
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { radius, semibold, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import { Button } from '@/src/ui/Button';
import { Card, InUse, Progress, Rule } from '@/src/ui/Card';
import { tell } from '@/src/ui/Dialog';
import { Icon } from '@/src/ui/Icon';
import { GUTTER, Screen } from '@/src/ui/Screen';
import { SwitchRow } from '@/src/ui/SwitchRow';
import * as Tts from '@/src/voice/tts/TtsService';
import * as TtsStore from '@/src/voice/tts/TtsStore';
import { PREVIEW_TEXT, VOICES, type Voice } from '@/src/voice/tts/voices';

export default function VoiceSettings() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  useSyncExternalStore(TtsStore.subscribe, TtsStore.getVersion);
  const settings = TtsStore.get();

  // sid currently previewing, or a download %; null when idle.
  const [previewing, setPreviewing] = useState<number | null>(null);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);

  useEffect(() => {
    void TtsStore.init();
  }, []);

  const preview = async (voice: Voice) => {
    Tts.stop();
    setPreviewing(voice.sid);
    try {
      if (!(await Tts.isDownloaded())) {
        setDownloadPct(0);
        await Tts.ensureModel((p) => setDownloadPct(p.progress));
        setDownloadPct(null);
      }
      await Tts.speak(PREVIEW_TEXT, voice.sid);
    } catch (e) {
      setDownloadPct(null);
      tell('The voice did not play', e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewing(null);
    }
  };

  return (
    <Screen title="Voice and speech" subtitle="Spoken on this phone, without internet.">
      <FlatList
        data={settings.enabled ? VOICES : []}
        keyExtractor={(v) => String(v.sid)}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
        ListHeaderComponent={
          <>
            <Card>
              <SwitchRow
                label="Speak replies"
                hint="Adds a speaker button under the newest reply."
                value={settings.enabled}
                onChange={TtsStore.setEnabled}
              />
              {settings.enabled ? (
                <>
                  <Rule inset={16} />
                  <SwitchRow
                    label="Read every reply aloud"
                    hint="As soon as it is finished."
                    value={settings.autoSpeak}
                    onChange={TtsStore.setAutoSpeak}
                  />
                </>
              ) : null}
            </Card>
            {settings.enabled && downloadPct != null ? (
              <View style={styles.download}>
                <Text style={styles.downloadText}>Getting the voices: {Math.round(downloadPct * 100)}%</Text>
                <Progress value={downloadPct} />
              </View>
            ) : null}
            {settings.enabled ? <Text style={styles.section}>Voices</Text> : null}
          </>
        }
        renderItem={({ item, index }) => {
          const chosen = settings.voiceSid === item.sid;
          const playing = previewing === item.sid;
          return (
            // One card, drawn row by row so that the list stays a list.
            <View style={[styles.voice, index === 0 && styles.first, index === VOICES.length - 1 && styles.last]}>
              <Touchable
                style={[styles.play, playing && styles.playing]}
                onPress={() => preview(item)}
                disabled={previewing != null}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`Play ${item.name}`}>
                {playing ? (
                  <ActivityIndicator size="small" color={colors.deep} />
                ) : (
                  <Icon name="play" size={16} color={colors.ink} />
                )}
              </Touchable>
              <View style={styles.words}>
                <Text style={styles.name}>{item.name}</Text>
                <Text style={styles.about}>{item.description}</Text>
              </View>
              {chosen ? (
                <InUse />
              ) : (
                <Button
                  label="Use"
                  kind="quiet"
                  onPress={() => TtsStore.setVoice(item.sid)}
                  accessibilityLabel={`Use the ${item.name} voice`}
                />
              )}
            </View>
          );
        }}
      />
    </Screen>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    list: { paddingHorizontal: GUTTER, paddingTop: 4 },
    download: { gap: 8, marginTop: 16, marginHorizontal: 4 },
    downloadText: { ...type.meta, color: colors.ink2 },
    section: { ...type.ui, ...semibold, color: colors.ink2, marginLeft: 4, marginTop: 24, marginBottom: 9 },
    voice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      minHeight: 66,
      paddingHorizontal: 14,
      paddingVertical: 10,
      backgroundColor: colors.sheet,
      borderColor: colors.line,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderBottomWidth: 1,
    },
    first: { borderTopWidth: 1, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
    last: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg },
    play: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.well },
    playing: { backgroundColor: colors.soft },
    words: { flex: 1 },
    name: { ...type.row, ...semibold, color: colors.ink },
    about: { ...type.meta, color: colors.ink3 },
  });
