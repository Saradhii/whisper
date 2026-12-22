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
  {
    say: 'Check my calendar for tomorrow and text Arun what time lunch is',
    does: { list_events: () => true, send_sms: (i) => has(i.to, /arun/i) },
    reply: /^(?!.*(?:sent|texted)).*press send/is, // it is a draft
  },
  { say: 'Turn on the torch and tell me a joke', does: { set_torch: (i) => i.on }, reply: /torch is on\.\s+\S.{20}/is },
  { say: 'Remind me to buy milk and eggs at 6pm', does: { set_reminder: (i) => at(i.at, 22, 18) && has(i.text, /eggs/i) } },
  { say: 'Schedule a haircut for the 29th at 11:30', does: { create_event: (i) => at(i.at, 29, 11, 30) && has(i.title, /hair/i) } },
  { say: "Set an alarm for 5am tomorrow and tell me what's on my calendar then", does: { set_alarm: (i) => at(i.at, 23, 5), list_events: () => true }, reply: /standup|lunch/i },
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
    { say: 'Actually make it 7:30', does: { set_alarm: (i) => at(i.at, 23, 7, 30) }, reply: /still on/ },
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

/**
 * Requests that were written after the instructions, to see how those do on
 * wordings they were not chosen for. Do not adjust the instructions to these:
 * move one to the lists above if you do, and write a new one.
 */
export const UNSEEN: Scenario[] = [
  { say: 'get me up at quarter to six tomorrow', does: { set_alarm: (i) => at(i.at, 23, 5, 45) } },
  { say: 'I need an alarm for noon', does: { set_alarm: (i) => at(i.at, 23, 12) } },
  { say: 'nap time, wake me in 45 mins', does: { set_alarm: (i) => at(i.at, 22, 14, 55) } },
  { say: 'ping me at half past four to take the cake out', does: { set_reminder: (i) => at(i.at, 22, 16, 30) && has(i.text, /cake/i) } },
  { say: 'Can you remind me on Sunday evening at 7 to pack my gym bag?', does: { set_reminder: (i) => at(i.at, 27, 19) && has(i.text, /gym|pack/i) } },
  { say: 'Remind me about the electricity bill', does: {}, reply: /when|time/i },
  { say: 'block tomorrow 3pm for a project review', does: { create_event: (i) => at(i.at, 23, 15) && has(i.title, /review/i) } },
  { say: 'when is my dentist thing?', does: { list_events: () => true }, reply: /friday|25|4(?::00)? ?pm/i },
  { say: 'Do I have anything on Friday?', does: { list_events: () => true }, reply: /dentist/i },
  { say: 'ring Priya', does: { call: (i) => has(i.to, /priya/i) } },
  { say: "message mom happy birthday", does: { send_sms: (i) => has(i.to, /mom/i) && has(i.text, /birthday/i) } },
  { say: "do you have Arun's email address?", does: { find_contact: (i) => has(i.name, /arun/i) }, reply: /arun@example\.com/i },
  { say: 'Text Rohan that I left', reply: /rohan/i, or: ['find_contact', 'send_sms'] },
  { say: 'directions to the airport', does: { open_maps: (i) => has(i.place, /airport/i) } },
  { say: 'its too dark in here, light please', does: { set_torch: (i) => i.on } },
  { say: 'dim the screen all the way down', does: { set_brightness: (i) => i.percent <= 10 } },
  { say: 'do I need to plug my phone in?', does: { get_battery: () => true }, reply: /63/ },
  { say: 'who won the football match tonight', does: { web_search: () => true }, reply: /tigers/i },
  { say: 'latest news about the city library', does: { web_search: () => true }, reply: /9|6|librar/i },
  { say: 'Who wrote Pride and Prejudice?', does: {}, reply: /austen/i },
  { say: 'why is the sky blue', does: {}, reply: /scatter|light/i },
  { say: 'Translate good morning to French', does: {}, reply: /bonjour/i },
  { say: 'How do alarms on phones work?', does: {} },
  { say: 'My battery at work died and my boss was angry', does: {} },
  { say: 'I called my mom yesterday, it was nice', does: {} },
  { say: 'suggest a name for my cat', does: {} },
  { say: 'convert 5 miles to km', does: {}, reply: /8(?:\.0\d*)?/ },
  { say: 'What is a good way to fall asleep faster?', does: {} },
  { say: 'set a daily alarm for 6:15 am', does: { set_alarm: (i) => at(i.at, 23, 6, 15) }, reply: /one time only/ },
  { say: 'what does my Wednesday look like and will it rain', does: { list_events: () => true, web_search: () => true }, reply: /standup|lunch/i },
];
