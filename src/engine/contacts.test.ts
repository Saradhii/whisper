import { describe, expect, it } from 'vitest';

import { isEmail, isNumber, pickPerson, searchTerms, type Person } from './contacts';

const p = (name: string, phone = name): Person => ({ name, phones: [phone], emails: [] });
const book = [p('Mum'), p('Priya Sharma'), p('Priya Nair'), p('Arun Kumar'), p('Moma Pizza'), p('José Díaz')];
const one = (who: string) => {
  const f = pickPerson(book, who);
  return f.kind === 'one' ? f.person.name : f.kind;
};

describe('pickPerson', () => {
  it('finds family under any of the usual names', () => {
    expect(one('mom')).toBe('Mum');
    expect(one('my mother')).toBe('Mum');
    expect(searchTerms('mom')).toContain('mum');
  });
  it('matches a first name, a full name and an accent', () => {
    expect(one('arun')).toBe('Arun Kumar');
    expect(one('Priya Nair')).toBe('Priya Nair');
    expect(one('priya n')).toBe('Priya Nair');
    expect(one('jose diaz')).toBe('José Díaz');
  });
  it('asks when several people fit', () => {
    expect(pickPerson(book, 'Priya')).toEqual({ kind: 'many', names: ['Priya Sharma', 'Priya Nair'] });
  });
  it('does not take the same entry from two accounts for two people', () => {
    expect(pickPerson([p('Arun Kumar', '1'), p('Arun Kumar', '1')], 'arun').kind).toBe('one');
  });
  it('says so when nobody fits', () => {
    expect(one('Bob')).toBe('none');
    expect(one('mo')).toBe('Moma Pizza');
  });
});

describe('numbers and addresses', () => {
  it('tells them from names', () => {
    expect(['+91 98765 43210', '(555) 010-0100', '100'].every(isNumber)).toBe(true);
    expect(['mom', 'Agent 47', '12'].some(isNumber)).toBe(false);
    expect(isEmail('a@b.co')).toBe(true);
    expect(isEmail('a at b')).toBe(false);
  });
});
