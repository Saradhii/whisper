// The model manager against a fake disk and a fake downloader. What the real
// one does with connections is tested in modules/whisper-download.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DownloadNews, DownloadRequest } from './downloads';

const phone = vi.hoisted(() => ({
  files: new Map<string, string | number>(), // path -> text, or a byte size
  /** What the downloader knows of. It outlives the app, like the real one. */
  items: new Map<string, DownloadNews>(),
  requests: [] as DownloadRequest[],
  resumed: 0,
  refuses: false,
  free: 1e12,
  listeners: [] as ((n: DownloadNews) => void)[],
  toFront: [] as ((s: string) => void)[],
}));

vi.mock('react-native', () => ({
  AppState: { addEventListener: (_: string, l: (s: string) => void) => phone.toFront.push(l) },
}));

/** The downloader reports something. */
const tell = (n: Partial<DownloadNews> & Pick<DownloadNews, 'id' | 'state'>) => {
  const news: DownloadNews = { bytes: 0, total: 0, speed: 0, mobile: false, error: null, ...n };
  if (['paused', 'done', 'gone'].includes(news.state)) phone.items.delete(news.id);
  else phone.items.set(news.id, news);
  phone.listeners.forEach((l) => l(news));
};

vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => ({
    connection: () => 'free',
    list: () => [...phone.items.values()],
    start: (r: DownloadRequest) => {
      if (phone.refuses) throw new Error('Android did not allow the download to start.');
      phone.requests.push(r);
      tell({ id: r.id, state: 'starting', bytes: onDisk(r.path), total: r.size, mobile: r.mobile });
    },
    resume: () => phone.resumed++,
    pause: (id: string) => tell({ ...phone.items.get(id)!, state: 'paused' }),
    cancel: async (id: string, path: string) => {
      tell({ id, state: 'gone' });
      phone.files.delete(`file://${path}.part`);
    },
    bytesOnDisk: async (path: string) => onDisk(path),
    addListener: (_: string, l: (n: DownloadNews) => void) => phone.listeners.push(l),
  }),
}));
const onDisk = (path: string) => Number(phone.files.get(`file://${path}.part`) ?? 0);

vi.mock('expo-file-system/legacy', () => {
  const size = (v: string | number) => (typeof v === 'number' ? v : v.length);
  return {
    documentDirectory: 'file:///doc/',
    cacheDirectory: 'file:///cache/',
    makeDirectoryAsync: async () => {},
    readDirectoryAsync: async (dir: string) =>
      [...phone.files.keys()].filter((p) => p.startsWith(dir)).map((p) => p.slice(dir.length)),
    readAsStringAsync: async (path: string) => {
      const v = phone.files.get(path);
      if (v === undefined) throw new Error('ENOENT');
      return String(v);
    },
    writeAsStringAsync: async (path: string, text: string) => {
      phone.files.set(path, text);
    },
    deleteAsync: async (path: string) => {
      phone.files.delete(path);
    },
    getInfoAsync: async (path: string) => {
      const v = phone.files.get(path);
      return v === undefined ? { exists: false } : { exists: true, size: size(v) };
    },
    getFreeDiskStorageAsync: async () => phone.free,
  };
});

type Manager = typeof import('./ModelManager');
let M: Manager;
let spec: import('./catalog').ModelSpec;
const FINAL = () => `file:///doc/models/${spec.filename}`;
const PART = () => `${FINAL()}.part`;

/** Let queued promise continuations run. */
const tick = async (n = 20) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/** The app is started, with whatever is on the phone. */
const launch = async () => {
  vi.resetModules();
  phone.listeners.length = 0;
  phone.toFront.length = 0;
  M = await import('./ModelManager');
  await M.init();
  spec = M.allModels()[0]!;
};

beforeEach(async () => {
  phone.files.clear();
  phone.items.clear();
  phone.requests.length = 0;
  phone.resumed = 0;
  phone.refuses = false;
  phone.free = 1e12;
  await launch();
});

/** It has finished: the file is in its place. */
const finish = () => {
  phone.files.delete(PART());
  phone.files.set(FINAL(), spec.sizeBytes);
  tell({ id: spec.id, state: 'done', bytes: spec.sizeBytes, total: spec.sizeBytes });
};

