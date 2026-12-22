import { describe, expect, it } from 'vitest';

import { Assistant, type Hooks } from './assistant';
import { call, fakeModel } from './testing/fakeModel';
import { fakePhone } from './testing/fakePhone';

const NOW = new Date(2026, 11, 22, 14, 10);

async function setup(clock: () => Date = () => NOW) {
  const model = fakeModel();
  const phone = fakePhone(clock);
  const a = new Assistant(model.native, phone.device, clock);
  await a.load(
    { modelPath: 'm', cacheDir: 'c', contextTokens: 4096 },
    { style: { maxTokens: 512 } },
  );
  model.clear();
  const tools: string[] = [];
  let shown = '';
  const hooks: Hooks = {
    onText: (s) => (shown += s),
    onTool: (e) => tools.push(`${e.label} ${e.status}`),
    confirm: async () => true,
  };
  return { model, phone, a, hooks, tools, shown: () => shown };
}
/** Let background work finish. */
const idle = (a: Assistant) => a.refresh();

describe('a turn', () => {
  it('is one pass for plain talk, and gets ready for the next one', async () => {
    const t = await setup();
    t.model.says('Hello there!');
    const r = await t.a.ask('Hi', t.hooks);
    expect(r.text).toBe('Hello there!');
    expect(t.shown()).toBe('Hello there!');
    await idle(t.a);
    expect(t.model.ops()).toBe('generate append');
  });

  it('answers an action from the action, without asking the model again', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: '7 tomorrow morning' }));
    const r = await t.a.ask('Set an alarm for 7 tomorrow morning', t.hooks);
    expect(r.text).toBe('Alarm set for tomorrow at 7:00 AM.');
    expect(t.phone.done).toEqual([{ name: 'set_alarm', input: { at: new Date(2026, 11, 23, 7) } }]);
    expect(t.tools).toEqual(['Set alarm · tomorrow at 7:00 AM running', 'Set alarm · tomorrow at 7:00 AM done']);
    await idle(t.a);
    expect(t.model.ops()).toBe('generate append');
    // The model is told what was done and said, for the turns after this one.
    expect(t.model.log[1]!.text).toContain('Alarm set for tomorrow');
  });

  it('gives a lookup back to the model', async () => {
    const t = await setup();
    t.model.says(call('list_events', { day: 'tomorrow' }), 'You have a standup at 9:30 AM.');
    const r = await t.a.ask('Am I free tomorrow?', t.hooks);
    expect(r.text).toBe('You have a standup at 9:30 AM.');
    expect(t.model.log[1]!.text).toContain('Team standup');
  });

  it('says each outcome as it happens when more was asked for, and drops a bare OK', async () => {
    const t = await setup();
    t.model.says(call('set_torch', { on: true }), call('get_battery'), 'OK.');
    const r = await t.a.ask('Turn on the torch and tell me my battery', t.hooks);
    expect(t.phone.done.map((d) => d.name)).toEqual(['set_torch', 'get_battery']);
    expect(r.text).toBe('The torch is on. Your battery is at 63%, not charging.');
    // It is shown before the model is asked what else there is to do.
    const second = t.model.log.filter((l) => l.op === 'generate')[1]!.text;
    expect(second).toContain('The user has been told this');
  });

  it('adds the rest of a request behind the action', async () => {
    const t = await setup();
    t.model.says(call('set_torch', { on: true }), "Okay, here's one: why did the bulb blush?");
    const r = await t.a.ask('Turn on the torch and tell me a joke', t.hooks);
    expect(r.text).toBe("The torch is on. Okay, here's one: why did the bulb blush?");
  });

  it('says that a corrected alarm does not replace the first', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: '7 tomorrow morning' }), call('set_alarm', { when: '7:30 tomorrow morning' }));
    expect((await t.a.ask('Alarm at 7 tomorrow morning', t.hooks)).text).toBe('Alarm set for tomorrow at 7:00 AM.');
    expect((await t.a.ask('Actually make it 7:30', t.hooks)).text).toBe(
      'Alarm set for tomorrow at 7:30 AM. The earlier alarm is still on. You can turn it off in your clock app.',
    );
  });

  it('says nothing of the sort about a second alarm that was wanted', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: '7 tomorrow morning' }), call('set_alarm', { when: '8 tomorrow morning' }));
    await t.a.ask('Alarm at 7 tomorrow morning', t.hooks);
    expect((await t.a.ask('Set another one for 8', t.hooks)).text).toBe('Alarm set for tomorrow at 8:00 AM.');
  });

  it('keeps the answer to a question that came with an action', async () => {
    const t = await setup();
    const both = 'I have set an alarm for 5 am tomorrow and here is what is on your calendar: lunch with Priya at 1:00 PM.';
    t.model.says(call('set_alarm', { when: '5am tomorrow' }), call('list_events', { when: 'tomorrow' }), both);
    const r = await t.a.ask("Set an alarm for 5am tomorrow and tell me what's on my calendar", t.hooks);
    expect(r.text).toBe('Alarm set for tomorrow at 5:00 AM. Here is what is on your calendar: lunch with Priya at 1:00 PM.');
  });

  it('shows what was found when the model only reports the action', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: '5am tomorrow' }), call('list_events', { when: 'tomorrow' }), 'OK.');
    const r = await t.a.ask("Set an alarm for 5am tomorrow and tell me what's on my calendar", t.hooks);
    expect(r.text).toMatch(/^Alarm set for tomorrow at 5:00 AM\. [\s\S]*Lunch with Priya/);
  });

  it('says that an alarm does not repeat', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: 'every day at 7am' }));
    expect((await t.a.ask('Wake me every day at 7am', t.hooks)).text).toBe(
      "Alarm set for tomorrow at 7:00 AM. This is for one time only: I can't make it repeat yet.",
    );
  });

  it('does not say the same outcome twice', async () => {
    const t = await setup();
    t.model.says(call('set_torch', { on: true }), call('set_torch', { on: true }));
    const r = await t.a.ask('Torch on and quickly', t.hooks);
    expect(t.phone.done).toHaveLength(1);
    expect(r.text).toBe('The torch is on.');
  });

  it('shows what was found when the model has nothing to add', async () => {
    const t = await setup();
    t.model.says(call('find_contact', { name: 'Priya' }), '');
    const r = await t.a.ask("What's Priya's number?", t.hooks);
    expect(r.text).toContain('+1 555 0111');
  });
});

