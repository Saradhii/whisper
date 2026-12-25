// Model management screen: download / cancel / delete models, pick the active
// one, and add other builds of Gemma 4 by link.
import * as Device from 'expo-device';
import * as FileSystem from 'expo-file-system/legacy';
import * as Notifications from 'expo-notifications';
import { router, useLocalSearchParams } from 'expo-router';
import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import * as Engine from '@/src/engine/runtime';
import { formatBytes, isShortOfMemory, type ModelSpec } from '@/src/models/catalog';
import * as ModelManager from '@/src/models/ModelManager';
import { radius, semibold, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import { Button } from '@/src/ui/Button';
import { Card, InUse, Progress } from '@/src/ui/Card';
import { ask, tell } from '@/src/ui/Dialog';
import { Icon } from '@/src/ui/Icon';
import { GUTTER, Screen } from '@/src/ui/Screen';

export default function Models() {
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
    ask({
      title: 'Cancel the download?',
      message: `The ${formatBytes(written)} downloaded so far will be deleted. Pause keeps it, so you can resume later.`,
      choices: [{ label: 'Delete what is here', kind: 'delete', onPress: () => void ModelManager.cancelDownload(spec.id) }],
      cancel: 'Keep downloading',
    });
  };

  const confirmDelete = (spec: ModelSpec) => {
    const remove = async () => {
      if (active?.id === spec.id) await Engine.release(); // free native memory first
      await ModelManager.remove(spec);
    };
    ask({
      title: `Delete ${spec.name}?`,
      message: `This frees ${formatBytes(spec.sizeBytes)} on this phone. Your chats are kept. To use the model again you have to download it again.`,
      choices: [{ label: 'Delete', kind: 'delete', onPress: () => void remove() }],
    });
  };

  const confirmRemoveOld = () => {
    ask({
      title: 'Delete old files?',
      message: `Models from earlier versions of Whisper${old.models ? '' : ', and test recordings,'} do not work with this one. Deleting them frees ${formatBytes(old.bytes)}. Your chats are kept.`,
      choices: [{ label: 'Delete', kind: 'delete', onPress: () => void ModelManager.removeOldFiles() }],
    });
  };

  const runDownload = async (spec: ModelSpec, mobile: boolean) => {
    // For the progress in the notification bar. It downloads without it, too.
    await Notifications.requestPermissionsAsync().catch(() => {});
    await ModelManager.download(spec, { mobile }).catch((e: unknown) => {
      tell('The download failed', e instanceof Error ? e.message : String(e));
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
      ask({
        title: `Download ${spec.name}?`,
        message: about,
        choices: [{ label: 'Download', onPress: () => void runDownload(spec, false) }],
      });
      return;
    }
    const where = connection === 'none' ? 'You are offline.' : 'You are not on Wi-Fi.';
    ask({
      title: `${status.paused ? 'Resume' : 'Download'} ${spec.name}?`,
      message: `${about}\n\n${where} On mobile data it uses up your plan.`,
      choices: [
        { label: 'Wait for Wi-Fi', onPress: () => void runDownload(spec, false) },
        { label: 'Use mobile data', onPress: () => void runDownload(spec, true) },
      ],
    });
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

  const facts = [
    deviceRam ? `This phone has ${formatBytes(deviceRam)} of memory` : '',
    freeDisk != null ? `${formatBytes(freeDisk)} of storage free` : '',
  ].filter(Boolean);

  return (
    <Screen title="Models" subtitle={facts.join(' · ')}>
      <ScrollView contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        {old.bytes > 0 ? (
          <Card style={styles.card}>
            <Text style={styles.name}>Free up {formatBytes(old.bytes)}</Text>
            <Text style={styles.about}>
              Files from the previous engine are still on this phone. This version cannot use them.
            </Text>
            <View style={styles.actions}>
              <Button label="Delete old files" kind="danger" style={styles.flush} onPress={confirmRemoveOld} />
            </View>
          </Card>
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
    </Screen>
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
    const styles = useThemedStyles(createStyles);
    const ramRisk = isShortOfMemory(spec, deviceRam);
    const under = status.downloading || status.paused;

    return (
      <Card style={styles.card}>
        <View style={styles.head}>
          <Text style={styles.name}>{spec.name}</Text>
          {under ? (
            <Text style={styles.percent}>{Math.round(status.progress * 100)}%</Text>
          ) : isActive ? (
            <InUse />
          ) : spec.suggested ? (
            <Text style={styles.suggested}>Suggested</Text>
          ) : null}
        </View>
        <Text style={styles.about}>{spec.description}</Text>

        {ramRisk ? (
          <Warning>
            {`This phone has ${formatBytes(deviceRam!)} of memory. This model will likely crash it.`}
          </Warning>
        ) : null}
        {status.error ? <Warning>{status.error}</Warning> : null}

        {under ? (
          <>
            <Progress value={status.progress} style={styles.progress} />
            <Text style={styles.facts}>{downloadLine(status)}</Text>
            <View style={styles.actions}>
              {status.phase === 'waiting' && !status.mobile ? (
                <Button label="Use mobile data" kind="quiet" onPress={onUseMobileData} accessibilityLabel={`Use mobile data for ${spec.name}`} />
              ) : status.downloading ? (
                <Button label="Pause" kind="quiet" onPress={onPause} accessibilityLabel={`Pause download of ${spec.name}`} />
              ) : (
                <Button label="Resume" onPress={onDownload} accessibilityLabel={`Resume download of ${spec.name}`} />
              )}
              <Button label="Cancel" kind="plain" onPress={onCancel} accessibilityLabel={`Cancel download of ${spec.name}`} />
            </View>
            {status.downloading ? (
              <Text style={styles.facts}>You can leave the app. The download goes on, and a notification tells you when it is ready.</Text>
            ) : null}
          </>
        ) : (
          <View style={styles.foot}>
            <Text style={[styles.facts, styles.flex]}>
              {spec.sizeBytes > 0 ? formatBytes(spec.sizeBytes) : 'Size unknown'}
              {spec.minRamBytes > 0 ? ` · needs ${formatBytes(spec.minRamBytes)} of memory` : ''}
            </Text>
            {status.installed ? (
              <>
                <Button label="Delete" kind="danger" style={isActive && styles.flushRight} onPress={onDelete} accessibilityLabel={`Delete ${spec.name}`} />
                {!isActive ? <Button label="Use" onPress={onUse} accessibilityLabel={`Use ${spec.name}`} /> : null}
              </>
            ) : (
              <Button label="Download" onPress={onDownload} accessibilityLabel={`Download ${spec.name}`} />
            )}
          </View>
        )}
      </Card>
    );
  },
  (prev, next) =>
    prev.spec === next.spec &&
    prev.isActive === next.isActive &&
    prev.deviceRam === next.deviceRam &&
    prev.status === next.status, // replaced whenever it changes
);

function Warning({ children }: { children: string }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.warning}>
      <Icon name="triangle-alert" size={16} color={colors.danger} />
      <Text style={styles.warningText}>{children}</Text>
    </View>
  );
}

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
      tell('This does not work as a model', e instanceof Error ? e.message : String(e));
    }
  };

  if (!open) {
    return (
      <Touchable
        style={styles.own}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Add your own model">
        <Text style={styles.ownText}>Add your own model</Text>
        <Icon name="chevron-right" size={18} color={colors.ink3} />
      </Touchable>
    );
  }

  return (
    <Card style={styles.card}>
      <Touchable style={styles.head} onPress={() => setOpen(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close">
        <Text style={styles.name}>Add your own model</Text>
        <Icon name="chevron-down" size={18} color={colors.ink3} />
      </Touchable>
      <Text style={styles.about}>
        For other builds of Gemma 4, such as fine-tuned ones. Paste the direct link to a .litertlm
        file on Hugging Face (the one with “resolve/main” in it).
      </Text>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder="Name (optional)"
        placeholderTextColor={colors.ink3}
        cursorColor={colors.orange}
      />
      <TextInput
        style={styles.input}
        value={modelUrl}
        onChangeText={setModelUrl}
        placeholder="Link to the .litertlm file"
        placeholderTextColor={colors.ink3}
        cursorColor={colors.orange}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View style={styles.actions}>
        <Button label="Add" onPress={add} disabled={!modelUrl.trim()} />
      </View>
    </Card>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    flex: { flex: 1 },
    list: { paddingHorizontal: GUTTER, paddingTop: 4, gap: 12 },
    card: { padding: 16, gap: 8 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    name: { ...type.heading, color: colors.ink, flexShrink: 1 },
    percent: { ...semibold, color: colors.deep, fontSize: 15, letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
    suggested: { ...type.meta, ...semibold, color: colors.deep },
    about: { ...type.note, color: colors.ink2 },
    facts: { ...type.meta, color: colors.ink3 },
    foot: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 40, marginTop: 4 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
    // Words without a ground line up with the text above them, not with their own padding.
    flush: { marginLeft: -12 },
    flushRight: { marginRight: -12 },
    progress: { marginTop: 6 },
    warning: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    warningText: { ...type.meta, color: colors.danger, flex: 1 },
    input: {
      ...type.note,
      color: colors.ink,
      lineHeight: undefined,
      backgroundColor: colors.well,
      borderRadius: radius.md,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    own: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 52,
      marginTop: 6,
      paddingHorizontal: 4,
      borderTopWidth: 1,
      borderTopColor: colors.line,
    },
    ownText: { ...type.row, color: colors.ink2 },
  });
