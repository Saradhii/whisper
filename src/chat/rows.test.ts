import { describe, expect, it } from 'vitest';

import {
  appendText,
  applyToolEvent,
  cancelConfirms,
  isMachinery,
  resolveConfirm,
  stampTiming,
  toStored,
  toTurns,
  type UiMessage,
} from './rows';

const user = (content: string): UiMessage => ({ id: 'u1', role: 'user', content });
const bubble = (id: string, content: string): UiMessage => ({ id, role: 'assistant', content });
const confirmRow = (id: string): UiMessage => ({
  id,
  role: 'assistant',
  content: '',
  confirm: { name: 'set_alarm', label: 'Set alarm 7:00' },
});

describe('appendText', () => {
  it('grows the trailing assistant bubble', () => {
    const next = appendText([user('hi'), bubble('a', 'Hel')], 'lo', 'new');
    expect(next).toHaveLength(2);
    expect(next[1]!.content).toBe('Hello');
  });

  it('starts a new bubble after a user turn', () => {
    const next = appendText([user('hi')], 'Hello', 'new');
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ id: 'new', role: 'assistant', content: 'Hello' });
  });

  it('does NOT append into a pending confirmation card', () => {
    const next = appendText([confirmRow('c1')], 'text', 'new');
    expect(next).toHaveLength(2);
    expect(next[0]!.content).toBe('');
  });

  it('does NOT append into a tool chip or an error bubble', () => {
    const withChip = applyToolEvent([], { name: 'echo', label: 'Echo', status: 'done' }, 't1');
    expect(appendText(withChip, 'hi', 'n1')).toHaveLength(2);
    const err: UiMessage = { id: 'e1', role: 'assistant', content: 'boom', error: true };
    expect(appendText([err], 'hi', 'n2')).toHaveLength(2);
  });
});

describe('applyToolEvent', () => {
  it('appends a chip when nothing matches', () => {
    const next = applyToolEvent([user('x')], { name: 'echo', label: 'Echo', status: 'running' }, 't1');
    expect(next[1]!.tool).toEqual({ name: 'echo', label: 'Echo', status: 'running' });
  });

  it('settles the running chip rather than appending a second one', () => {
    let rows = applyToolEvent([], { name: 'echo', label: 'Echo', status: 'running' }, 't1');
    rows = applyToolEvent(rows, { name: 'echo', label: 'Echo', status: 'done' }, 't2');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tool!.status).toBe('done');
  });

  it('settles a chip a confirmation card already turned to denied', () => {
    // Deny converts the card to a denied chip immediately; the loop then emits
    // its own denied event. Without matching 'denied' too, that appends a
    // duplicate chip right under the first.
    const denied = resolveConfirm([confirmRow('c1')], 'c1', false);
    const next = applyToolEvent(denied, { name: 'set_alarm', label: 'Set alarm 7:00', status: 'denied' }, 't1');
    expect(next).toHaveLength(1);
    expect(next[0]!.tool!.status).toBe('denied');
  });

  it('keeps distinct labels as separate chips', () => {
    let rows = applyToolEvent([], { name: 'a', label: 'A', status: 'running' }, 't1');
    rows = applyToolEvent(rows, { name: 'b', label: 'B', status: 'running' }, 't2');
    expect(rows).toHaveLength(2);
  });
});

describe('resolveConfirm / cancelConfirms', () => {
  it('allow converts the card into a running chip in place', () => {
    const next = resolveConfirm([user('x'), confirmRow('c1')], 'c1', true);
    expect(next).toHaveLength(2);
    expect(next[1]!.confirm).toBeUndefined();
    expect(next[1]!.tool).toEqual({ name: 'set_alarm', label: 'Set alarm 7:00', status: 'running' });
  });

  it('deny converts it to a denied chip', () => {
    const next = resolveConfirm([confirmRow('c1')], 'c1', false);
    expect(next[0]!.tool!.status).toBe('denied');
  });

  it('leaves other rows alone', () => {
    const next = resolveConfirm([bubble('a', 'hi'), confirmRow('c1')], 'c1', true);
    expect(next[0]).toEqual(bubble('a', 'hi'));
  });

  it('stopping declines every card still waiting', () => {
    const next = cancelConfirms([confirmRow('c1'), confirmRow('c2')]);
    expect(next.every((m) => !m.confirm && m.tool?.status === 'denied')).toBe(true);
  });
});

