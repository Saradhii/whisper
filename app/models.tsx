// Model management screen: download / cancel / delete models, pick the active
// one, and add other builds of Gemma 4 by link.
import * as Device from 'expo-device';
import * as FileSystem from 'expo-file-system/legacy';
import * as Notifications from 'expo-notifications';
import { router, useLocalSearchParams } from 'expo-router';
import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Ionicons } from '@expo/vector-icons';

import * as Engine from '@/src/engine/runtime';
import { formatBytes, isShortOfMemory, type ModelSpec } from '@/src/models/catalog';
import * as ModelManager from '@/src/models/ModelManager';
import { Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';

export default function Models() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const version = useSyncExternalStore(ModelManager.subscribe, ModelManager.getVersion);

  const [freeDisk, setFreeDisk] = useState<number | null>(null);
  const [old, setOld] = useState({ models: 0, bytes: 0 });
  const deviceRam = Device.totalMemory;

  useEffect(() => {
    void ModelManager.init();
  }, []);
  // Refresh the free-space readout whenever models change on disk.
  useEffect(() => {
    FileSystem.getFreeDiskStorageAsync().then(setFreeDisk).catch(() => {});
    ModelManager.oldFiles().then(setOld).catch(() => {});
  }, [version]);

  const active = ModelManager.getActive();

  // Cancel throws the partial file away; past a few seconds of downloading
  // that is real data (and maybe mobile data) lost, so ask — Pause keeps it.
  const confirmCancel = (spec: ModelSpec) => {
    const written = ModelManager.getStatus(spec.id).bytesWritten;
    if (written < 50 * 1024 * 1024) {
      void ModelManager.cancelDownload(spec.id);
      return;
    }
    Alert.alert('Cancel download?', `The ${formatBytes(written)} downloaded so far will be deleted. Pause keeps it so you can resume later.`, [
      { text: 'Keep downloading', style: 'cancel' },
      { text: 'Delete partial file', style: 'destructive', onPress: () => void ModelManager.cancelDownload(spec.id) },
    ]);
  };

  const confirmDelete = (spec: ModelSpec) => {
    Alert.alert('Delete model?', `${spec.name} will be removed from this device.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          if (active?.id === spec.id) await Engine.release(); // free native memory first
          await ModelManager.remove(spec);
        },
      },
    ]);
  };

  const confirmRemoveOld = () => {
    Alert.alert(
      'Delete old files?',
      `Models from earlier versions of Whisper${old.models ? '' : ', and test recordings,'} do not work with this one. Deleting them frees ${formatBytes(old.bytes)}. Your chats are kept.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => void ModelManager.removeOldFiles() },
      ],
    );
  };

  const runDownload = async (spec: ModelSpec, mobile: boolean) => {
    // For the progress in the notification bar. It downloads without it, too.
    await Notifications.requestPermissionsAsync().catch(() => {});
    await ModelManager.download(spec, { mobile }).catch((e: unknown) => {
      Alert.alert('Download failed', e instanceof Error ? e.message : String(e));
    });
  };

  // Multi-GB downloads deserve informed consent: the size, that it's one-time,
  // and what it may cost.
  const startDownload = (spec: ModelSpec) => {
    const status = ModelManager.getStatus(spec.id);
    const connection = ModelManager.connection();
    const free = connection === 'free';
    if (free && (status.paused || spec.sizeBytes < 500 * 1024 * 1024)) {
      void runDownload(spec, false);
      return;
    }
    const about = status.paused
      ? `${formatBytes(status.bytesWritten)} is already here.`
      : `This is a one-time ${formatBytes(spec.sizeBytes)} download. It goes on when you leave the app, and a notification shows how far it is.`;
    if (free) {
      Alert.alert(`Download ${spec.name}?`, about, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Download', onPress: () => void runDownload(spec, false) },
      ]);
      return;
    }
    const where = connection === 'none' ? 'You are offline.' : 'You are not on Wi-Fi.';
    Alert.alert(
      `${status.paused ? 'Resume' : 'Download'} ${spec.name}?`,
      `${about}\n\n${where} On mobile data it uses up your plan.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Use mobile data', onPress: () => void runDownload(spec, true) },
        { text: 'Wait for Wi-Fi', onPress: () => void runDownload(spec, false) },
      ],
    );
  };

  // The Resume button on the notification leads here.
  const { resume } = useLocalSearchParams<{ resume?: string }>();
  useEffect(() => {
    if (!resume) return;
    router.setParams({ resume: undefined });
    void ModelManager.init().then(() => {
      const spec = ModelManager.getModel(resume);
      if (spec && ModelManager.getStatus(spec.id).paused) startDownload(spec);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per tap
  }, [resume]);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Touchable style={styles.backRow} onPress={() => router.back()} hitSlop={12}>
          <Ionicons name="chevron-back" size={18} color={colors.primary} />
          <Text style={styles.back}>Chat</Text>
        </Touchable>
        <Text style={styles.title}>Models</Text>
        <Text style={styles.subtitle}>
          {deviceRam ? `${formatBytes(deviceRam)} RAM` : 'RAM unknown'}
          {freeDisk != null ? ` · ${formatBytes(freeDisk)} free storage` : ''}
        </Text>
      </View>

      <ScrollView contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom + 24 }]}>
        {old.bytes > 0 ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Free up {formatBytes(old.bytes)}</Text>
            <Text style={styles.cardDesc}>
              Files from the previous engine are still on this phone. This version cannot use them.
            </Text>
            <View style={styles.actions}>
              <Touchable
                style={styles.btnGhost}
                onPress={confirmRemoveOld}
                accessibilityRole="button"
                accessibilityLabel="Delete old files">
                <Text style={styles.btnDanger}>Delete old files</Text>
              </Touchable>
            </View>
          </View>
        ) : null}
        {ModelManager.allModels().map((item) => (
          <ModelRow
            key={item.id}
            spec={item}
            status={ModelManager.getStatus(item.id)}
            isActive={active?.id === item.id}
            deviceRam={deviceRam}
            onDownload={() => startDownload(item)}
            onUseMobileData={() => void runDownload(item, true)}
            onPause={() => ModelManager.pauseDownload(item.id)}
            onCancel={() => confirmCancel(item)}
            onDelete={() => confirmDelete(item)}
            onUse={() => ModelManager.setActive(item.id)}
          />
        ))}
        <AddCustomModel />
      </ScrollView>
    </View>
  );
}

// Memoized on data props (callbacks are recreated per parent render but close
// over the same stable spec, so they're excluded from the comparison) — during
// a download only the downloading row re-renders.
const ModelRow = memo(
  function ModelRow({
    spec,
    status,
    isActive,
    deviceRam,
    onDownload,
    onUseMobileData,
    onPause,
    onCancel,
    onDelete,
    onUse,
  }: {
    spec: ModelSpec;
    status: ModelManager.ModelStatus;
    isActive: boolean;
    deviceRam: number | null;
    onDownload: () => void;
    onUseMobileData: () => void;
    onPause: () => void;
    onCancel: () => void;
    onDelete: () => void;
    onUse: () => void;
  }) {
    const { colors } = useTheme();
    const styles = useThemedStyles(createStyles);
    const ramRisk = isShortOfMemory(spec, deviceRam);

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>{spec.name}</Text>
        {spec.suggested ? (
          <View style={styles.suggestedTag}>
            {/* Filled, not outline: at 11px an outline sparkle is mud. */}
            <Ionicons name="sparkles" size={11} color={colors.primaryDeep} />
            <Text style={styles.suggestedText}>Suggested</Text>
          </View>
        ) : null}
        {isActive ? <Text style={styles.activeBadge}>ACTIVE</Text> : null}
      </View>
      <Text style={styles.cardDesc}>{spec.description}</Text>
      <Text style={styles.cardMeta}>
        {spec.sizeBytes > 0 ? `${formatBytes(spec.sizeBytes)} download` : 'size unknown'}
        {spec.minRamBytes > 0 ? ` · needs ${formatBytes(spec.minRamBytes)}+ RAM` : ''}
      </Text>
      {ramRisk ? (
        <View style={styles.warnRow}>
          <Ionicons name="warning-outline" size={14} color={colors.warn} />
          <Text style={styles.warn}>
            This device has {formatBytes(deviceRam!)} RAM — this model will likely crash it.
          </Text>
        </View>
      ) : null}

      {status.error ? (
        <View style={styles.warnRow}>
          <Ionicons name="warning-outline" size={14} color={colors.warn} />
          <Text style={styles.warn}>{status.error}</Text>
        </View>
      ) : null}

      {status.downloading || status.paused ? (
        <>
          <View style={styles.progressRow}>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${status.progress * 100}%` }]} />
            </View>
            <Text style={styles.progressText}>{Math.round(status.progress * 100)}%</Text>
          </View>
          <View style={styles.actions}>
            <Text style={styles.progressBytes} numberOfLines={2}>
              {downloadLine(status)}
            </Text>
            {status.phase === 'waiting' && !status.mobile ? (
              <Touchable style={styles.btnGhost} onPress={onUseMobileData} accessibilityRole="button" accessibilityLabel={`Use mobile data for ${spec.name}`}>
                <Text style={styles.btnGhostText}>Use mobile data</Text>
              </Touchable>
            ) : status.downloading ? (
              <Touchable style={styles.btnGhost} onPress={onPause} accessibilityRole="button" accessibilityLabel={`Pause download of ${spec.name}`}>
                <Text style={styles.btnGhostText}>Pause</Text>
              </Touchable>
            ) : (
              <Touchable style={styles.btn} onPress={onDownload} accessibilityRole="button" accessibilityLabel={`Resume download of ${spec.name}`}>
                <Text style={styles.btnText}>Resume</Text>
              </Touchable>
            )}
            <Touchable style={styles.btnGhost} onPress={onCancel} accessibilityRole="button" accessibilityLabel={`Cancel download of ${spec.name}`}>
              <Text style={styles.btnGhostText}>Cancel</Text>
            </Touchable>
          </View>
          {status.downloading ? (
            <Text style={styles.cardMeta}>You can leave the app. It goes on, and tells you when it is ready.</Text>
          ) : null}
        </>
      ) : (
        <View style={styles.actions}>
          {status.installed ? (
            <>
              {!isActive ? (
                <Touchable style={styles.btn} onPress={onUse} accessibilityRole="button" accessibilityLabel={`Use ${spec.name}`}>
                  <Text style={styles.btnText}>Use</Text>
                </Touchable>
              ) : null}
              <Touchable style={styles.btnGhost} onPress={onDelete} accessibilityRole="button" accessibilityLabel={`Delete ${spec.name}`}>
                <Text style={styles.btnDanger}>Delete</Text>
              </Touchable>
            </>
          ) : (
            <Touchable style={styles.btn} onPress={onDownload} accessibilityRole="button" accessibilityLabel={`Download ${spec.name}`}>
              <Text style={styles.btnText}>Download</Text>
            </Touchable>
          )}
        </View>
      )}
    </View>
    );
  },
  (prev, next) =>
    prev.spec === next.spec &&
    prev.isActive === next.isActive &&
    prev.deviceRam === next.deviceRam &&
    prev.status === next.status, // replaced whenever it changes
);

