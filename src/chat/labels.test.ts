import { describe, expect, it } from 'vitest';

import { splitLabel } from './labels';

describe('the two lines of a permission card', () => {
  it('are what will happen, and the rest of it', () => {
    expect(splitLabel('Remind “Lunch” · tomorrow 12:00')).toEqual(['Remind “Lunch”', 'Tomorrow 12:00']);
  });

  it('split at the last dot, because the first may be the user’s own', () => {
    expect(splitLabel('Remind “Milk · eggs” · today 18:00')).toEqual(['Remind “Milk · eggs”', 'Today 18:00']);
  });

  it('are one line when there is no more to say', () => {
    expect(splitLabel('Read the battery')).toEqual(['Read the battery', '']);
  });
});
