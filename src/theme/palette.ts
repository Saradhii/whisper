// The two palettes. Every colour in the app comes from here: no component
// carries a literal hex, so retuning the look is a change in one file.
//
// The light one is the website's (whisper.saradhi.dev/design, styles/tokens.css
// in its repo), value for value. The dark one is the website's "night" surface,
// with the steps it lacks filled in.
//
// What the colours mean:
//   ink     words, icons, and the buttons that commit to something. White on
//           the orange is only 3:1, so an orange button could not be read.
//   orange  "this is happening now": the flower at work, a download, the model
//           in use, the voice. For orange words use `deep`.
//   green   done, allowed, ready.
//   danger  something failed or will be deleted. The website has no such thing;
//           here it is needed.
// Anything that fits none of these is a flaw in the design, not a reason for
// another hue. The two drawings of light have shades of their own, next to
// their shaders: src/splash/dawn.ts and src/ui/glow.ts.

export type Colors = {
  /** The page. */
  bg: string;
  /** Lies on the page: cards, the message box. */
  sheet: string;
  /** A recess in either: quiet buttons, code, the track of a control. */
  well: string;
  /** What the user said. */
  bubble: string;

  /** Hairlines, and a firmer one for edges that mean something. */
  line: string;
  lineStrong: string;

  /** Text, in three steps. All of them can be read on bg, sheet and well. */
  ink: string;
  ink2: string;
  ink3: string;
  /** For marks, never for words. */
  ink4: string;

  orange: string;
  /** Orange for words and small icons. */
  deep: string;
  /** Orange as a ground, under `deep`. */
  soft: string;
  /** The large flower of voice mode, from top to bottom. */
  petals: [string, string];
  green: string;
  danger: string;

  /** The buttons that commit, and what is written on them. */
  button: string;
  onButton: string;
  /** The empty part of a progress bar. */
  track: string;
  /** The part of a segmented control that lies on its track. */
  thumb: string;
  /** The knob of a switch. Light in both themes, or it reads as a hole. */
  knob: string;

  /** Over the app, behind the menu. */
  scrim: string;
  /** For things that float a little (pills, thumbs) and a lot (the message box). */
  lift: string;
  float: string;
};

export const lightColors: Colors = {
  bg: '#f7f6f2',
  sheet: '#ffffff',
  well: '#efede6',
  bubble: '#efede6',

  line: '#e4e1da',
  lineStrong: '#d2cdc2',

  ink: '#26201a',
  ink2: '#57514a',
  ink3: '#6f685f',
  ink4: '#b9b3a8',

  orange: '#f2670d',
  deep: '#b34700',
  soft: '#fde8d6',
  petals: ['#f8944d', '#f2670d'],
  green: '#2a7549',
  danger: '#b3261e',

  button: '#26201a',
  onButton: '#ffffff',
  track: '#e4e1da',
  thumb: '#ffffff',
  knob: '#ffffff',

  scrim: 'rgba(38,32,26,0.32)',
  lift: '0 1px 2px #3c28140f, 0 4px 12px -4px #3c28141f',
  float: '0 1px 2px #3c230f14, 0 24px 48px -20px #5a2d0a59',
};

export const darkColors: Colors = {
  bg: '#1e1914',
  sheet: '#29231d',
  well: '#17130f',
  bubble: '#2f2820',

  line: '#3a322a',
  lineStrong: '#51473c',

  ink: '#f5eee4',
  ink2: '#b3a797',
  ink3: '#9c9080',
  ink4: '#665b4f',

  orange: '#ff9a52',
  deep: '#ffad70',
  soft: '#432a18',
  petals: ['#ffc48f', '#ff8a3a'],
  green: '#86cfa0',
  danger: '#ff8d80',

  button: '#f5eee4',
  onButton: '#26201a',
  track: '#3a322a',
  thumb: '#3a322a',
  knob: '#f5eee4',

  scrim: 'rgba(0,0,0,0.55)',
  lift: '0 1px 2px #0000002e, 0 4px 12px -4px #0000005c',
  float: '0 1px 2px #00000024, 0 24px 48px -20px #00000099',
};