function formatDuration(sec: number): string {
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  const h = Math.floor(sec / 3600);
  return `${h} h ${Math.round((sec - h * 3600) / 60)} min`;
}

/** "312 MB of 1.1 GB · 8.4 MB/s · 2 min left", or what it is waiting for. */
function downloadLine(status: ModelManager.ModelStatus): string {
  const bytes =
    formatBytes(status.bytesWritten) + (status.bytesTotal > 0 ? ` of ${formatBytes(status.bytesTotal)}` : '');
  if (status.paused) return `Paused · ${bytes} saved — Resume continues where it stopped`;
  switch (status.phase) {
    case 'waiting':
      return `Waiting for ${status.mobile ? 'a connection' : 'Wi-Fi'} · ${bytes}`;
    case 'reconnecting':
      return `Connection dropped, trying again · ${bytes} kept`;
    case 'checking':
      return 'All there. Checking the file…';
  }
  const rate = status.bytesPerSec ?? 0;
  if (rate <= 0) return status.bytesWritten > 0 ? `${bytes} · connecting…` : 'Connecting…';
  const left = status.bytesTotal > status.bytesWritten ? (status.bytesTotal - status.bytesWritten) / rate : 0;
  return `${bytes} · ${formatBytes(rate)}/s${left > 0 ? ` · ${formatDuration(left)} left` : ''}`;
}

