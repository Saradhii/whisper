import { describe, expect, it } from 'vitest';

import { plain, takeApart } from './streamed';

const REPLY = `Here is a **short** comparison:

| Feature | Green | Black |
| :--- | :--- | :--- |
| **Oxidation** | None | Full |
| Caffeine | Some | More |

### Brewing

1. **Water**: just off the boil.
2. **Time**: two minutes.

   A minute more for black tea.

3. *Leaves*: loose ones.

\`\`\`js
const a = 2 * 3;

const b = a;
\`\`\`

Enjoy.`;

const words = (tail: string) => plain(tail).map((r) => r.text).join('');

describe('a reply taken apart while it is written', () => {
  it('never changes a block that was finished, and loses nothing', () => {
    let before: string[] = [];
    for (let n = 1; n <= REPLY.length; n++) {
      const { blocks, lines, tail, code } = takeApart(REPLY.slice(0, n));
      expect(blocks.slice(0, before.length)).toEqual(before);
      before = blocks;
      const all = [...blocks, lines, tail, code ?? ''].join('').replace(/\s/g, '');
      const fenced = code === null ? REPLY.slice(0, n) : REPLY.slice(0, n).replace(/```j?s?/, '');
      expect(all).toBe(fenced.replace(/\s/g, ''));
    }
  });

  it('cuts at empty lines, but not inside code or a list item', () => {
    const { blocks, tail } = takeApart(REPLY);
    expect(blocks).toHaveLength(6);
    expect(blocks[3]).toContain('A minute more');
    expect(blocks[5]).toContain('const b');
    expect(tail).toBe('Enjoy.');
  });

  it('keeps finished items apart from the one being written', () => {
    expect(takeApart('Tips:\n- one\n- two\n- thr')).toMatchObject({ lines: 'Tips:\n- one\n- two', tail: '- thr' });
    // Not yet known to be an item: the line stays with the one before.
    expect(takeApart('- one\n- two\n-')).toMatchObject({ lines: '- one', tail: '- two\n-' });
  });

  it('draws a table from the moment it is one', () => {
    expect(takeApart('| a | b |')).toMatchObject({ lines: '', tail: '| a | b |' });
    expect(takeApart('| a | b |\n|---|--')).toMatchObject({ lines: '', tail: '| a | b |\n|---|--' });
    expect(takeApart('| a | b |\n|---|---|\n| 1')).toMatchObject({ lines: '| a | b |\n|---|---|', tail: '| 1' });
  });

  it('knows code that has no end yet', () => {
    expect(takeApart('So:\n```js\nlet a;\n\nlet b')).toEqual({ blocks: [], lines: 'So:', tail: '', code: 'let a;\n\nlet b' });
  });

  it('is nothing for nothing', () => {
    expect(takeApart('')).toEqual({ blocks: [], lines: '', tail: '', code: null });
  });
});

describe('the words at the end', () => {
  it('come without their marks', () => {
    expect(words('| **a** | b |\n|---|---|')).toBe('a · b');
    expect(words('- some `code` and [a link](https://example.org)')).toBe('•  some code and a link');
    expect(words('> as they say')).toBe('as they say');
    expect(words('an *apple*, a *pea')).toBe('an apple, a pea');
  });

  it('keep what only looks like one', () => {
    expect(words('2*3 is 2 * 3')).toBe('2*3 is 2 * 3');
    expect(words('#hashtag')).toBe('#hashtag');
  });

  it('are bold before the closing mark is there', () => {
    expect(plain('1. **Water')).toEqual([
      { text: '1. ', bold: false },
      { text: 'Water', bold: true },
    ]);
    expect(plain('**Water*')).toEqual([{ text: 'Water', bold: true }]);
    expect(plain('## Brewing')).toEqual([{ text: 'Brewing', bold: true }]);
  });
});
