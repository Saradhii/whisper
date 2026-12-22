# Downloading a model

A model is one file of 2.3 GB or more. The download is native
(`modules/whisper-download/`) and does not need the app: it goes on off screen
and with the screen off. When the app is killed it goes on by itself or, at the
latest, once the app is opened again. A notification shows how far it is, has a
Pause button, and gives way to another one when the model is ready.

After a restart of the phone, Android 14 and later should go on by themselves
(the job is persisted), older versions once the app is opened. Nobody has tried
that yet.

| | |
|---|---|
| `core/Fetcher.kt` | gets one file: several connections, retries, checksum. Plain Kotlin, no Android |
| `core/Progress.kt` | which parts of the file are on disk (`….part.map`, next to `….part`) |
| `Downloads.kt` | what is wanted, what is running; tells the app and the notification |
| `DownloadJob.kt` | Android 14 and later: a user-initiated data transfer job |
| `DownloadService.kt` | Android 13 and earlier: a foreground service |
| `src/models/ModelManager.ts` | the app's side: status, storage check, the active model |

## Things to know

- **Several connections.** The files come from far away for many people, and one
  TCP connection is slow over a distance as soon as packets get lost. Eight of
  them share the file; one that is done takes over half of what the slowest has
  left. Measured over a simulated line with a 250 ms round trip, 100 Mbit/s and
  real TCP on both ends:

  | packets lost | server's congestion control | 1 connection | 6 | 8 |
  |---|---|---|---|---|
  | 0.01 % | CUBIC | 5.5 MB/s | 12.1 | |
  | 0.1 % | CUBIC | 0.4 MB/s | 3.8 | 5.0 |
  | 0.1 % | BBR | 7.0 MB/s | 12.3 | |

  It cannot make a slow line faster: at 30 Mbit/s and 0.5 % loss with BBR it was
  3.4 against 3.5 MB/s.
- **The size of the `.part` file means nothing.** It is written in several places
  at once. Ask `Progress.bytesOf`. A `.part` without a map comes from version
  2.0.0 or older, was written from front to back, and is continued.
- **Wi-Fi.** A download that was started on Wi-Fi waits for Wi-Fi when it is
  lost. Only one that was started with "Use mobile data" uses that.
- **Hugging Face names the SHA-256** of a file on the way to it
  (`X-Linked-ETag`). The file only gets its final name when it matches.
- **The notification changes every five seconds**, not every second. Android puts
  new buttons on it each time, and a tap that is under way is lost.
- **Android 14 only starts such a job while the app is on screen.** That is why
  Resume on the notification opens the app.

## Checking it

`npm run test:download` runs the core against a server that drops connections,
expires links, sends the wrong thing or disappears (needs Gradle and JDK 17).
`.github/smoke/background.sh` does the rest on emulators with Android 14 and 13:
leaves the app, puts the phone into deep sleep, pauses and resumes from the
notification, takes Wi-Fi away, kills the app, and finishes off screen. The
emulator gets its line through `.github/smoke/slow.py`, which lets 4 MB/s
through, so that the download is still running at every step.
