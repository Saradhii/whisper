/**
 * A tool's label is one line, "Remind “Lunch” · tomorrow 12:00". The card that
 * asks for permission has room for two: what, and the rest of it.
 */
export function splitLabel(label: string): [what: string, detail: string] {
  const at = label.lastIndexOf(' · ');
  if (at < 0) return [label, ''];
  const detail = label.slice(at + 3);
  return [label.slice(0, at), detail.charAt(0).toUpperCase() + detail.slice(1)];
}
