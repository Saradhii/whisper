import { describe, expect, it } from 'vitest';

import { cleanTranscript } from './transcript';

describe('cleanTranscript', () => {
  it('keeps ordinary speech, collapsing whitespace', () => {
    expect(cleanTranscript('  What time is it   in Tokyo? ')).toBe('What time is it in Tokyo?');
  });

  it('drops whisper non-speech tags', () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBe('');
    expect(cleanTranscript(' [ Silence ] ')).toBe('');
    expect(cleanTranscript('(upbeat music)')).toBe('');
    expect(cleanTranscript('*coughs* ♪♪')).toBe('');
    expect(cleanTranscript('[Music] Set a timer (inaudible) for ten minutes')).toBe(
      'Set a timer for ten minutes',
    );
  });

  it('drops caption boilerplate only when it is the whole transcript', () => {
    expect(cleanTranscript('Thanks for watching!')).toBe('');
    expect(cleanTranscript('Thank you for watching.')).toBe('');
    expect(cleanTranscript('you')).toBe('');
    expect(cleanTranscript('Thank you.')).toBe('Thank you.');
    expect(cleanTranscript('Thanks for watching the kids yesterday')).toBe(
      'Thanks for watching the kids yesterday',
    );
  });

  it('returns empty for punctuation-only output', () => {
    expect(cleanTranscript(' ... ')).toBe('');
  });

  it('is linear on hostile input', () => {
    const s = '['.repeat(20000) + '('.repeat(20000) + '*'.repeat(20000);
    const t0 = Date.now();
    cleanTranscript(s);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});