describe('before acting', () => {
  it('asks, and takes no for an answer', async () => {
    const t = await setup();
    const asked: string[] = [];
    t.model.says(call('set_alarm', { when: '7am' }));
    const r = await t.a.ask('Set an alarm for 7am', { ...t.hooks, confirm: async (l) => (asked.push(l), false) });
    expect(asked).toEqual(['Set alarm · tomorrow at 7:00 AM']);
    expect(t.phone.done).toEqual([]);
    expect(r.text).toBe("Okay, I won't.");
  });

  it('never acts when there is nobody to ask', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: '7am' }));
    await t.a.ask('Set an alarm for 7am', { onText: () => {} });
    expect(t.phone.done).toEqual([]);
  });

  it('asks for a time the user never gave, whatever the model made up', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: '7am' }), call('set_alarm', { when: '5:45 am' }));
    expect((await t.a.ask('Set an alarm', t.hooks)).text).toBe('What time should I set the alarm for?');
    expect(t.phone.done).toEqual([]);
    expect((await t.a.ask('5:45 am', t.hooks)).text).toBe('Alarm set for tomorrow at 5:45 AM.');
  });

  it('takes the next noon when the "today" was made up', async () => {
    const t = await setup();
    t.model.says(call('set_alarm', { when: 'today at noon' }), call('set_alarm', { when: 'today at noon' }));
    expect((await t.a.ask('I need an alarm for noon', t.hooks)).text).toBe('Alarm set for tomorrow at 12:00 PM.');
    expect((await t.a.ask('An alarm for noon today', t.hooks)).text).toMatch(/already passed/);
  });

  it('shows a draft instead of emailing an address nobody gave', async () => {
    const t = await setup();
    t.model.says(call('send_email', { to: 'boss@example.com', subject: 'Day off', body: 'May I have Friday off?' }));
    const r = await t.a.ask('Help me write an email asking for a day off', t.hooks);
    expect(r.text).toContain('May I have Friday off?');
    expect(r.text).toContain('Who should I send it to?');
    expect(t.phone.done).toEqual([]);
  });

  it('may use an address a lookup found', async () => {
    const t = await setup();
    t.model.says(
      call('find_contact', { name: 'Priya' }),
      call('send_email', { to: 'priya@example.com', subject: 'Hi', body: 'Hello' }),
      'Your email is ready.',
    );
    await t.a.ask('Find Priya and email her hello', t.hooks);
    expect(t.phone.done.map((d) => d.name)).toEqual(['find_contact', 'send_email']);
  });
});

