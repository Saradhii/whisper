// Did the answer to "Set an alarm for 7. Shall I?" mean yes? Only a clear yes
// counts; anything else leaves the thing undone.
const YES = /^(?:(?:oh|um|uh|well|hey|whisper) )*(?:yes|yeah|yep|yup|ya|sure|ok|okay|alright|please|go ahead|do it|correct|right|absolutely|definitely|of course|confirm|sounds good|that's right)\b/;
const NO = /\b(?:no|nope|not|don't|do not|cancel|stop|wait|never|wrong|instead|actually)\b/;

export function isYes(spoken: string): boolean {
  const s = spoken
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^\w' ]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  // "No problem" is a yes that starts with a no.
  if (/^no problem\b/.test(s)) return true;
  return YES.test(s) && !NO.test(s);
}

/** "Set alarm · tomorrow at 7:00 am" as a question to say out loud. */
export const askAloud = (label: string): string => `${label.replace(/ · /g, ', ')}. Shall I?`;
