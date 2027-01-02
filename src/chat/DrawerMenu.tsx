// Left slide-in menu for the chat screen: "New chat" and the conversation
// history at the top, Models and Settings pinned to the bottom.
//
// Deliberately not @react-navigation/drawer — that pulls in
// react-native-gesture-handler, a new native dependency and therefore a full
// rebuild, and its layout isn't shaped for a pinned bottom section. A Modal
// hosts the panel so it covers the status bar (the chat screen's root is
// already inset by the safe area) and so Android's back button closes it via
// onRequestClose.
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AccessibilityInfo,
  Modal,
  PanResponder,
  SectionList,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import * as ChatStore from '@/src/chat/store';
import { duration, easeOut, medium, radius, semibold, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import { useArrival } from '@/src/ui/arrival';
import { Button } from '@/src/ui/Button';
import { ask } from '@/src/ui/Dialog';
import { Flower } from '@/src/ui/Flower';
import { Icon, type IconName } from '@/src/ui/Icon';

import { byDay, when } from './history';

const CLOSE_MS = duration.quick;

export default function DrawerMenu({
  open,
  onClose,
  onBeforeSwitch,
}: {
  open: boolean;
  onClose: () => void;
  /** Runs before the open conversation changes. The chat screen abandons its
   *  in-flight turn here — without it the turn kept streaming into whatever
   *  conversation was about to replace the one it belonged to. */
  onBeforeSwitch: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const panelWidth = Math.min(330, Math.round(width * 0.84));

  useSyncExternalStore(ChatStore.subscribe, ChatStore.getVersion);
  const sections = byDay(ChatStore.list(), new Date());
  const currentId = ChatStore.getCurrentId();

  // Stays mounted through the close animation so the panel can slide out
  // instead of vanishing the moment `open` flips false.
  const [mounted, setMounted] = useState(open);
  // React's "adjust state during render" pattern: the panel must exist in the
  // same commit that starts the entrance animation, and doing this in an effect
  // would cost an extra render pass before anything is on screen.
  if (open && !mounted) setMounted(true);

  // Two shared values, split by who writes them: `progress` is driven only by
  // the effect below, `drag` only by the gesture. Keeping the gesture off
  // `progress` is what lets it stay an effect dependency.
  const progress = useSharedValue(0); // 0 = closed, 1 = fully open
  const drag = useSharedValue(0); // live finger offset in px, <= 0
  const reduceMotion = useRef(false);
  const { mark, onArrived } = useArrival();

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((r) => {
        if (!cancelled) reduceMotion.current = r;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Runs after the panel is mounted, so the entrance animation always has a
  // rendered view to drive.
  useEffect(() => {
    if (!mounted) return;
    if (open) {
      progress.value = withTiming(
        1,
        { duration: reduceMotion.current ? 0 : duration.base, easing: easeOut },
        (finished) => {
          'worklet';
          if (finished) runOnJS(onArrived)();
        },
      );
    } else {
      progress.value = withTiming(
        0,
        { duration: reduceMotion.current ? 0 : CLOSE_MS },
        (finished) => {
          'worklet';
          if (finished) runOnJS(setMounted)(false);
        },
      );
    }
  }, [open, mounted, progress, onArrived]);

  // useMemo, not useRef: the handlers are read during render, and this also
  // keeps them off stale props (panelWidth changes on rotation).
  const pan = useMemo(
    () =>
      PanResponder.create({
        // Capture-phase: the conversation FlatList is a child scroll view and
        // would otherwise claim the gesture first, so the panel never sees the
        // drag. The predicate stays strict — only clearly-horizontal leftward
        // movement is intercepted, leaving vertical list scrolling intact.
        onMoveShouldSetPanResponderCapture: (_e, g) =>
          g.dx < -6 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onMoveShouldSetPanResponder: (_e, g) => g.dx < -6 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderMove: (_e, g) => {
          drag.value = Math.max(-panelWidth, Math.min(0, g.dx));
        },
        onPanResponderRelease: (_e, g) => {
          const dismissed = g.dx < -panelWidth / 3 || g.vx < -0.5;
          // Either way the finger offset returns to zero — on dismiss it runs
          // alongside the close animation so the two converge instead of jumping.
          drag.value = withTiming(0, { duration: dismissed ? CLOSE_MS : 140 });
          if (dismissed) onClose();
        },
        onPanResponderTerminate: () => {
          drag.value = withTiming(0, { duration: 140 });
        },
      }),
    // `drag` is intentionally absent: shared values are stable for the lifetime
    // of the component, and listing it here would make the gesture a "value
    // passed to a hook" that it is then not allowed to write to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panelWidth, onClose],
  );

  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -panelWidth * (1 - progress.value) + drag.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, progress.value * (1 + drag.value / panelWidth)),
  }));

  const goto = useCallback(
    (path: '/settings' | '/models') => {
      onClose();
      router.push(path);
    },
    [onClose],
  );

  const openChat = useCallback(
    async (id: string) => {
      onClose();
      if (id !== currentId) onBeforeSwitch();
      await ChatStore.open(id);
    },
    [onClose, onBeforeSwitch, currentId],
  );

  const newChat = useCallback(async () => {
    onClose();
    // Only a turn in progress makes this a switch; on an idle empty chat
    // startNew() is a no-op and an abort would be harmless but pointless.
    if (currentId || ChatStore.getCurrentMessages().length) onBeforeSwitch();
    await ChatStore.startNew();
  }, [onClose, onBeforeSwitch, currentId]);

  const confirmDelete = useCallback((id: string, title: string) => {
    const remove = () => {
      // Deleting the conversation a turn is streaming into is a switch:
      // the same leak, with the transcript about to be deleted outright.
      if (id === ChatStore.getCurrentId()) onBeforeSwitch();
      void ChatStore.remove(id);
    };
    ask({
      title: 'Delete this chat?',
      message: `“${title}” will be gone from this phone, and it is nowhere else.`,
      choices: [{ label: 'Delete', kind: 'delete', onPress: remove }],
    });
  }, [onBeforeSwitch]);

  if (!mounted) return null;

  return (
    <Modal
      visible
      transparent
      // The slide is ours; the Modal itself must not animate on top of it.
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}>
      <View style={styles.fill}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Touchable feedback="none"
            style={styles.fill}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close menu"
          />
        </Animated.View>

        <Animated.View
          style={[styles.panel, { width: panelWidth, paddingTop: insets.top + 8 }, panelStyle]}>
          {/* The responder lives on a plain View: touch-handler props are not
              reliably forwarded through Reanimated's animated wrapper. */}
          <View nativeID={mark} style={styles.fill} {...pan.panHandlers}>
            <View style={styles.brand}>
              <Flower size={24} />
              <Text style={styles.name}>Whisper</Text>
            </View>
            <Button
              label="New chat"
              icon="square-pen"
              size="lg"
              style={styles.newChat}
              onPress={() => void newChat()}
              accessibilityLabel="Start a new chat"
            />

            <SectionList
              sections={sections}
              keyExtractor={(item) => item.id}
              style={styles.list}
              contentContainerStyle={styles.listContent}
              stickySectionHeadersEnabled={false}
              showsVerticalScrollIndicator={false}
              ListEmptyComponent={
                <Text style={styles.empty}>No chats yet. Whatever you talk about stays on this phone.</Text>
              }
              renderSectionHeader={({ section }) => <Text style={styles.day}>{section.title}</Text>}
              renderItem={({ item }) => {
                const open = item.id === currentId;
                const remove = () => confirmDelete(item.id, item.title);
                return (
                  <Touchable
                    style={[styles.row, open && styles.rowOpen]}
                    onPress={() => void openChat(item.id)}
                    onLongPress={remove}
                    delayLongPress={350}
                    accessibilityRole="button"
                    accessibilityState={{ selected: open }}
                    accessibilityHint="Hold to delete"
                    accessibilityLabel={`Open chat: ${item.title}`}>
                    <Text style={[styles.rowTitle, open && styles.rowTitleOpen]} numberOfLines={1}>
                      {item.title}
                    </Text>
                    {open ? (
                      <Touchable
                        style={styles.remove}
                        onPress={remove}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel={`Delete chat: ${item.title}`}>
                        <Icon name="trash-2" size={18} color={colors.ink3} />
                      </Touchable>
                    ) : (
                      <Text style={styles.rowWhen}>{when(item.updatedAt, new Date())}</Text>
                    )}
                  </Touchable>
                );
              }}
            />

            <View style={[styles.footer, { paddingBottom: insets.bottom + 8 }]}>
              <FooterRow icon="box" label="Models" accessibilityLabel="Manage models" onPress={() => goto('/models')} />
              <FooterRow icon="settings-2" label="Settings" onPress={() => goto('/settings')} />
            </View>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

function FooterRow({
  icon,
  label,
  accessibilityLabel,
  onPress,
}: {
  icon: IconName;
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Touchable style={styles.footerRow} onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}>
      <Icon name={icon} size={20} color={colors.ink2} />
      <Text style={styles.footerText}>{label}</Text>
    </Touchable>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    fill: { flex: 1 },
    backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.scrim },
    panel: {
      position: 'absolute',
      left: 0,
      top: 0,
      bottom: 0,
      backgroundColor: colors.bg,
      boxShadow: '0 0 48px rgba(0,0,0,0.22)',
    },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 14 },
    name: { ...semibold, color: colors.ink, fontSize: 20, letterSpacing: -0.5 },
    newChat: { marginHorizontal: 16, marginTop: 4, marginBottom: 6, minHeight: 48 },
    list: { flex: 1 },
    listContent: { paddingHorizontal: 10, paddingBottom: 16 },
    day: { ...type.meta, ...medium, color: colors.ink3, paddingHorizontal: 12, paddingTop: 18, paddingBottom: 6 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      minHeight: 48,
      paddingLeft: 13,
      paddingRight: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    rowOpen: { backgroundColor: colors.sheet, borderColor: colors.line, boxShadow: colors.lift, paddingRight: 4 },
    rowTitle: { ...type.row, color: colors.ink, flex: 1 },
    rowTitleOpen: semibold,
    rowWhen: { ...type.meta, color: colors.ink3, fontSize: 12.5 },
    remove: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
    empty: { ...type.note, color: colors.ink3, paddingHorizontal: 12, paddingTop: 20 },
    footer: { marginHorizontal: 16, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8 },
    footerRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 50, paddingHorizontal: 6, borderRadius: radius.md },
    footerText: { ...type.row, color: colors.ink },
  });
