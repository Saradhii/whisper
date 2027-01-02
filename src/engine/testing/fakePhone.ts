// A phone made of plain data: every tool answers from a small fixed world, in
// the words the real device layer uses.
import { act, describeEvents, handOver, said, type CalendarEntry, type Device, type Outcome, type ToolName } from '../tools';

const PEOPLE: Record<string, { phone: string; email: string }> = {
  Mom: { phone: '+1 555 0100', email: 'mom@example.com' },
  'Priya Sharma': { phone: '+1 555 0111', email: 'priya@example.com' },
  'Arun Kumar': { phone: '+1 555 0122', email: 'arun@example.com' },
};
const person = (who: string) =>
  Object.keys(PEOPLE).find((n) => n.toLowerCase().includes(who.toLowerCase()) || who.toLowerCase().includes(n.toLowerCase()));

export type Done = { name: ToolName; input: unknown };

/** `web.page`, when set, is what the next searches bring back. */
export function fakePhone(clock: () => Date): { device: Device; done: Done[]; web: { page?: string } } {
  const web: { page?: string } = {};
  const done: Done[] = [];
  const now = clock();
  const day = (n: number, h: number, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, h, m);
  const calendar: CalendarEntry[] = [
    { title: 'Team standup', at: day(1, 9, 30) },
    { title: 'Lunch with Priya', at: day(1, 13) },
    { title: 'Dentist', at: day(3, 16), place: 'City Dental' },
  ];
  const to = (who: string, say: (name: string) => string): Outcome => {
    if (/[@\d]/.test(who)) return handOver(say(who));
    const name = person(who);
    return name ? handOver(say(name)) : act(said.noContact(who));
  };

  const device: Device = {
    set_alarm: async (i) => act(said.alarm(i.at, clock())),
    set_reminder: async (i) => act(said.reminder(i.text, i.at, clock())),
    create_event: async (i) => act(said.event(i, clock())),
    list_events: async (i) => {
      const end = +i.to + 864e5;
      return { result: describeEvents(calendar.filter((e) => +e.at >= +i.from && +e.at < end), i.from, i.to, clock()) };
    },
    find_contact: async (i) => {
      const n = person(i.name);
      return n
        ? { result: `${n}: phone ${PEOPLE[n]!.phone}, email ${PEOPLE[n]!.email}` }
        : { result: said.noContact(i.name), say: said.noContact(i.name) };
    },
    call: async (i) => to(i.to, said.call),
    send_sms: async (i) => to(i.to, said.sms),
    send_email: async (i) => to(i.to, said.email),
    open_maps: async (i) => act(said.maps(i.place)),
    open_url: async (i) => act(said.opened(i.url)),
    web_search: async (i) => ({
      result: web.page ?? (/gold/i.test(i.query)
        ? 'From goldprice.example: Gold is trading at $4,212 per ounce today, up 0.4%.'
        : /weather|rain|umbrella/i.test(i.query)
          ? 'From weather.example: Today 24°C, light rain from 3 PM. Tomorrow 26°C and sunny.'
          : /match|score|cricket|football|game/i.test(i.query)
            ? 'From scores.example: Final score tonight: Tigers 3, Lions 1.'
            : `From news.example: Top result for "${i.query}": the city library opens at 9 AM and closes at 6 PM.`),
    }),
    read_page: async (i) => ({ result: `From ${i.url}: Example Domain. This domain is for use in examples.` }),
    get_battery: async () => act(said.battery(63, false)),
    read_clipboard: async () => ({ result: 'The user copied: "Flight AI 302 departs 18:45 from gate 14"' }),
    copy_text: async () => act(said.copied()),
    set_brightness: async (i) => act(said.brightness(i.percent)),
    set_torch: async (i) => act(said.torch(i.on)),
    get_location: async () => ({ result: 'MG Road, Bengaluru, Karnataka, India' }),
    find_media: async (i) => ({ result: `Newest ${i.kind}s: Screenshot_1221.png (yesterday), IMG_2041.jpg (20 Dec)` }),
  };
  for (const name of Object.keys(device) as ToolName[]) {
    const real = device[name] as (input: unknown) => Promise<Outcome>;
    (device as Record<ToolName, unknown>)[name] = (input: unknown) => {
      done.push({ name, input });
      return real(input);
    };
  }
  return { device, done, web };
}