describe('isMachinery', () => {
  it('classifies every non-prose row', () => {
    expect(isMachinery(bubble('a', 'hi'))).toBe(false);
    expect(isMachinery(user('hi'))).toBe(false);
    expect(isMachinery(confirmRow('c'))).toBe(true);
    expect(isMachinery({ ...bubble('t', ''), tool: { name: 'e', label: 'E', status: 'done' } })).toBe(true);
    expect(isMachinery({ ...bubble('e', 'x'), error: true })).toBe(true);
  });
});

describe('toStored', () => {
  it('drops unanswered confirmation cards', () => {
    expect(toStored(confirmRow('c1'))).toEqual([]);
  });

  it('stores an interrupted running chip as failed, not eternally spinning', () => {
    const [stored] = toStored({
      ...bubble('t', ''),
      tool: { name: 'echo', label: 'Echo', status: 'running' },
    });
    expect(stored!.tool!.status).toBe('error');
  });

  it('keeps a plain bubble intact', () => {
    expect(toStored(bubble('a', 'hello'))).toEqual([
      { id: 'a', role: 'assistant', content: 'hello' },
    ]);
  });
});

describe('timestamps', () => {
  const timing = { start: 1000, firstToken: 2500, end: 9000 };
  const chip = (id: string): UiMessage => ({
    ...bubble(id, ''),
    tool: { name: 'echo', label: 'Echo', status: 'done' },
  });

  it('persists the send time and the reply timing', () => {
    expect(toStored({ ...user('hi'), at: 42 })).toEqual([
      { id: 'u1', role: 'user', content: 'hi', at: 42 },
    ]);
    expect(toStored({ ...bubble('a', 'yo'), timing })[0]!.timing).toEqual(timing);
  });

  it('stamps the last prose row of the turn, skipping chips', () => {
    const rows = [user('q'), bubble('a1', 'let me check'), chip('t1'), bubble('a2', 'done'), chip('t2')];
    const next = stampTiming(rows, timing);
    expect(next[3]!.timing).toEqual(timing);
    expect(next[1]!.timing).toBeUndefined();
  });

  it('stamps an error row when that is the reply', () => {
    const rows = [user('q'), { ...bubble('e', 'failed'), error: true }];
    expect(stampTiming(rows, timing)[1]!.timing).toEqual(timing);
  });

  it('never reaches back past the turn into an earlier reply', () => {
    const rows = [bubble('old', 'earlier'), user('q'), chip('t1')];
    expect(stampTiming(rows, timing)).toBe(rows);
  });
});

describe('toTurns', () => {
  const chip: UiMessage = { ...bubble('t', ''), tool: { name: 'set_alarm', label: 'Set alarm', status: 'done' } };

  it('keeps questions with their answers and nothing else', () => {
    const rows = [user('hi'), bubble('a', 'Hello.'), user('alarm at 7'), chip, bubble('b', 'Alarm set.')];
    expect(toTurns(rows)).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello.' },
      { role: 'user', content: 'alarm at 7' },
      { role: 'assistant', content: 'Alarm set.' },
    ]);
  });

  it('joins an answer that has a tool in the middle', () => {
    expect(toTurns([user('q'), bubble('a', 'Let me look.'), chip, bubble('b', 'Found it.')])[1]!.content).toBe(
      'Let me look.\nFound it.',
    );
  });

  it('leaves out questions that were never answered, and errors', () => {
    const failed: UiMessage = { ...bubble('e', 'boom'), error: true };
    expect(toTurns([user('one'), failed, user('two'), bubble('a', 'Yes.'), user('three')])).toEqual([
      { role: 'user', content: 'two' },
      { role: 'assistant', content: 'Yes.' },
    ]);
  });

  it('drops reasoning saved by older versions, and says there was a picture', () => {
    const rows = [{ ...user('what is this'), image: 'file:///x.jpg' }, bubble('a', '<think>hmm</think>A cat.')];
    expect(toTurns(rows)).toEqual([
      { role: 'user', content: '(The user showed you a picture.) what is this' },
      { role: 'assistant', content: 'A cat.' },
    ]);
  });
});
