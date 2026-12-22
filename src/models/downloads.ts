// JS face of the native downloader (modules/whisper-download/), which keeps
// going when the app is off screen or closed and shows its progress in the
// notification bar. Only Android has it, like the engine.
import { requireOptionalNativeModule } from 'expo-modules-core';

export type DownloadNews = {
  id: string;
  state:
    | 'starting'
    | 'running'
    /** The connection dropped; it is trying again by itself. */
    | 'reconnecting'
    /** For Wi-Fi, or with `mobile` for any connection. */
    | 'waiting'
    /** All there; the checksum is being compared. */
    | 'checking'
    | 'paused'
    | 'failed'
    | 'done'
    /** Cancelled, and deleted. */
    | 'gone';
  bytes: number;
  /** 0 while unknown. */
  total: number;
  /** Bytes per second; 0 while unknown. */
  speed: number;
  mobile: boolean;
  error: string | null;
};

export type DownloadRequest = {
  id: string;
  url: string;
  path: string;
  title: string;
  size: number;
  /** Also over a connection that may cost money. */
  mobile: boolean;
};

type WhisperDownloadModule = {
  /** What the phone is connected to: nothing, something free, or something that may cost money. */
  connection(): 'none' | 'free' | 'metered';
  /** What is wanted: running, waiting or given up. A paused one is only a file on disk. */
  list(): DownloadNews[];
  /** Throws when Android does not allow it. */
  start(item: DownloadRequest): void;
  /** Go on with what was running when the app was closed. */
  resume(): void;
  pause(id: string): void;
  /** Resolves when the bytes are gone. */
  cancel(id: string, path: string): Promise<void>;
  bytesOnDisk(path: string): Promise<number>;
  addListener(event: 'onChange', listener: (news: DownloadNews) => void): { remove(): void };
};

export const native = requireOptionalNativeModule<WhisperDownloadModule>('WhisperDownload');
