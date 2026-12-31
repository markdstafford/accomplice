import { deriveTheme } from './derive.ts';
import type { Palette } from './derive.ts';

export const schemes = ['light', 'dark'] as const;
export type Scheme = (typeof schemes)[number];
export const accentNames = [
  'rosewater',
  'flamingo',
  'pink',
  'mauve',
  'red',
  'maroon',
  'peach',
  'yellow',
  'green',
  'teal',
  'sky',
  'sapphire',
  'blue',
  'lavender',
] as const;
export type Accent = (typeof accentNames)[number];

/** Timeline hue order: neighbors are far apart, and the last is the spare. */
export const avatarHueOrder = [
  'blue',
  'flamingo',
  'teal',
  'peach',
  'lavender',
  'green',
  'pink',
  'sky',
  'yellow',
  'mauve',
  'maroon',
  'sapphire',
  'rosewater',
  'red',
] as const satisfies readonly Accent[];

const hues: Record<Scheme, Record<Accent, string>> = {
  light: {
    rosewater: '#dc8a78',
    flamingo: '#dd7878',
    pink: '#ea76cb',
    mauve: '#8839ef',
    red: '#d20f39',
    maroon: '#e64553',
    peach: '#fe640b',
    yellow: '#df8e1d',
    green: '#40a02b',
    teal: '#179299',
    sky: '#04a5e5',
    sapphire: '#209fb5',
    blue: '#1e66f5',
    lavender: '#7287fd',
  },
  dark: {
    rosewater: '#f4dbd6',
    flamingo: '#f0c6c6',
    pink: '#f5bde6',
    mauve: '#c6a0f6',
    red: '#ed8796',
    maroon: '#ee99a0',
    peach: '#f5a97f',
    yellow: '#eed49f',
    green: '#a6da95',
    teal: '#8bd5ca',
    sky: '#91d7e3',
    sapphire: '#7dc4e4',
    blue: '#8aadf4',
    lavender: '#b7bdf8',
  },
};

/** An accent on the app icon, whose background is dark in both themes. */
export const appIconHue = (accent: Accent) => hues.dark[accent];

const palettes: Record<Scheme, Omit<Palette, 'accent'>> = {
  light: {
    page: '#eff1f5',
    sunken: '#e6e9ef',
    deep: '#dce0e8',
    text: '#4c4f69',
    muted: '#5c5f77',
    mutedTones: ['#6c6f85'],
    border: '#ccd0da',
    borderStrong: '#bcc0cc',
    ok: hues.light.green,
    warn: hues.light.yellow,
    danger: hues.light.red,
  },
  dark: {
    page: '#24273a',
    sunken: '#1e2030',
    deep: '#181926',
    overlayTones: ['#363a4f', '#494d64'],
    text: '#cad3f5',
    muted: '#a5adcb',
    border: '#363a4f',
    borderStrong: '#494d64',
    ok: hues.dark.green,
    warn: hues.dark.yellow,
    danger: hues.dark.red,
  },
};

export function shippedTheme(scheme: Scheme, accent: Accent = 'mauve') {
  try {
    return deriveTheme({
      ...palettes[scheme],
      accent: hues[scheme][accent],
      avatarHues: avatarHueOrder.map((name) => hues[scheme][name]),
    });
  } catch (cause) {
    throw new Error(
      `Invalid ${scheme === 'light' ? 'Latte' : 'Macchiato'} theme (${accent})`,
      { cause },
    );
  }
}