describe('download', () => {
  it('shows how far it is, installs the model and makes it active', async () => {
    await M.download(spec);
    expect(phone.requests).toEqual([
      {
        id: spec.id,
        url: spec.url,
        path: `/doc/models/${spec.filename}`,
        title: spec.name,
        size: spec.sizeBytes,
        mobile: false,
      },
    ]);
    tell({ id: spec.id, state: 'running', bytes: 500, total: 1000, speed: 70 });
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: true, phase: 'running', progress: 0.5, bytesPerSec: 70 });
    finish();
    expect(M.getStatus(spec.id)).toMatchObject({ installed: true, downloading: false });
    expect(M.getActive()?.id).toBe(spec.id);
  });

  it('shows "downloading" at once, and starts only one', async () => {
    const first = M.download(spec);
    expect(M.getStatus(spec.id).downloading).toBe(true);
    await Promise.all([first, M.download(spec)]);
    expect(phone.requests.length).toBe(1);
  });

  it('does not start one that will not fit', async () => {
    phone.free = 1e9;
    await expect(M.download(spec)).rejects.toThrow('Not enough storage');
    expect(phone.requests.length).toBe(0);
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: false });
  });

  it('counts only what is missing', async () => {
    phone.files.set(PART(), 2_000_000_000);
    await launch();
    phone.free = 2.2e9;
    await M.download(spec);
    expect(phone.requests.length).toBe(1);
  });

  it('is as before when Android refuses', async () => {
    phone.files.set(PART(), 4096);
    await launch();
    phone.refuses = true;
    await expect(M.download(spec)).rejects.toThrow('did not allow');
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: true, bytesWritten: 4096 });
  });

  it('says why it was given up, and can be resumed', async () => {
    await M.download(spec);
    tell({ id: spec.id, state: 'failed', bytes: 157, total: 1000, error: 'No connection.' });
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: true, bytesWritten: 157, error: 'No connection.' });
    await M.download(spec);
    expect(M.getStatus(spec.id).downloading).toBe(true);
    expect(M.getStatus(spec.id).error).toBeUndefined();
  });

  it('with nothing on disk, a failure leads back to a plain Download', async () => {
    await M.download(spec);
    tell({ id: spec.id, state: 'failed', error: 'No connection.' });
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: false, error: 'No connection.' });
  });

  it('can change over to mobile data while it waits for Wi-Fi', async () => {
    await M.download(spec);
    tell({ id: spec.id, state: 'waiting', bytes: 5, total: 1000 });
    expect(M.getStatus(spec.id)).toMatchObject({ phase: 'waiting', mobile: false });
    await M.download(spec, { mobile: true });
    expect(phone.requests.at(-1)?.mobile).toBe(true);
  });
});

describe('pause and cancel', () => {
  it('pause keeps the bytes', async () => {
    await M.download(spec);
    tell({ id: spec.id, state: 'running', bytes: 400, total: 1000 });
    M.pauseDownload(spec.id);
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: true, bytesWritten: 400, bytesTotal: 1000 });
  });

  it('pause works before the downloader has been asked', async () => {
    const run = M.download(spec);
    M.pauseDownload(spec.id);
    await run;
    expect(phone.requests.length).toBe(0);
    expect(M.getStatus(spec.id).downloading).toBe(false);
  });

  it('the Pause button on the notification counts, too', async () => {
    await M.download(spec);
    tell({ id: spec.id, state: 'paused', bytes: 400, total: 1000 });
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: true });
  });

  it('cancel deletes the bytes', async () => {
    phone.files.set(PART(), 4096);
    await launch();
    await M.cancelDownload(spec.id);
    expect(phone.files.has(PART())).toBe(false);
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: false, bytesWritten: 0 });
  });

  it('leaves another download alone', async () => {
    const other = M.allModels().find((m) => m.id !== spec.id)!;
    await M.download(spec);
    await M.download(other);
    await M.cancelDownload(other.id);
    expect(M.getStatus(spec.id).downloading).toBe(true);
    expect(M.getStatus(other.id).downloading).toBe(false);
  });
});

