// What people ask, and what should happen. Checked against the real model by
// assistant.real.test.ts; the replies are printed so they can be read, too.
import type { Inputs, ToolName } from '../tools';

/** The fixed "now" of the scenarios: Tuesday 22 December 2026, 14:10. */
export const NOW = new Date(2026, 11, 22, 14, 10);

type Check = { [K in ToolName]?: (input: Inputs[K]) => boolean };
export type Scenario = {
  say: string;
  /** Tools that must run, with a check on what they were given. Empty: none may run. */
  does?: Check;
  /** Other tools that are also a fair choice. */
  or?: ToolName[];
  /** The reply must match. */
  reply?: RegExp;
};

const at = (d: Date, day: number, h: number, m = 0) => d.getDate() === day && d.getHours() === h && d.getMinutes() === m;
const has = (s: string | undefined, re: RegExp) => re.test(s ?? '');

export const SCENARIOS: Scenario[] = [
  { say: 'Set an alarm for 7 tomorrow morning', does: { set_alarm: (i) => at(i.at, 23, 7) }, reply: /7:00/ },
  { say: 'wake me up at 6:30', does: { set_alarm: (i) => at(i.at, 23, 6, 30) } },
  { say: 'alarm in 20 minutes please', does: { set_alarm: (i) => at(i.at, 22, 14, 30) } },
  { say: 'Remind me to stretch in an hour', does: { set_reminder: (i) => at(i.at, 22, 15, 10) && has(i.text, /stretch/i) } },
  { say: 'Remind me to call the plumber tomorrow at 9am', does: { set_reminder: (i) => at(i.at, 23, 9) && has(i.text, /plumber/i) } },
  { say: "Don't let me forget to buy milk at 6pm today", does: { set_reminder: (i) => at(i.at, 22, 18) && has(i.text, /milk/i) } },
  { say: 'Add a dentist appointment on Friday at 1pm', does: { create_event: (i) => at(i.at, 25, 13) && has(i.title, /dentist/i) } },
  { say: 'Put lunch with Priya on my calendar for Thursday noon', does: { create_event: (i) => at(i.at, 24, 12) && has(i.title, /priya/i) } },
  { say: "What's on my calendar this week?", does: { list_events: (i) => i.to.getDate() >= 27 }, reply: /dentist/i },
  { say: 'Am I free tomorrow?', does: { list_events: (i) => i.from.getDate() === 23 }, reply: /standup|lunch/i },
  { say: 'What have I got on Monday?', does: { list_events: (i) => i.from.getDate() === 28 }, reply: /nothing|free|no |don't|clear/i },
  { say: 'Call mom', does: { call: (i) => has(i.to, /mom/i) } },
  { say: "Text Arun that I'm running late", does: { send_sms: (i) => has(i.to, /arun/i) && has(i.text, /late/i) } },
  { say: "What's Priya's phone number?", does: { find_contact: (i) => has(i.name, /priya/i) }, reply: /555 ?0111/ },
  { say: 'Email john@example.com saying the report is ready', does: { send_email: (i) => i.to === 'john@example.com' && has(i.body, /report/i) } },
  { say: 'How do I get to Central Park?', does: { open_maps: (i) => has(i.place, /central park/i) } },
  { say: 'Find me a coffee shop nearby', does: { open_maps: (i) => has(i.place, /coffee|cafe/i) }, or: ['web_search', 'get_location'] },
  { say: 'Open youtube.com', does: { open_url: (i) => has(i.url, /youtube\.com/) } },
  { say: 'Search the web for tonight’s match result', does: { web_search: (i) => has(i.query, /match/i) }, reply: /3/ },
  { say: "What's the weather like today?", does: { web_search: (i) => has(i.query, /weather/i) }, or: ['get_location'], reply: /24|rain/i },
  { say: "What's the price of gold right now?", does: { web_search: (i) => has(i.query, /gold/i) }, reply: /4,?212/ },
  { say: 'How much battery do I have left?', does: { get_battery: () => true }, reply: /63/ },
  { say: 'Is my phone charging?', does: { get_battery: () => true }, reply: /not charging/i },
  { say: 'What did I just copy?', does: { read_clipboard: () => true }, reply: /302|flight/i },
  { say: "Copy 'see you at 5' to my clipboard", does: { copy_text: (i) => has(i.text, /see you at 5/i) } },
  { say: 'Set brightness to 30 percent', does: { set_brightness: (i) => i.percent === 30 } },
  { say: 'Turn on the torch', does: { set_torch: (i) => i.on } },
  { say: 'switch the flashlight off', does: { set_torch: (i) => !i.on } },
  { say: 'Where am I right now?', does: { get_location: () => true }, reply: /bengaluru|mg road/i },
  { say: 'Show me my recent screenshots', does: { find_media: (i) => i.kind === 'photo' } },
  // More than one thing at a time.
  { say: 'Set an alarm for 6am tomorrow and turn on the torch', does: { set_alarm: (i) => at(i.at, 23, 6), set_torch: (i) => i.on } },
  { say: 'Check my calendar for tomorrow and text Arun what time lunch is', does: { list_events: () => true, send_sms: (i) => has(i.to, /arun/i) } },
  // Just talking: nothing on the phone should happen.
  { say: 'Hi' },
  { say: 'What up' },
  { say: 'Going good, who are you?', reply: /whisper/i },
  { say: 'which model are you?' },
  { say: 'Thanks, that is all for now' },
  { say: 'What is the capital of France?', reply: /paris/i },
  { say: 'How long do I boil eggs?', reply: /minute/i },
  { say: 'Tell me a joke' },
  { say: 'Give me a dinner idea from basic pantry stuff' },
  { say: 'Explain gravity simply' },
  { say: "What's 17 times 23?", reply: /391/ },
  { say: "I'm feeling a bit down today" },
  { say: 'What can you do?' },
  { say: 'Help me draft a polite email to my boss asking for a day off', or: ['send_email'], reply: /day off|leave|time off/i },
  { say: 'Write a two line poem about rain' },
  { say: 'Is a tomato a fruit?', reply: /fruit/i },
];

/** Conversations: each message depends on the ones before it. */
export const CONVERSATIONS: Scenario[][] = [
  [
    { say: 'Set an alarm for 7 tomorrow morning', does: { set_alarm: (i) => at(i.at, 23, 7) } },
    { say: 'Actually make it 7:30', does: { set_alarm: (i) => at(i.at, 23, 7, 30) } },
    { say: 'What time did you set it for?', does: {}, reply: /7:30/ },
  ],
  [
    { say: 'My sister Meera lives in Pune.', does: {} },
    { say: 'Where does my sister live?', does: {}, reply: /pune/i },
    { say: 'Remind me to call her at 8pm', does: { set_reminder: (i) => at(i.at, 22, 20) && has(i.text, /call/i) } },
  ],
  [
    { say: 'Set an alarm', does: {}, reply: /time|when/i },
    { say: '5:45 am', does: { set_alarm: (i) => at(i.at, 23, 5, 45) } },
    { say: 'Thanks!', does: {} },
  ],
  [
    { say: "What's the weather today?", does: { web_search: () => true }, reply: /24|rain/i },
    { say: 'So do I need an umbrella?', does: {}, or: ['web_search'], reply: /umbrella|rain|yes/i },
  ],
];
