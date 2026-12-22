// The phone side of every tool. Permissions are asked for on first use.
import * as Battery from 'expo-battery';
import * as Brightness from 'expo-brightness';
import * as Calendar from 'expo-calendar';
import * as Clipboard from 'expo-clipboard';
import * as Contacts from 'expo-contacts';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Location from 'expo-location';
import * as MediaLibrary from 'expo-media-library';
import * as Notifications from 'expo-notifications';
import { Linking, Platform } from 'react-native';

import { setTorch } from '@/src/torch/Torch';

import { isEmail, isNumber, pickPerson, searchTerms, type Person } from './contacts';
import { act, AskUser, describeEvents, handOver, mediaMatches, said, type Device } from './tools';
import { cap, excerpt, htmlToText, isRefusal, parseSearchResults, searchSummary } from './web';
import { sayDay } from './when';

const SEARCH_TIMEOUT_MS = 10_000;
/** Reading the first result makes answers better, but is not worth a long wait. */
const FIRST_RESULT_TIMEOUT_MS = 2_500;
const MAX_BODY = 512 * 1024;

async function allow(request: Promise<{ granted: boolean }>, what: string): Promise<void> {
  if (!(await request).granted) {
    throw new Error(`I need permission to use your ${what}. You can turn it on in the phone's settings, under Whisper.`);
  }
}

async function get(url: string, timeoutMs: number): Promise<string> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    // The body is read inside the timeout too: a server can stall half way.
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Android 15; Mobile)', Range: `bytes=0-${MAX_BODY - 1}` },
      signal: abort.signal,
    });
    if (!res.ok) throw new Error(`That site returned an error (${res.status}).`);
    const type = res.headers.get('content-type') ?? '';
    if (type && !/text|html|json|xml/i.test(type)) throw new Error("That page isn't something I can read.");
    if (Number(res.headers.get('content-length')) > 5 * 1024 * 1024) throw new Error('That page is too large to read.');
    return (await res.text()).slice(0, MAX_BODY);
  } catch (e) {
    if (abort.signal.aborted) throw new Error("The internet didn't answer in time. Please try again.");
    if (e instanceof TypeError) throw new Error("I couldn't get online. Check the internet connection and try again.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function findPeople(who: string): Promise<Person[]> {
  await allow(Contacts.requestPermissionsAsync(), 'contacts');
  const found = await Promise.all(
    searchTerms(who).map((name) =>
      Contacts.getContactsAsync({ name, fields: [Contacts.Fields.PhoneNumbers, Contacts.Fields.Emails] }),
    ),
  );
  return found
    .flatMap((r) => r.data)
    .map((c) => ({
      name: c.name ?? '',
      // The mobile number first, then whichever is marked as the main one.
      phones: [...(c.phoneNumbers ?? [])]
        .sort((a, b) => Number(/mobile/i.test(b.label ?? '')) - Number(/mobile/i.test(a.label ?? '')) || Number(!!b.isPrimary) - Number(!!a.isPrimary))
        .flatMap((p) => p.number ?? []),
      emails: (c.emails ?? []).flatMap((e) => e.email ?? []),
    }))
    .filter((p) => p.name);
}

/** Turn a name, number or address into somewhere to send to. */
async function reach(to: string, by: 'phones' | 'emails'): Promise<{ who: string; address: string }> {
  if (by === 'phones' ? isNumber(to) : isEmail(to)) return { who: to, address: to };
  const people = await findPeople(to);
  const usable = pickPerson(people.filter((p) => p[by].length), to);
  if (usable.kind === 'one') return { who: usable.person.name, address: usable.person[by][0]! };
  if (usable.kind === 'many') throw new AskUser(said.which(to, usable.names));
  const known = pickPerson(people, to);
  throw new AskUser(
    known.kind === 'one' ? said.noAddress(known.person.name, by === 'phones' ? 'phone number' : 'email address') : said.noContact(to),
  );
}

async function openApp(url: string, what: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    throw new Error(`I couldn't find an app on this phone that can ${what}.`);
  }
}

/** The calendar the user is most likely looking at: a synced account, then any they can write to. */
async function mainCalendar(): Promise<string> {
  const writable = (await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT)).filter((c) => c.allowsModifications);
  const google = writable.filter((c) => c.source?.type === 'com.google');
  const best = google.find((c) => c.isPrimary) ?? google[0] ?? writable.find((c) => c.isPrimary) ?? writable[0];
  if (!best) throw new Error("There's no calendar on this phone I can add to. Set one up in your calendar app first.");
  return best.id;
}

const endOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);

