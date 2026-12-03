// Clean whisper's raw output into what the user actually said. whisper.cpp
// marks non-speech with tags ("[BLANK_AUDIO]", "(upbeat music)", "[ Silence ]",
// "*coughs*", "♪") and, on near-silent input, sometimes produces caption-track
// boilerplate it learned from subtitles. Sending either to the model as a
// user turn makes the assistant answer noise.

// Bounded classes, no nested quantifiers: linear on any input.
const TAGS = /\[[^\]]{0,80}\]|\([^)]{0,80}\)|\*[^*]{0,80}\*|[♪♫]+/g;

// Whole-transcript hallucinations whisper emits on silence or noise. Matched
// only as the ENTIRE transcript, so a real sentence containing these words
// survives.
const BOILERPLATE = [
  /^thanks? (?:you )?for watching[.!]*$/i,
  /^please subscribe[.!]*$/i,
  /^subtitles? by\b.*$/i,
  /^transcribed by\b.*$/i,
  /^you$/i,
];

export function cleanTranscript(raw: string): string {
  const text = raw.replace(TAGS, ' ').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return '';
  if (BOILERPLATE.some((re) => re.test(text))) return '';
  return text;
}
