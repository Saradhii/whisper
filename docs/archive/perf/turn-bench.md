# Turn latency on the host — `npm run bench:turn`

A phone-shaped stand-in for measuring whole agent turns without a device: the
real `runAgent` loop, the real Qwen3-1.7B-Q4_K_M GGUF, the full tool registry,
CPU only at the phone's settings (4 threads, batch 512, n_ctx 4096), one KV
sequence shared across consecutive turns exactly as on device.

**Token counts transfer to a phone exactly. Milliseconds do not** — they are a
stand-in. On the 4-vCPU cloud container used here, Q4_K prefill runs ~185 tok/s
(close to the docs' estimate for an 8 GB Snapdragon-class phone, ~3x the test
AVD), but decode is slower than a phone (8-12 vs 16-17 tok/s on the AVD), so
decode-heavy rows read pessimistic.

Setup (once): see `src/agent/eval/real/model.ts` — the GGUF at
`~/.cache/whisper-eval/qwen3-1.7b-q4km.gguf` and `node-llama-cpp` installed
under `~/.cache/whisper-eval/runner`.

## Baseline — 2026-12-02, main @ 78eb27f

Raw throughput, 4 threads: prefill 203 tok/s (300-tok prompt) / 185 tok/s
(2333-tok prompt), decode 8-12 tok/s, model load 1.05 s.
Prewarm of the system prefix (no snapshot): 2001 tokens, 9.9 s.

| scenario | plans | tools | prefill tok | decode tok | TTFT s | total s |
|---|---|---|---|---|---|---|
| chat-greeting (fast path) | 0 | 0 | 109 | 34 | 0.83 | 4.48 |
| chat-acknowledgement (fast path) | 0 | 0 | 101 | 32 | 0.80 | 4.39 |
| chat-known-fact | 1 | 0 | 330 | 14 | 3.12 | 4.10 |
| chat-how-long-eggs | 1 | 0 | 340 | 51 | 3.40 | 9.07 |
| dev-battery | 2 | 1 | 441 | 34 | 5.62 | 7.26 |
| alarm-7-tomorrow | 2 | 1 | 528 | 43 | 7.96 | 9.40 |
| cal-list-tomorrow | 2 | 1 | 564 | 65 | 10.64 | 12.79 |
| rem-in-an-hour | 2 | 1 | 568 | 82 | 11.49 | 14.54 |
| multi-contact-then-sms | 3 | 2 | 685 | 88 | 13.19 | 16.02 |
| web-search-fact | 2 | 1 | 612 | 53 | 8.35 | 11.10 |
| **mean** | 1.50 | | 428 | 50 | 6.54 | 9.32 |

### Where a tool turn's TTFT goes (cal-list-tomorrow)

| generation | prefill tok | decode tok | ms |
|---|---|---|---|
| plan 1 → `list_calendar_events` | 321 | 42 | 7,772 (2,670 to first token) |
| plan 2 → `{"respond": true}` | 156 | 6 | 1,978 |
| answer (to first token) | 87 | — | 888 |

Three terms, in order of size:
1. **Plan decode.** Every digit is its own Qwen token, so each ISO date in the
   arguments costs ~10 decode tokens; two dates are half the decision.
2. **The post-tool planning step**, whose only output on single-intent turns is
   `{"respond": true}` — a whole generation per tool turn.
3. Plan-1 prefill (~250-330 tokens: request, reference block, instruction).

Also measured (`npm run bench:prefill`, real prompt tracks):

| scenario | tokens | ms |
|---|---|---|
| first message after restart, 5-turn chat | 322 | 2,557 |
| first message after restart, 15-turn chat | 326 | 3,238 |
| average turn past history budget, ctx 4096 | 554 | 4,487 |
| average turn past history budget, ctx 8192 | 425 | 5,379 |
