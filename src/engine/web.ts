// Turning web pages into something short enough to read quickly. Pure: the
// fetching is in device.ts.
//
// Every word sent to the model is time the user waits, so a search result is
// the few sentences that match the question, not the page.

export type SearchResult = { title: string; url: string; snippet: string };

/** Drop whole elements that are never the content. One pass, however the page is built. */
function dropBlocks(html: string): string {
  const open = /<(script|style|noscript|svg|nav|header|footer)\b/gi;
  const lower = html.toLowerCase();
  let out = '';
  let at = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const close = `</${m[1]!.toLowerCase()}`;
    const end = lower.indexOf(close, m.index);
    out += `${html.slice(at, m.index)} `;
    // Never closed: the rest of the page is inside it.
    if (end < 0) return out;
    at = end + close.length + 1;
    open.lastIndex = at;
  }
  return out + html.slice(at);
}

/**
 * Strip tags and entities from HTML and collapse whitespace.
 *
 * `<[^<>]*>` and not `<[^>]+>`: the latter is quadratic on a run of unclosed
 * `<`, which a hostile page can use to hang the app. A tag cannot contain `<`.
 */
export function htmlToText(html: string): string {
  return dropBlocks(html)
    // The end of a block is the end of a sentence, for excerpt().
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article)>|<br\s*\/?>/gi, ' \u2029')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&deg;/g, '°')
    .replace(/&amp;/g, '&')
    .replace(/[^\S\u2029]+/g, ' ')
    .replace(/(?: ?\u2029)+ ?/g, '\n')
    .trim();
}

const oneLine = (html: string): string => htmlToText(html).replace(/\s+/g, ' ');

export function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`;
}

/** DuckDuckGo wraps every link in a redirect; recover the real target. */
function unwrap(href: string): string {
  const target = /uddg=([^&]+)/.exec(href)?.[1];
  if (!target) return href;
  try {
    return decodeURIComponent(target);
  } catch {
    return href;
  }
}

// One result spans from its title link to the next one. The snippet is looked
// for inside that span, in a second step: as an optional group behind a lazy
// quantifier in one pattern it would never match anything.
const RESULT_RE =
  /<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]*class="result__a"|$)/g;
const SNIPPET_RE = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/;

/** Read a DuckDuckGo HTML results page. */
export function parseSearchResults(html: string, limit = 5): SearchResult[] {
  const out: SearchResult[] = [];
  for (const m of html.matchAll(RESULT_RE)) {
    const title = oneLine(m[2] ?? '');
    const url = unwrap(m[1] ?? '');
    // Adverts go through the search engine's own redirect.
    if (!title || /duckduckgo\.com\/y\.js/.test(url)) continue;
    out.push({ title, url, snippet: oneLine(SNIPPET_RE.exec(m[3] ?? '')?.[1] ?? '') });
    if (out.length >= limit) break;
  }
  return out;
}

const COMMON = new Set(
  'a an and are at be by can do does for from has have how i in is it me my of on or so that the this to was what when where which who will with you your'.split(' '),
);
const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];

/** The stretch of `text` that has most to do with `query`, at most `max` characters. */
export function excerpt(text: string, query: string, max = 600): string {
  const parts = text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2);
  const wanted = new Set(words(query).filter((w) => !COMMON.has(w)));
  const score = parts.map((p) => {
    const found = new Set(words(p).filter((w) => wanted.has(w)));
    // Figures are usually the answer, and very short pieces are usually menus.
    return found.size * 3 + (/\d/.test(p) ? 1 : 0) - (p.length < 25 ? 1 : 0);
  });
  let best = { from: 0, to: 0, score: -Infinity };
  for (let from = 0; from < parts.length; from++) {
    let size = 0;
    let sum = 0;
    for (let i = from; i < parts.length; i++) {
      size += parts[i]!.length + 1;
      if (size > max && i > from) break;
      sum += score[i]!;
      if (sum > best.score) best = { from, to: i + 1, score: sum };
    }
  }
  // Then as much of what follows as fits.
  let out = parts.slice(best.from, best.to).join(' ');
  for (let i = best.to; i < parts.length && out.length + parts[i]!.length < max; i++) out += ` ${parts[i]!}`;
  return cap(out, max);
}

const site = (url: string): string => /^https?:\/\/(?:www\.)?([^/?#]+)/i.exec(url)?.[1] ?? url;

/** The page DuckDuckGo shows instead of results when it suspects a robot. */
export const isRefusal = (html: string): boolean => /anomaly[-_]modal|anomaly\.js|challenge-form/i.test(html);

/** What the model reads after a search. `page` is the text of the first result. */
export function searchSummary(query: string, results: SearchResult[], page: string | null): string {
  if (!results.length) return `The search for “${query}” found nothing.`;
  const lines = results.slice(0, 4).map((r) => `- ${site(r.url)}: ${cap(r.title, 80)}. ${cap(r.snippet, 220)}`);
  const more = page ? excerpt(page, query) : '';
  return `Search results for “${query}”:\n${lines.join('\n')}${more ? `\nFrom ${site(results[0]!.url)}: ${more}` : ''}`;
}
