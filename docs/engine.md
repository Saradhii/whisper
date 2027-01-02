# The engine

How a message becomes an answer, why it is fast, and how to check that it still
is. The previous engine (llama.cpp, a planning pass and an answering pass) was
removed in version 2.0; its notes are in [archive/](archive/).

## One pass

The model reads a message once and either starts talking or writes a tool call.

```
message ─▶ model ─┬─▶ words ─────────────────────────────▶ done
                  └─▶ tool call ─▶ run it ─┬─ an action ─▶ done, said by the app
                                           └─ a lookup ──▶ model reads it ─▶ words
```

- **Actions answer for themselves.** "Alarm set for 7:00 am tomorrow" comes from
  the code that set it. Nobody waits for a model to paraphrase a success, and it
  cannot claim something that did not happen.
- **Several things at once** ("set an alarm and turn on the torch") are said one
  by one as they happen, and the model goes on with what is left. Anything it
  then says about the actions themselves is left out (`closing.ts`): it liked to
  claim it had sent a message that was only drafted.
- **Lookups go back to the model**, because someone has to read the web page.
- **Code decides what code can decide.** The model passes on the user's words
  ("tomorrow morning at 7", "mom"); `when.ts` and `contacts.ts` turn them into a
  date and a person. A time or an address nobody mentioned is never used: the
  app asks for it.
- Alarms, reminders and calendar entries ask first: a card in the chat, a spoken
  yes or no in live voice mode.

## Nothing is read twice

The model's state only ever grows. Everything that can happen while nobody is
waiting does:

| when | what |
|---|---|
| the model loads | the instructions and the tool list are read, once |
| a chat is opened | that state is copied and the stored messages are added |
| a reply ends | the text between two turns is added |
| **a message is sent** | **only the message itself** |

So the time to the first word does not depend on how many tools there are or
how long the instructions are. It is why there is no tool router, no shortcut
for small talk and no snapshot on disk any more.

## Files

| | |
|---|---|
| `modules/whisper-engine/android/…/core/TextEngine.kt` | the native side: one model, one growing text. Knows nothing about prompts or tools |
| `modules/whisper-engine/host/` | the same file, run on a computer |
| `src/engine/format.ts` | how Gemma 4 writes turns and tool calls |
| `src/engine/chatml.ts` | how Qwen, LFM and MiniCPM do; only used to measure them |
| `src/engine/assistant.ts` | the loop above |
| `src/engine/closing.ts` | what the model may add behind an action |
| `src/engine/tools.ts` | the tools: what the model is told, what is checked, what is said |
| `src/engine/device.ts` | the tools: what they do on the phone |
| `src/engine/runtime.ts` | the one assistant of the app, and when it is in memory |
| `src/engine/trace.ts` | what the last turns cost (Settings, Activity and speed) |

To add a tool: an entry in `TOOLS` (`tools.ts`), a function in `device.ts`, a
request in `testing/scenarios.ts`.

## The runtime

[LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM) with Gemma 4 E2B. The
GPU is used when there is one that works, with a draft model for speed;
otherwise four CPU threads. If starting on the GPU takes the app down twice, the
CPU is used from then on. The first load on a phone prepares the model for its
processor and is slow; the result is cached.

The window is 4096 tokens on purpose. On a CPU, 8192 made every message 40 to 60 %
slower and took 500 MB more. When a chat outgrows it, the latest messages are
kept.

## Checking it

```sh
npm run check        # types, lint, unit tests: the loop against a scripted model
npm run engine:host  # build the desktop host (JDK 21 for Gradle)
WHISPER_MODEL=/path/gemma-4-E2B-it.litertlm JAVA_HOME=/path/jdk-25 npm run test:model
```

`test:model` runs the shipping TypeScript and the shipping native code against
the shipping model, with a pretend phone behind the tools. It checks what was
done and prints every reply. **Read the replies.** It always gives the same
answers; `WHISPER_TEMPERATURE=0.7` runs it the way the app does.

Another model can be put through the same test. `WHISPER_FORMAT` says how it
writes (`qwen3`, `qwen35`, `lfm25`, `lfm3`, `minicpm5`), `WHISPER_VISION=0` is for one
that cannot see, and `WHISPER_THREADS` and `WHISPER_CONTEXT` do what they say. The
end of the output has the speed and the memory it took.

Qwen3.5 and the LFM models also need `WHISPER_FRESH=1`, which starts a new engine
for every chat. They keep a running state that LiteRT-LM 0.21.0 does not keep
apart ([issue 3165](https://github.com/google-ai-edge/LiteRT-LM/issues/3165)): a
chat that starts as a copy goes on from the one before, and even one that reads
the instructions itself (`copies: false` when loading) did so now and then, or
never started. Results without it mean nothing, and **the app must not offer such
a model** until that is fixed or every chat gets its own engine. It is slow:
`WHISPER_SHARE=1/4` runs every fourth conversation, `2/4` the next ones, and so on.

Every pull request also installs the app on an emulator and uses it
(`.github/smoke`): downloads the model, chats, sets an alarm, relaunches. The
screenshots are in the `smoke-results` artifact.

### Measured

Gemma 4 E2B on the CPU of a 4-core cloud machine, 2026-12-22, in seconds:
first response / finished. The old engine ran on the same kind of machine with
Qwen3 1.7B and much the same requests ([archive](archive/perf/turn-bench.md)).
Its first response is the first word; the new one's can also be the tool the user
sees being used, so for actions compare the finished times.

| | old engine | this one |
|---|---|---|
| greeting | 0.8 / 4.5 | 0.4 / 0.8 |
| a fact | 3.1 / 4.1 | 0.5 / 1.8 |
| battery | 5.6 / 7.3 | 0.8 / 0.9 |
| alarm | 8.0 / 9.4 | 0.8 / 1.4 |
| what is on tomorrow | 10.6 / 12.8 | 0.7 / 2.9 |
| web search | 8.4 / 11.1 | 1.0 / 3.2 |

The search itself takes no time here, it is a pretend one. **These are not phone
numbers.**

Of the 30 requests that the instructions were not tuned for, 26 went as
intended, and 25 at the app's temperature. The misses: a reminder in place of an
alarm for a nap, more brightness in place of the torch, a needless look at the
location, a needless web search.

The emulator in CI is for whether things work, not for how fast: its processor
has neither AVX2 nor FMA, and a turn takes 5 to 8 seconds there.

On a real phone, Settings, Activity and speed shows the time to the first word and
the tokens per second of each turn. The same lines are in the system log:

```sh
adb logcat -s ReactNativeJS | grep '\[engine\]'
```