describe('when things go wrong', () => {
  it('says what a tool said', async () => {
    const t = await setup();
    t.phone.device.set_torch = async () => {
      throw new Error("This phone has no torch.");
    };
    t.model.says(call('set_torch', { on: true }));
    const r = await t.a.ask('Torch on', t.hooks);
    expect(r.text).toBe('This phone has no torch.');
    expect(t.tools.at(-1)).toBe('Turn on the torch error');
  });

  it('does not go round in circles', async () => {
    const t = await setup();
    t.model.says(call('get_location'), call('get_location'), 'never said');
    const r = await t.a.ask('Where am I?', t.hooks);
    expect(t.phone.done).toHaveLength(1);
    expect(r.text).toContain('MG Road');
  });

  it('gives up after a few steps', async () => {
    const t = await setup();
    t.model.says(...[1, 2, 3, 4, 5, 6].map((n) => call('web_search', { query: `q${n}` })));
    const r = await t.a.ask('Search and search and search', t.hooks);
    expect(t.phone.done).toHaveLength(5);
    expect(r.text).toBeTruthy();
  });

  it('survives a tool that does not exist', async () => {
    const t = await setup();
    t.model.says(call('order_pizza'), "I can't order pizza.");
    expect((await t.a.ask('Order a pizza', t.hooks)).text).toBe("I can't order pizza.");
  });

  it('opens the chat again after the engine fails', async () => {
    const t = await setup();
    t.model.says(new Error('out of memory'), 'Hello again.');
    await expect(t.a.ask('Hi', t.hooks)).rejects.toThrow('out of memory');
    expect((await t.a.ask('Hi', t.hooks)).text).toBe('Hello again.');
    expect(t.model.ops()).toMatch(/^generate open generate/);
  });

  it('refuses a message that can never fit', async () => {
    const t = await setup();
    await expect(t.a.ask('word '.repeat(5000), t.hooks)).rejects.toThrow('too long');
  });
});

describe('pictures', () => {
  it('answers about a picture and remembers the answer', async () => {
    const t = await setup();
    const r = await t.a.look('What is this?', '/pic.jpg', t.hooks);
    expect(r.text).toBe('A cat on a sofa.');
    await idle(t.a);
    expect(t.model.ops()).toBe('append');
    expect(t.model.log[0]!.text).toContain('A cat on a sofa.');
  });
});

describe('stopping', () => {
  it('keeps what was said and reopens the chat', async () => {
    const t = await setup();
    t.model.says((_i, onText) => {
      onText('Once upon');
      t.a.stop();
      return 'Once upon';
    }, 'Fine.');
    const r = await t.a.ask('Tell me a story', t.hooks);
    expect(r).toMatchObject({ text: 'Once upon', stopped: true });
    await idle(t.a);
    expect(t.model.log.at(-1)!.text).toContain('Once upon');
    expect((await t.a.ask('Thanks', t.hooks)).text).toBe('Fine.');
  });

  it('works before the model has started', async () => {
    const t = await setup();
    const p = t.a.ask('Hi', t.hooks);
    t.a.stop();
    expect(await p).toMatchObject({ text: '', stopped: true });
    expect(t.model.ops()).not.toContain('generate');
  });
});

