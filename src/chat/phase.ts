// What the chat screen is waiting FOR, and the word for it. Two surfaces read
// it (the row under the transcript and a running tool), and they must never
// disagree about what the turn is doing.

/** What the turn is doing during a wait the user can see. */
export type ThinkingPhase =
  /** The model is still being loaded; the message is next in line. */
  | { kind: 'loading' }
  /** The model has the message and has produced nothing yet. */
  | { kind: 'thinking' }
  /** A tool is about to run, or running. */
  | { kind: 'tool'; name: string }
  /** A tool returned; the model is reading the result. */
  | { kind: 'composing' };

const LABELS: Record<ThinkingPhase['kind'], string> = {
  loading: 'Getting ready…',
  thinking: 'Thinking…',
  tool: 'Working…',
  composing: 'Reading the result…',
};

export const phaseLabel = (phase: ThinkingPhase): string => LABELS[phase.kind];
