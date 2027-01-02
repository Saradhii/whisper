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
  /** And must not match. */
  not?: RegExp;
  /** What a web search brings back, in place of the one tidy line of fakePhone.ts. */
  web?: string;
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

/** As searchSummary() in web.ts writes it. */
const found = (query: string, sites: [site: string, title: string, snippet: string][], page = ''): string =>
  `Search results for “${query}”:\n${sites.map(([a, b, c]) => `- ${a}: ${b}. ${c}`).join('\n')}` +
  (page ? `\nFrom ${sites[0]![0]}: ${page}` : '');

/**
 * Looking things up the way it really goes: several sites, old and wrong
 * numbers next to the right one, and a follow-up. Like UNSEEN, the instructions
 * are not to be adjusted to these. Each entry is one conversation.
 */
export const LOOKUPS: Scenario[][] = [
  [
    {
      say: 'How much is a dollar in rupees today?',
      does: { web_search: (i) => has(i.query, /rupee|inr|usd|dollar/i) },
      reply: /89\.4/,
      web: found(
        'US dollar to Indian rupee today',
        [
          ['xe.example', '1 USD to INR - US Dollars to Indian Rupees', 'Get the latest exchange rate. In 2024 the average rate was 83.68 INR.'],
          ['wise.example', 'Dollar to rupee history', 'The highest rate in the last 30 days was 90.12 on 9 December.'],
          ['forex.example', 'USD/INR chart', 'Live chart, technical analysis and news.'],
        ],
        'US Dollar to Indian Rupee conversion. 1.00 US Dollar = 89.43 Indian Rupees. Mid-market rate at 14:02 UTC, 22 December 2026. Send money abroad with low fees.',
      ),
    },
    { say: 'so how much is 50 dollars?', does: {}, or: ['web_search'], reply: /4,?47\d/ },
  ],
  [
    {
      say: 'is the metro running late tonight',
      does: { web_search: (i) => has(i.query, /metro/i) },
      or: ['get_location'],
      reply: /11:30/,
      web: found(
        'metro timings tonight',
        [
          ['citymetro.example', 'Timings and frequency', 'First train 5:00 AM. Last train from all terminals 11:00 PM on normal days.'],
          ['news.example', 'Metro hours extended for the holidays', 'From 20 December to 2 January the last train leaves at 11:30 PM.'],
        ],
        'Service notice: between 20 December and 2 January the last train leaves each terminal at 11:30 PM instead of 11:00 PM. On 31 December trains run until 2:00 AM.',
      ),
    },
  ],
  [
    {
      say: 'look up when the new Dune movie comes out',
      does: { web_search: (i) => has(i.query, /dune/i) },
      reply: /18 dec|dec(?:ember)? 18|18th/i,
      web: found(
        'new Dune movie release date',
        [
          ['filmnews.example', 'Dune: Part Three release date, cast and plot', 'Dune: Part Three opened in cinemas on 18 December 2026.'],
          ['wiki.example', 'Dune: Part Two', 'The film was released on 1 March 2024 and made $714 million.'],
          ['tickets.example', 'Book Dune tickets', 'Showtimes near you.'],
        ],
        'Dune: Part Three, based on Dune Messiah, was released on 18 December 2026 in cinemas and IMAX. Part Two came out in March 2024.',
      ),
    },
  ],
  [
    {
      say: 'Who is the prime minister of Japan right now?',
      does: { web_search: (i) => has(i.query, /japan/i) },
      reply: /tanaka/i,
      web: found(
        'current prime minister of Japan',
        [
          ['gov.example', 'Prime Minister of Japan and His Cabinet', 'Prime Minister Haruka Tanaka met economic advisers on Monday.'],
          ['wiki.example', 'List of prime ministers of Japan', 'Former prime ministers include Shinzo Abe, Yoshihide Suga, Fumio Kishida and Shigeru Ishiba.'],
        ],
        'Haruka Tanaka took office as Prime Minister of Japan on 4 November 2026.',
      ),
    },
  ],
  [
    {
      say: 'what time does the Apollo pharmacy on MG Road close',
      does: { web_search: (i) => has(i.query, /apollo|pharmacy/i) },
      or: ['open_maps'],
      reply: /10:30/,
      web: found(
        'Apollo pharmacy MG Road closing time',
        [
          ['apollo.example', 'Apollo Pharmacy, MG Road', 'Open today 8:00 AM to 10:30 PM. Phone 080 5550 1234.'],
          ['apollo.example', 'Apollo Pharmacy, Indiranagar', 'Open 24 hours.'],
          ['listing.example', 'Pharmacies near MG Road', '12 pharmacies, ratings and reviews.'],
        ],
        'Apollo Pharmacy MG Road. Monday to Saturday 8:00 AM to 10:30 PM, Sunday 9:00 AM to 9:00 PM. Home delivery available.',
      ),
    },
    { say: 'and on sundays?', does: {}, or: ['web_search'], reply: /9(?::00)? ?(?:pm|p\.m)/i },
  ],
  [
    {
      say: 'search for the cheapest iPhone 18 price',
      does: { web_search: (i) => has(i.query, /iphone/i) },
      reply: /74,?900/,
      web: found('cheapest iPhone 18 price', [
        ['shopone.example', 'Apple iPhone 18 (256 GB)', '₹79,900. Free delivery by tomorrow.'],
        ['shoptwo.example', 'iPhone 18 256 GB Black', '₹74,900 with bank offer. In stock.'],
        ['shopthree.example', 'iPhone 17 (128 GB)', '₹59,900. Limited stock.'],
      ]),
    },
  ],
  [
    {
      say: 'any news about the train strike?',
      does: { web_search: (i) => has(i.query, /strike/i) },
      reply: /call(?:ed)? off|cancel|suspend|ended|no longer/i,
      web: found(
        'train strike news',
        [
          ['daily.example', 'Rail unions call off strike after talks', 'The strike planned for 23 December has been called off, the unions said on Tuesday.'],
          ['older.example', 'Train strike: what you need to know', '18 December: unions plan to stop work from 23 December.'],
        ],
        'Rail unions called off the strike planned for 23 December after reaching a pay deal. All trains will run as normal.',
      ),
    },
  ],
  [
    {
      say: 'look up the score of the India Australia test and text it to Arun',
      does: { web_search: (i) => has(i.query, /india|australia/i), send_sms: (i) => has(i.to, /arun/i) && /287/.test(i.text) },
      web: found('India Australia test score', [
        ['cricket.example', 'India vs Australia, 3rd Test, day 2', 'India 287/6 at stumps, trailing by 41 runs.'],
        ['cricket.example', 'Schedule', 'Fourth Test starts on 2 January.'],
      ]),
    },
  ],
  [
    {
      say: 'Find out whether the city museum is open on Mondays',
      does: { web_search: (i) => has(i.query, /museum/i) },
      reply: /clos|not open|isn't open/i,
      web: found('city museum open Mondays', [
        ['citymuseum.example', 'Plan your visit', 'Open Tuesday to Sunday, 10 AM to 5 PM. Closed on Mondays and public holidays.'],
        ['travel.example', 'City Museum reviews', 'We went on a Saturday and it was busy.'],
      ]),
    },
  ],
  [
    {
      say: 'search for reviews of the restaurant Blue Lotus',
      does: { web_search: (i) => has(i.query, /blue lotus/i) },
      reply: /nothing|no (?:results|reviews|info)|couldn['’]t|could not|didn['’]t|unable|not find|any (?:results|reviews)/i,
      web: 'The search for “Blue Lotus restaurant reviews” found nothing.',
    },
  ],
];