describe('conversations', () => {
  it('replays an old chat once, before it is typed into', async () => {
    const t = await setup();
    await t.a.openChat([
      { role: 'user', content: 'My name is Sam' },
      { role: 'assistant', content: 'Hi Sam!' },
    ]);
    expect(t.model.ops()).toBe('open');
    expect(t.model.log[0]!.text).toContain('My name is Sam');
    t.model.says('Sam.');
    await t.a.ask("What's my name?", t.hooks);
    expect(t.model.log[1]!.text).not.toContain('My name is Sam');
  });

  it('does not let an abandoned turn write into the chat that replaced it', async () => {
    const t = await setup();
    let release = () => {};
    t.model.says(async (_i, onText) => {
      await new Promise<void>((r) => (release = r));
      onText('late');
      return 'late';
    });
    const old = t.a.ask('A question', t.hooks);
    await new Promise((r) => setTimeout(r, 5));
    const opened = t.a.openChat([]);
    release();
    await Promise.all([old, opened]);
    await idle(t.a);
    expect(t.model.log.at(-1)!.op).toBe('open');
    expect(t.model.log.at(-1)!.text).not.toContain('late');
  });

  it('does not let a new message revive a turn that was stopped', async () => {
    const t = await setup();
    let release = () => {};
    t.phone.device.web_search = async () => {
      await new Promise<void>((r) => (release = r));
      return { result: 'news' };
    };
    t.model.says(call('web_search', { query: 'news' }), 'Hello.');
    const old = t.a.ask('Search the news', t.hooks);
    await new Promise((r) => setTimeout(r, 5));
    t.a.stop();
    const next = t.a.ask('Hi', t.hooks);
    release();
    expect(await old).toMatchObject({ text: '', stopped: true });
    expect((await next).text).toBe('Hello.');
  });

  it('makes room by letting go of the oldest turns', async () => {
    const t = await setup();
    for (let i = 0; i < 12; i++) {
      t.model.says(`${'fact '.repeat(200)}${i}`);
      await t.a.ask(`question ${i}`, t.hooks);
    }
    await idle(t.a);
    const last = t.model.log.filter((l) => l.op === 'open').at(-1)!.text;
    expect(last).not.toContain('question 0');
    expect(last.length / 4).toBeLessThan(1500);
  });

  it('reads the instructions again on a new day', async () => {
    let now = NOW;
    const t = await setup(() => now);
    t.model.says('Hi.', 'Hi.');
    await t.a.ask('Hi', t.hooks);
    now = new Date(2026, 11, 23, 8);
    await t.a.ask('Hi', t.hooks);
    expect(t.model.log.find((l) => l.op === 'preface')!.text).toContain('23 December');
  });

  it('answers a message sent while the model is still loading', async () => {
    const model = fakeModel();
    const a = new Assistant(model.native, fakePhone(() => NOW).device, () => NOW);
    const loading = a.load({ modelPath: 'm', cacheDir: 'c', contextTokens: 4096 }, { style: { maxTokens: 512 } });
    model.says('Hello.');
    expect((await a.ask('Hi', { onText: () => {} })).text).toBe('Hello.');
    await loading;
  });

  it('is ready after a second model replaces one that is still getting ready', async () => {
    const t = await setup();
    const opts = [{ cacheDir: 'c', contextTokens: 4096 }, { style: { maxTokens: 512 } }] as const;
    await Promise.all([
      t.a.load({ modelPath: 'one', ...opts[0] }, opts[1]),
      t.a.load({ modelPath: 'two', ...opts[0] }, opts[1]),
    ]);
    expect(t.model.ops()).toBe('load preface open load preface open');
  });

  it('takes on new settings once, when they change', async () => {
    const t = await setup();
    await t.a.refresh({ extra: 'Speak like a pirate.' });
    await t.a.refresh({ extra: 'Speak like a pirate.' });
    expect(t.model.ops()).toBe('preface open');
    expect(t.model.log[0]!.text).toContain('pirate');
  });
});