function AddCustomModel() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [modelUrl, setModelUrl] = useState('');

  const add = () => {
    try {
      ModelManager.addCustom({ name, url: modelUrl });
      setName('');
      setModelUrl('');
    } catch (e) {
      Alert.alert('Invalid model', e instanceof Error ? e.message : String(e));
    }
  };

  if (!open) {
    return (
      <Touchable style={styles.advancedRow} onPress={() => setOpen(true)} hitSlop={8}>
        <Text style={styles.advancedToggle}>Advanced: add your own model</Text>
        <Ionicons name="chevron-forward" size={15} color={colors.textFaint} />
      </Touchable>
    );
  }

  return (
    <View style={styles.card}>
      <Touchable style={styles.advancedRow} onPress={() => setOpen(false)} hitSlop={8}>
        <Text style={styles.cardTitle}>Add a model</Text>
        <Ionicons name="chevron-down" size={16} color={colors.text} />
      </Touchable>
      <Text style={styles.cardDesc}>
        For other builds of Gemma 4, such as fine-tuned ones. Paste the direct link to a .litertlm
        file on Hugging Face (the one with “resolve/main” in it).
      </Text>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder="Name (optional)"
        placeholderTextColor={colors.textFaint}
      />
      <TextInput
        style={styles.input}
        value={modelUrl}
        onChangeText={setModelUrl}
        placeholder="Link to the .litertlm file"
        placeholderTextColor={colors.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View style={styles.actions}>
        <Touchable style={[styles.btn, !modelUrl.trim() && styles.btnDisabled]} onPress={add}>
          <Text style={styles.btnText}>Add</Text>
        </Touchable>
      </View>
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    header: {
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    backRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
    back: { color: colors.primary, fontSize: 15 },
    title: { color: colors.text, fontSize: 18, fontWeight: '700' },
    subtitle: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    listContent: { padding: 12, gap: 14 },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 14,
      gap: 6,
    },
    suggestedTag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      backgroundColor: colors.primarySoft,
      borderRadius: 8,
      paddingHorizontal: 7,
      paddingVertical: 3,
    },
    suggestedText: { color: colors.primaryDeep, fontSize: 11, fontWeight: '700' },
    cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    cardTitle: { color: colors.text, fontSize: 15, fontWeight: '600', flexShrink: 1 },
    activeBadge: { color: colors.primary, fontSize: 11, fontWeight: '700' },
    cardDesc: { color: colors.textSecondary, fontSize: 13, lineHeight: 18 },
    cardMeta: { color: colors.textFaint, fontSize: 12 },
    warnRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 5 },
    warn: { color: colors.warn, fontSize: 12, lineHeight: 17, flex: 1 },
    actions: { flexDirection: 'row', gap: 10, marginTop: 6, alignItems: 'center' },
    btn: {
      backgroundColor: colors.primary,
      borderRadius: 14,
      paddingHorizontal: 16,
      paddingVertical: 8,
    },
    btnDisabled: { opacity: 0.4 },
    btnText: { color: colors.onPrimary, fontWeight: '600', fontSize: 13 },
    btnGhost: { paddingHorizontal: 10, paddingVertical: 8 },
    btnGhostText: { color: colors.textSecondary, fontSize: 13 },
    btnDanger: { color: colors.danger, fontSize: 13 },
    progressRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6 },
    progressTrack: {
      flex: 1,
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.border,
      overflow: 'hidden',
    },
    progressFill: { height: 6, borderRadius: 3, backgroundColor: colors.primary },
    progressText: { color: colors.textSecondary, fontSize: 12, width: 36, textAlign: 'right' },
    progressBytes: { color: colors.textSecondary, fontSize: 12, flex: 1 },
    input: {
      color: colors.text,
      backgroundColor: colors.bg,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
      fontSize: 13,
    },
    advancedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingVertical: 12,
    },
    advancedToggle: {
      color: colors.textFaint,
      fontSize: 13,
    },
  });
