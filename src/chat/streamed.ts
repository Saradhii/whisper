// A reply while it is being written. Drawing all of it as markdown again for
// every few words is too much work beside a running model, and showing it as it
// comes shows its marks: **, |, ###. So it is taken apart: what is finished is
// drawn once, as markdown, and only the few words at the end change.

export type Streamed = {
  /** Finished blocks. One that is here never changes again. */
  blocks: string[];
  /** The finished items or rows of the list or table at the end. */
  lines: string;
  /** What is being written, marks and all: see `plain`. */
  tail: string;
  /** What is being written, when that is a block of code. */
  code: string | null;
};

const FENCE = /^\s*(?:```|~~~)/;
const ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s/;
const ROW = /^\s*\|/;
/** The line of dashes under the head of a table. */
const isRuler = (line: string) => /^[\s|:-]+$/.test(line) && line.includes('-');

export function takeApart(text: string): Streamed {
  const blocks: string[] = [];
  let block: string[] = [];
  let fence = -1; // where in the block an open fence is
  let blank = false; // an empty line came last
  for (const line of text.split('\n')) {
    if (fence < 0 && line.trim() === '') {
      blank = true;
      block.push(line);
      continue;
    }
    // An indented line after an empty one may still belong to a list item.
    if (blank && fence < 0 && !/^\s/.test(line) && block.some((l) => l.trim() !== '')) {
      blocks.push(block.join('\n').trim());
      block = [];
    }
    blank = false;
    if (FENCE.test(line)) fence = fence < 0 ? block.length : -1;
    block.push(line);
  }

  if (fence >= 0) {
    return { blocks, lines: block.slice(0, fence).join('\n').trim(), tail: '', code: block.slice(fence + 1).join('\n') };
  }
  let last = block.length - 1;
  while (last > 0 && !ITEM.test(block[last]!) && !ROW.test(block[last]!)) last--;
  // A table is one from its second line on.
  if (last > 0 && ROW.test(block[last]!) && !block.slice(0, last).some((l) => ROW.test(l) && isRuler(l))) {
    last = block.findIndex((l) => ROW.test(l));
  }
  return { blocks, lines: block.slice(0, Math.max(0, last)).join('\n').trim(), tail: block.slice(Math.max(0, last)).join('\n').trim(), code: null };
}

export type Run = { text: string; bold: boolean };

/** Words without their marks. Bold is kept, open or closed: the rest is small. */
export function plain(tail: string): Run[] {
  const lines: string[] = [];
  for (const line of tail.split('\n')) {
    if (ROW.test(line)) {
      if (isRuler(line)) continue;
      const cells = line.split('|').map((c) => c.trim());
      lines.push(cells.filter((c) => c !== '').join(' · '));
    } else {
      lines.push(
        line
          .replace(/^\s*#{1,6}\s+(\S.*)$/, '**$1**')
          .replace(/^(\s*)[-*+]\s/, '$1•  ')
          .replace(/^\s*>\s?/, ''),
      );
    }
  }
  const words = lines
    .join('\n')
    .replace(/`/g, '')
    .replace(/\[([^\][]+)\]\([^()\s]*\)?/g, '$1')
    // One star at the very end is half of two, or the start of a slant.
    .replace(/(?<!\*)\*$/, '');
  return words
    .split('**')
    .map((text, i) => ({ text: slantless(text), bold: i % 2 === 1 }))
    .filter((run) => run.text !== '');
}

/** *so* loses its stars; 2*3 and 2 * 3 keep theirs. */
function slantless(text: string): string {
  return text.replace(/(?<![\w*])\*(?=[^\s*])/g, '').replace(/(?<=[^\s*])\*(?![\w*])/g, '');
}
