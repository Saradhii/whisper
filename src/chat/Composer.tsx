// The composer: the card you type into. It owns the whole bottom surface: the
// attachment, the text field, the model and mic buttons, the send button, and
// the recording takeover, so app/index.tsx passes state in and gets one element
// back rather than assembling three layout branches inline.
//
// It floats, so it is a sheet with a shadow. Every control in it is at least
// 36 dp, with room to spare around it for a thumb. The send button is ink the
// moment a press would do something and part of the card until then, where it
// reads as unavailable. While a new chat is empty a light wanders round the
// edge (EdgeLight); never while the model works, which needs the same cores.
import { useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, TextInput, View } from 'react-native';

import { medium, radius, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import { EdgeLight } from '@/src/ui/EdgeLight';
import { Icon, type IconName } from '@/src/ui/Icon';
import Waveform from '@/src/voice/Waveform';
import type { VoiceState } from '@/src/voice/useVoiceInput';

const CONTROL = 36;

export type ComposerProps = {
  value: string;
  onChangeText: (text: string) => void;

  /** Commit the message. Never called while `busy`. */
  onSend: () => void;
  /** Interrupt generation. Only reachable while `busy`. */
  onStop: () => void;
  /** A turn is in flight — send becomes stop, and input is frozen. */
  busy: boolean;
  /** The model is loaded and can take a turn. */
  ready: boolean;

  /** Active model's display name, for the chip. */
  modelName: string | null;
  /** There is none yet, but it is being downloaded. */
  modelComing: boolean;
  onPressModel: () => void;

  /** Attachment. `onPickImage` is null for a model without vision, which
   *  removes the pill rather than showing one that cannot be honored. */
  image: string | null;
  onPickImage: (() => void) | null;
  onRemoveImage: () => void;

  voice: {
    state: VoiceState;
    start: () => void;
    stop: () => void;
    cancel: () => void;
  };

  /** The chat is new and waits for its first words. */
  inviting: boolean;

  /** Safe-area bottom inset — the card floats, so it needs the gap itself. */
  bottomInset: number;
};

/** A round button of the bottom row, or a pill once it has words. */
function Control({
  icon,
  label,
  onPress,
  disabled = false,
  accessibilityLabel,
  busy = false,
  bare = false,
}: {
  icon: IconName;
  /** Words before the icon, which is then a small one that says "opens a list". */
  label?: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel: string;
  busy?: boolean;
  /** Without a ground of its own. */
  bare?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Touchable
      style={[styles.control, label ? styles.pill : null, bare && styles.bare, disabled && styles.dimmed]}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={accessibilityLabel}>
      {label ? (
        <Text style={styles.pillText} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
      {busy ? (
        <ActivityIndicator size="small" color={colors.orange} />
      ) : (
        <Icon name={icon} size={label ? 15 : 20} color={label ? colors.ink3 : colors.ink2} />
      )}
    </Touchable>
  );
}

export default function Composer({
  value,
  onChangeText,
  onSend,
  onStop,
  busy,
  ready,
  modelName,
  modelComing,
  onPressModel,
  image,
  onPickImage,
  onRemoveImage,
  voice,
  inviting,
  bottomInset,
}: ComposerProps) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [size, setSize] = useState({ width: 0, height: 0 });

  const recording = voice.state.status === 'recording';
  const transcribing = voice.state.status === 'transcribing';
  // Nothing to commit is a different state from "the model is not up yet", but
  // both make the button a no-op, so both render it neutral.
  const canSend = ready && !busy && (value.trim().length > 0 || image !== null);
  const live = busy || canSend;

  return (
    <View
      style={[styles.card, { marginBottom: bottomInset + 8 }]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setSize({ width, height });
      }}>
      {inviting ? <EdgeLight width={size.width} height={size.height} radius={radius.xl} /> : null}
      {recording ? (
        // Recording takes the card over: cancel, the live waveform, done. The
        // model button is gone on purpose: switching models mid-utterance is
        // not a thing anyone means to do.
        <>
          <View style={styles.wave}>
            <Waveform active />
          </View>
          <View style={styles.bottomRow}>
            <Touchable
              style={[styles.control, styles.pill]}
              onPress={voice.cancel}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Cancel recording">
              <Text style={styles.pillText}>Cancel</Text>
            </Touchable>
            <View style={styles.spacer} />
            <Touchable
              style={[styles.send, styles.sendLive]}
              onPress={voice.stop}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Finish recording and transcribe">
              <Icon name="check" size={20} color={colors.onButton} />
            </Touchable>
          </View>
        </>
      ) : (
        <>
          {image ? (
            <View style={styles.attached}>
              <Image source={{ uri: image }} style={styles.thumb} />
              <Touchable
                style={styles.thumbRemove}
                onPress={onRemoveImage}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Remove attached image">
                <Icon name="x" size={14} color={colors.onButton} />
              </Touchable>
            </View>
          ) : null}

          <TextInput
            style={styles.input}
            value={value}
            onChangeText={onChangeText}
            placeholder={
              transcribing ? 'Transcribing…' : ready ? 'Ask anything…' : modelName ? 'Loading…' : modelComing ? 'Once the model is here…' : 'Choose a model to start'
            }
            placeholderTextColor={colors.ink3}
            cursorColor={colors.orange}
            selectionColor={colors.orange + '55'}
            selectionHandleColor={colors.orange}
            editable={ready && !busy}
            multiline
            textAlignVertical="top"
          />

          <View style={styles.bottomRow}>
            {onPickImage && !image ? (
              <Control icon="plus" onPress={onPickImage} disabled={!ready || busy} accessibilityLabel="Attach an image" />
            ) : null}
            {modelName ? (
              <Control
                icon="chevron-down"
                label={modelName}
                onPress={onPressModel}
                accessibilityLabel={`Model: ${modelName}. Change model`}
              />
            ) : null}
            <View style={styles.spacer} />
            <Control
              icon="mic"
              bare
              busy={transcribing}
              onPress={voice.start}
              disabled={!ready || busy || transcribing}
              accessibilityLabel="Voice input"
            />
            <Touchable
              style={[styles.send, live && styles.sendLive]}
              onPress={busy ? onStop : onSend}
              disabled={!live}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityState={{ disabled: !live }}
              accessibilityLabel={busy ? 'Stop generating' : 'Send message'}>
              {busy ? <View style={styles.stop} /> : <Icon name="arrow-up" size={20} color={canSend ? colors.onButton : colors.ink3} />}
            </Touchable>
          </View>
        </>
      )}
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    card: {
      marginHorizontal: 12,
      backgroundColor: colors.sheet,
      borderRadius: radius.xl,
      borderWidth: 1,
      borderColor: colors.line,
      boxShadow: colors.float,
      padding: 9,
      gap: 8,
    },

    attached: { alignSelf: 'flex-start', margin: 5 },
    thumb: { width: 60, height: 60, borderRadius: radius.md },
    // Sits on the picture's corner rather than beside it as a "Remove" link:
    // inside a card this small, a text link competes with the placeholder.
    thumbRemove: {
      position: 'absolute',
      top: -7,
      right: -7,
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.button,
    },

    input: {
      ...type.body,
      color: colors.ink,
      lineHeight: 22,
      paddingHorizontal: 8,
      paddingTop: 6,
      paddingBottom: 0,
      // An empty card keeps its proportions instead of collapsing to one line;
      // a long message gets five before it starts to scroll.
      minHeight: 40,
      maxHeight: 124,
    },

    wave: { height: 40, justifyContent: 'center' },

    bottomRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    spacer: { flex: 1 },

    control: {
      width: CONTROL,
      height: CONTROL,
      borderRadius: CONTROL / 2,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      backgroundColor: colors.well,
    },
    pill: { width: 'auto', maxWidth: 170, paddingLeft: 14, paddingRight: 12 },
    pillText: { ...type.ui, ...medium, color: colors.ink2, flexShrink: 1 },
    bare: { backgroundColor: 'transparent' },

    send: {
      width: CONTROL + 2,
      height: CONTROL + 2,
      borderRadius: CONTROL / 2 + 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.well,
    },
    sendLive: { backgroundColor: colors.button, boxShadow: colors.lift },
    stop: { width: 12, height: 12, borderRadius: 3, backgroundColor: colors.onButton },

    dimmed: { opacity: 0.4 },
  });