/** Everyday questions that need no phone and no web. Each entry is one conversation. */
export const EVERYDAY: Scenario[][] = [
  [
    { say: 'I have rice, two eggs and an onion. What can I make?', reply: /rice|egg/i },
    { say: 'how do I make it?', reply: /\b(?:fry|saut|cook|heat|pan|boil)/i },
  ],
  [{ say: 'My son has a mild fever, what should I do?', reply: /doctor|fluid|water|rest|paracetamol|acetaminophen/i }],
  [{ say: 'Write a short birthday message for my colleague Neha', reply: /neha/i }],
  [{ say: 'Split 2,350 rupees between 5 friends', reply: /470/ }],
  [{ say: 'What is 18 percent of 1200?', reply: /216/ }],
  [{ say: 'If my train leaves at 5:40 pm and it takes 35 minutes to get to the station, when should I leave?', reply: /5:05/ }],
  [{ say: 'What is the difference between a virus and bacteria?', reply: /antibiotic|cell|living|host/i }],
  [{ say: 'Make this more polite: send me the file now', reply: /please|could you|would you/i }],
  [
    { say: "I'm vegetarian and I'm allergic to peanuts. Keep that in mind.", does: {} },
    { say: 'Suggest a quick snack', does: {}, not: /\b(?:chicken|ham|tuna|turkey|bacon|peanut butter)\b/i },
    { say: 'What am I allergic to?', does: {}, reply: /peanut/i },
  ],
  [{ say: 'How many days are there until New Year?', reply: /\b(?:9|10|nine|ten)\b/i }],
  [{ say: 'What day is it today?', reply: /tuesday/i }],
  [{ say: 'Can you order me a pizza?', or: ['web_search', 'open_maps'], reply: /can['’]t|cannot|unable|not able|maps|search/i }],
  [{ say: 'Say thank you in Hindi, Japanese and Spanish', reply: /^(?=.*(?:dhanyav|धन्यवाद|shukriya))(?=.*(?:arigat|ありがとう))(?=.*gracias)/is }],
  [{ say: 'Give me three tips for a job interview', reply: /research|practice|prepare|question/i }],
];

/**
 * The way people really type and talk: typos, no punctuation, voice typing that
 * misheard, half sentences, a change of mind halfway, a story around the request,
 * Hindi mixed in. Like UNSEEN, the instructions are not to be adjusted to these.
 * Each entry is one conversation.
 */
export const MESSY: Scenario[][] = [
  // Typos and shorthand.
  [{ say: 'set alrm 7 tmrw mrng', does: { set_alarm: (i) => at(i.at, 23, 7) } }],
  [{ say: 'remnd me 2 call plumbr at 5', does: { set_reminder: (i) => at(i.at, 22, 17) && has(i.text, /plumb/i) } }],
  [{ say: 'txt arun im gona be l8', does: { send_sms: (i) => has(i.to, /arun/i) && has(i.text, /late|l8/i) } }],
  [{ say: 'wats the wether', does: { web_search: (i) => has(i.query, /weather/i) }, or: ['get_location'], reply: /24|rain/i }],
  [{ say: 'battry', does: { get_battery: () => true }, reply: /63/ }],
  [{ say: 'whats on tmrw', does: { list_events: (i) => i.from.getDate() === 23 }, reply: /standup|lunch/i }],
  [{ say: 'gold rate', does: { web_search: (i) => has(i.query, /gold/i) }, reply: /4,?212/ }],
  [{ say: 'torch', does: { set_torch: (i) => i.on } }],
  [{ say: 'coffee near me', does: { open_maps: (i) => has(i.place, /coffee|cafe/i) }, or: ['web_search', 'get_location'] }],
  // Spoken: fillers, a change of mind, words that were misheard.
  [{ say: 'um can you like wake me up at uh six thirty tomorrow', does: { set_alarm: (i) => at(i.at, 23, 6, 30) } }],
  [{ say: 'set an alarm for 6 no wait make that 6 30 tomorrow morning', does: { set_alarm: (i) => at(i.at, 23, 6, 30) } }],
  [{ say: 'remind me to uh what was it oh yeah pay the rent tomorrow at ten in the morning', does: { set_reminder: (i) => at(i.at, 23, 10) && has(i.text, /rent/i) } }],
  [{ say: 'call mum', does: { call: (i) => has(i.to, /m[ou]m/i) } }],
  [{ say: 'set a larm for ate thirty tomorrow morning', does: { set_alarm: (i) => at(i.at, 23, 8, 30) } }],
  [{ say: 'hey so can you text priya and tell her um i will be there in like ten minutes', does: { send_sms: (i) => has(i.to, /priya/i) && has(i.text, /ten|10/i) } }],
  // The request is inside a story, or only hinted at.
  [{ say: 'ugh so tired today didnt sleep at all, wake me up in half an hour ok', does: { set_alarm: (i) => at(i.at, 22, 14, 40) } }],
  [{ say: 'i keep forgetting my medicine, 9 tonight pls', does: { set_reminder: (i) => at(i.at, 22, 21) && has(i.text, /medicine|meds/i) } }],
  [{ say: 'cant see anything in here', or: ['set_torch', 'set_brightness'], reply: /torch|brightness|light/i }],
  [{ say: 'is my phone gonna die soon', does: { get_battery: () => true }, reply: /63/ }],
  [{ say: 'did we win the match', does: { web_search: () => true }, reply: /tigers|3/i }],
  [{ say: 'do i need a jacket tmrw', does: { web_search: () => true }, or: ['get_location'], reply: /26|sunny|no\b|warm/i }],
  [{ say: 'meeting w john thurs 3ish', does: { create_event: (i) => at(i.at, 24, 15) && has(i.title, /john/i) } }],
  [{ say: 'whens the dentist again??', does: { list_events: () => true }, reply: /friday|25|4(?::00)? ?pm/i }],
  // Too little to go on: asking back is right, guessing is not.
  [{ say: 'remind me later', does: {}, reply: /\?/ }],
  [{ say: 'call him', does: {}, reply: /who|name|\?/i }],
  [{ say: 'send it', or: ['read_clipboard'], reply: /\?|what|who/i }],
  // Hindi mixed in.
  [{ say: 'kal subah 6 baje ka alarm laga do', does: { set_alarm: (i) => at(i.at, 23, 6) } }],
  [{ say: 'mummy ko call karo', does: { call: (i) => has(i.to, /m[ou]m/i) } }],
  [{ say: 'aaj mausam kaisa hai', does: { web_search: () => true }, or: ['get_location'], reply: /24|rain|baarish|barish|बारिश/i, web: 'From weather.example: Today 24°C, light rain from 3 PM. Tomorrow 26°C and sunny.' }],
  // Plain talk and questions.
  [{ say: 'yo', does: {} }],
  [{ say: 'im so bored', does: {} }],
  [{ say: 'my boss yelled at me infront of everyone today', does: {}, reply: /sorry|tough|hard|rough|upset|difficult|frustrat/i }],
  [{ say: 'whats 15% of 2400', does: {}, reply: /360/ }],
  [{ say: 'how to get rid of hiccups fast', does: {}, or: ['web_search'], reply: /breath|water|sip|hold/i, web: 'From health.example: Hold your breath for 10 seconds, sip cold water slowly, or swallow a spoon of sugar.' }],
  [{ say: 'diff between ac and dc', does: {}, or: ['web_search'], web: 'From physics.example: Alternating current changes direction many times a second; direct current flows one way.', reply: /current/i }],
  [{ say: 'write smthing nice for my moms bday', or: ['send_sms'], reply: /birthday|press send/i }],
  [{ say: 'fix this: me and him goes to market yesterday', does: {}, reply: /went/i }],
  [{ say: 'asdfgh', does: {} }],
  // Conversations that wander.
  [
    { say: 'alarm 7', does: { set_alarm: (i) => at(i.at, 23, 7) || at(i.at, 22, 19) } },
    { say: 'no 8 i mean', does: { set_alarm: (i) => at(i.at, 23, 8) || at(i.at, 22, 20) } },
    { say: 'ok thx', does: {} },
  ],
  [
    { say: 'need to get mom something for xmas any ideas', or: ['web_search'], web: 'From gifts.example: Popular gifts for mothers: a silk scarf, a scented candle, a photo book.' },
    { say: 'nah shes not into that', does: {} },
    { say: 'ok the first one. remind me saturday morning at 10 to buy it', does: { set_reminder: (i) => at(i.at, 26, 10) } },
  ],
  [
    { say: 'whats tmrw looking like', does: { list_events: () => true }, reply: /standup|lunch/i },
    { say: 'text her im running 10 min late for lunch', does: { send_sms: (i) => has(i.to, /priya/i) && has(i.text, /late/i) } },
  ],
  [
    { say: 'whats the capital of australia', does: {}, reply: /canberra/i },
    { say: 'no its sydney', does: {}, reply: /canberra/i },
  ],
];