export const device: Device = {
  async set_alarm({ at, label }) {
    if (Platform.OS !== 'android') throw new Error('I can only set alarms on Android.');
    await IntentLauncher.startActivityAsync('android.intent.action.SET_ALARM', {
      extra: {
        'android.intent.extra.alarm.HOUR': at.getHours(),
        'android.intent.extra.alarm.MINUTES': at.getMinutes(),
        'android.intent.extra.alarm.MESSAGE': label ?? 'Alarm',
        'android.intent.extra.alarm.SKIP_UI': true,
      },
    }).catch(() => {
      throw new Error("I couldn't find a clock app on this phone that can set alarms.");
    });
    return act(said.alarm(at, new Date()));
  },

  async set_reminder({ text, at }) {
    await allow(Notifications.requestPermissionsAsync(), 'notifications');
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('reminders', {
        name: 'Reminders',
        importance: Notifications.AndroidImportance.MAX,
      });
    }
    await Notifications.scheduleNotificationAsync({
      content: { title: 'Reminder', body: text },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: 'reminders' },
    });
    return act(said.reminder(text, at, new Date()));
  },

  async create_event(i) {
    await allow(Calendar.requestCalendarPermissionsAsync(), 'calendar');
    await Calendar.createEventAsync(await mainCalendar(), {
      title: i.title,
      startDate: i.at,
      endDate: i.allDay ? endOfDay(i.at) : new Date(+i.at + 60 * 60_000),
      allDay: i.allDay,
      ...(i.place ? { location: i.place } : {}),
    });
    return act(said.event(i, new Date()));
  },

  async list_events({ from, to }) {
    await allow(Calendar.requestCalendarPermissionsAsync(), 'calendar');
    const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
    const events = calendars.length
      ? await Calendar.getEventsAsync(calendars.map((c) => c.id), from, endOfDay(to))
      : [];
    const entries = events
      .map((e) => ({
        title: String(e.title ?? 'Untitled'),
        at: new Date(e.startDate as string | Date),
        allDay: !!e.allDay,
        ...(e.location ? { place: e.location } : {}),
      }))
      .sort((a, b) => +a.at - +b.at);
    return { result: describeEvents(entries, from, to, new Date()) };
  },

  async find_contact({ name }) {
    const people = await findPeople(name);
    const found = pickPerson(people, name);
    if (found.kind === 'none') return act(said.noContact(name));
    if (found.kind === 'many') {
      const shown = people.filter((p) => found.names.includes(p.name)).slice(0, 5);
      return { result: shown.map((p) => `${p.name}: ${[...p.phones, ...p.emails].join(', ') || 'no details'}`).join('\n') };
    }
    const { person } = found;
    const parts = [
      person.phones.length ? `phone ${person.phones.slice(0, 3).join(', ')}` : '',
      person.emails.length ? `email ${person.emails.slice(0, 3).join(', ')}` : '',
    ].filter(Boolean);
    return { result: `${person.name}: ${parts.join('; ') || 'no phone number or email saved'}` };
  },

  async call({ to }) {
    const { who, address } = await reach(to, 'phones');
    await openApp(`tel:${encodeURIComponent(address)}`, 'make calls');
    return handOver(said.call(who));
  },

  async send_sms({ to, text }) {
    const { who, address } = await reach(to, 'phones');
    await openApp(`sms:${encodeURIComponent(address)}?body=${encodeURIComponent(text)}`, 'send texts');
    return handOver(said.sms(who));
  },

  async send_email({ to, subject, body }) {
    const { who, address } = await reach(to, 'emails');
    await openApp(
      `mailto:${encodeURIComponent(address)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
      'send email',
    );
    return handOver(said.email(who));
  },

  async open_maps({ place }) {
    await openApp(`geo:0,0?q=${encodeURIComponent(place)}`, 'show maps');
    return act(said.maps(place));
  },

  async open_url({ url }) {
    await openApp(url, 'open web pages');
    return act(said.opened(url));
  },

  async web_search({ query }) {
    const html = await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, SEARCH_TIMEOUT_MS);
    const results = parseSearchResults(html);
    if (!results.length && isRefusal(html)) {
      throw new Error('The search site wants to check that a person is searching, so it gave no results. Try again later.');
    }
    const page = results[0]
      ? await get(results[0].url, FIRST_RESULT_TIMEOUT_MS).then(htmlToText).catch(() => null)
      : null;
    return { result: searchSummary(query, results, page) };
  },

  async read_page({ url }) {
    const text = htmlToText(await get(url, SEARCH_TIMEOUT_MS));
    return { result: text ? `From ${url}: ${excerpt(text, '', 1800)}` : 'That page has no text to read.' };
  },

  async get_battery() {
    const [level, state] = await Promise.all([Battery.getBatteryLevelAsync(), Battery.getBatteryStateAsync()]);
    const plugged = state === Battery.BatteryState.CHARGING || state === Battery.BatteryState.FULL;
    return act(said.battery(Math.round(level * 100), plugged));
  },

  async read_clipboard() {
    const text = await Clipboard.getStringAsync();
    return text ? { result: `The user copied: "${cap(text, 1200)}"` } : act('Your clipboard is empty.');
  },

  async copy_text({ text }) {
    await Clipboard.setStringAsync(text);
    return act(said.copied());
  },

  async set_brightness({ percent }) {
    await Brightness.setBrightnessAsync(percent / 100);
    return act(said.brightness(percent));
  },

  async set_torch({ on }) {
    await setTorch(on);
    return act(said.torch(on));
  },

  async get_location() {
    await allow(Location.requestForegroundPermissionsAsync(), 'location');
    const fix =
      (await Location.getLastKnownPositionAsync({ maxAge: 2 * 60_000, requiredAccuracy: 200 })) ??
      (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
    const place = (await Location.reverseGeocodeAsync(fix.coords).catch(() => []))[0];
    const at = [place?.name, place?.street, place?.district, place?.city, place?.region, place?.country];
    const address = [...new Set(at.filter(Boolean))].join(', ');
    return { result: address || `${fix.coords.latitude.toFixed(4)}, ${fix.coords.longitude.toFixed(4)}` };
  },

  async find_media({ query, kind }) {
    await allow(MediaLibrary.requestPermissionsAsync(), 'photos and media');
    const page = await MediaLibrary.getAssetsAsync({
      first: 500,
      mediaType: MediaLibrary.MediaType[kind],
      sortBy: [[MediaLibrary.SortBy.creationTime, false]],
    });
    const hits = page.assets.filter((a) => mediaMatches(a.filename, query)).slice(0, 10);
    const now = new Date();
    return {
      result: hits.length
        ? `Newest first: ${hits.map((a) => `${cap(a.filename, 60)} (${sayDay(new Date(a.creationTime), now)})`).join(', ')}`
        : `No ${kind === 'audio' ? 'audio files' : `${kind}s`} found${query ? ` for “${query}”` : ''}.`,
    };
  },
};
