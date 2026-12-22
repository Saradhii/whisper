// Working out who the user means. Pure.

export type Person = { name: string; phones: string[]; emails: string[] };

export type Found = { kind: 'one'; person: Person } | { kind: 'many'; names: string[] } | { kind: 'none' };

// People ask for "mom" and have saved "Mum".
const FAMILY = [
  ['mom', 'mum', 'mommy', 'mummy', 'mama', 'mother', 'amma', 'maa', 'ma'],
  ['dad', 'daddy', 'papa', 'father', 'appa', 'nanna', 'pop'],
];

const fold = (s: string): string =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Other words to look up in the address book for `who`. */
export function searchTerms(who: string): string[] {
  const name = fold(who).replace(/^my /, '');
  const family = FAMILY.find((f) => f.includes(name));
  return family ?? [name.split(' ')[0] || who];
}

/** Pick the person out of address book entries that may only roughly match. */
export function pickPerson(people: Person[], who: string): Found {
  const name = fold(who).replace(/^my /, '');
  const names = FAMILY.find((f) => f.includes(name)) ?? [name];
  const asked = name.split(' ');
  const unique = [...new Map(people.map((p) => [JSON.stringify([fold(p.name), p.phones, p.emails]), p])).values()];
  const tests: ((n: string) => boolean)[] = [
    (n) => names.includes(n),
    (n) => n.split(' ').some((w) => names.includes(w)),
    (n) => asked.every((a) => n.split(' ').some((w) => w.startsWith(a))),
  ];
  for (const test of tests) {
    const hits = unique.filter((p) => test(fold(p.name)));
    if (hits.length === 1) return { kind: 'one', person: hits[0]! };
    if (hits.length > 1) return { kind: 'many', names: [...new Set(hits.map((p) => p.name))] };
  }
  return { kind: 'none' };
}

export const isNumber = (s: string): boolean => /^[+(]?\d[\d\s().-]{2,}$/.test(s.trim());
export const isEmail = (s: string): boolean => /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(s.trim());