describe('while the app was closed', () => {
  it('a download went on', async () => {
    tell({ id: spec.id, state: 'running', bytes: 300, total: 1000 });
    await launch();
    expect(phone.resumed).toBeGreaterThan(0);
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: true, progress: 0.3 });
  });

  it('a download finished', async () => {
    phone.files.set(FINAL(), spec.sizeBytes);
    await launch();
    expect(M.getActive()?.id).toBe(spec.id);
  });

  it('a download was paused, or begun by an earlier version', async () => {
    phone.files.set(PART(), 4096);
    phone.files.set(`${PART()}.map`, 'x');
    phone.files.set('file:///doc/models/removed.litertlm.part', 10);
    phone.files.set('file:///doc/models/removed.litertlm.part.map', 'x');
    await launch();
    expect(M.getStatus(spec.id)).toMatchObject({ downloading: false, paused: true, bytesWritten: 4096 });
    expect([...phone.files.keys()].filter((f) => f.includes('.part'))).toEqual([PART(), `${PART()}.map`]);
  });

  it('looks again when the app comes back to the front', async () => {
    await M.download(spec);
    phone.items.clear();
    phone.files.set(FINAL(), spec.sizeBytes);
    phone.toFront.forEach((l) => l('active'));
    await tick(50);
    expect(M.getStatus(spec.id)).toMatchObject({ installed: true, downloading: false });
  });

  it('coming back does not undo a tap on Download', async () => {
    phone.toFront.forEach((l) => l('active'));
    await M.download(spec);
    await tick(50);
    expect(phone.requests.length).toBe(1);
    expect(M.getStatus(spec.id).downloading).toBe(true);
  });
});

describe('files on disk', () => {
  const start = async (state: object, files: Record<string, number>) => {
    phone.files.clear();
    phone.files.set('file:///doc/model-manager.json', JSON.stringify(state));
    for (const [name, size] of Object.entries(files)) phone.files.set(`file:///doc/models/${name}`, size);
    await launch();
  };

  it('deletes what the engine cached for a model along with it, and nothing else', async () => {
    await start(
      { activeId: null, custom: [], paused: [] },
      { [spec.filename]: 1000 },
    );
    phone.files.set(`file:///cache/engine/${spec.filename}_1_2.xnnpack_cache`, 10);
    phone.files.set('file:///cache/engine/other.litertlm_1_2.xnnpack_cache', 10);
    await M.remove(spec);
    expect([...phone.files.keys()].filter((f) => f.startsWith('file:///cache/'))).toEqual([
      'file:///cache/engine/other.litertlm_1_2.xnnpack_cache',
    ]);
  });

  it('starts without a model, and offers the space back without taking it', async () => {
    await start(
      {
        activeId: 'qwen3-1.7b-q4km',
        custom: [{ id: 'custom-1', name: 'Mine', engine: 'llama', files: [], nCtx: 2048 }],
        verified: { x: 'pass' },
        paused: [],
      },
      { 'qwen3-1.7b-q4km.gguf': 1000, 'custom-1-mine.gguf': 500 },
    );
    expect(M.getActive()).toBeNull();
    expect(M.allModels().some((m) => m.custom)).toBe(false);
    expect(await M.oldFiles()).toEqual({ models: 2, bytes: 1500 });
    expect(phone.files.has('file:///doc/models/custom-1-mine.gguf')).toBe(true);

    phone.files.set(`file:///doc/models/${spec.filename}`, 9000);
    await M.removeOldFiles();
    expect(await M.oldFiles()).toEqual({ models: 0, bytes: 0 });
    expect(phone.files.has(`file:///doc/models/${spec.filename}`)).toBe(true);
  });
});

describe('adding a model', () => {
  it('takes a Gemma 4 link and nothing else', () => {
    const m = M.addCustom({ name: '', url: 'https://example.com/a/my-Gemma-4-E2B.litertlm?download=true' });
    expect(m).toMatchObject({ name: 'my-Gemma-4-E2B', custom: true });
    expect(m.filename).toMatch(/^custom-\w+-my-Gemma-4-E2B\.litertlm$/);
    expect(() => M.addCustom({ name: '', url: 'https://example.com/gemma-4.gguf' })).toThrow('.litertlm');
    expect(() => M.addCustom({ name: '', url: 'https://example.com/qwen.litertlm' })).toThrow('Gemma 4');
    expect(() => M.addCustom({ name: '', url: 'file:///gemma-4.litertlm' })).toThrow('link');
  });

  it('is still there after a restart', async () => {
    const m = M.addCustom({ name: 'Mine', url: 'https://example.com/gemma-4-x.litertlm' });
    await tick();
    await launch();
    expect(M.getModel(m.id)?.name).toBe('Mine');
  });
});
