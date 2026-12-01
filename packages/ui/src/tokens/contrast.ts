/** Opaque quantized sRGB; palette input must be a six-digit hex color. */
export type Color = `#${string}`;
type Channels = [number, number, number];
const black: Color = '#000000';
const white: Color = '#ffffff';

export function parseColor(value: unknown, role: string): Color {
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) {
    throw new TypeError(`Expected an opaque six-digit sRGB color for ${role}`);
  }
  return value.toLowerCase() as Color;
}

const bytes = (color: Color): Channels => [
  parseInt(color.slice(1, 3), 16),
  parseInt(color.slice(3, 5), 16),
  parseInt(color.slice(5, 7), 16),
];
const hex = (channels: readonly number[]): Color =>
  `#${channels
    .map((value) =>
      Math.round(Math.max(0, Math.min(255, value)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const linearize = (channel: number) => {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const encode = (channel: number) =>
  255 *
  (channel <= 0.0031308
    ? 12.92 * channel
    : 1.055 * channel ** (1 / 2.4) - 0.055);
export function luminance(color: Color) {
  const [r, g, b] = bytes(color).map(linearize) as Channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const luminanceRatio = (x: number, y: number) =>
  (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
export const ratio = (a: Color, b: Color) =>
  luminanceRatio(luminance(a), luminance(b));

/** Composite in sRGB and emit the resulting opaque tint. */
export const blend = (base: Color, overlay: Color, alpha: number): Color => {
  const fg = bytes(overlay);
  return hex(
    bytes(base).map((channel, i) => channel * (1 - alpha) + fg[i]! * alpha),
  );
};

function toLab(color: Color): Channels {
  const [r, g, b] = bytes(color).map(linearize) as Channels;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromLab(lightness: number, a: number, b: number): Channels {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function atLightness(lightness: number, a: number, b: number): Color {
  if (lightness <= 0) return black;
  if (lightness >= 1) return white;
  const inGamut = (rgb: Channels) =>
    rgb.every((c) => c >= -1e-8 && c <= 1 + 1e-8);
  let rgb = fromLab(lightness, a, b);
  if (!inGamut(rgb)) {
    // Scaling both axes equally preserves hue as chroma decreases.
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 16; i++) {
      const c = (lo + hi) / 2;
      if (inGamut(fromLab(lightness, a * c, b * c))) lo = c;
      else hi = c;
    }
    rgb = fromLab(lightness, a * lo, b * lo);
  }
  return hex(rgb.map(encode));
}

export function matcher(surfaces: readonly Color[], minimum: number) {
  const backgrounds = surfaces.map(luminance);
  return (color: Color) => {
    const l = luminance(color);
    return backgrounds.every((bg) => luminanceRatio(l, bg) >= minimum);
  };
}

export function nearestPassing(
  source: Color,
  passes: (color: Color) => boolean,
): Color | undefined {
  if (passes(source)) return source;
  const [original, a, b] = toLab(source);
  const search = (end: number) => {
    // Mixed surfaces can produce disjoint passing intervals. Scan outward and
    // refine only the first sampled fail/pass bracket in each direction.
    let last = 0;
    for (let i = 1; i <= 512; i++) {
      const fraction = i / 512;
      const at = (f: number) =>
        atLightness(f === 1 ? end : original + (end - original) * f, a, b);
      if (!passes(at(fraction))) {
        last = fraction;
        continue;
      }
      let low = last;
      let high = fraction;
      for (let j = 0; j < 12; j++) {
        const mid = (low + high) / 2;
        if (passes(at(mid))) high = mid;
        else low = mid;
      }
      return { color: at(high), distance: Math.abs(end - original) * high };
    }
  };
  const darker = search(0);
  const lighter = search(1);
  return darker && (!lighter || darker.distance <= lighter.distance)
    ? darker.color
    : lighter?.color;
}

/** Keep tone order, with a distinct quantized step for each distinct luminance. */
export function normalizeSurfaces<T extends Record<string, Color>>(
  surfaces: T,
  page: Color,
): T {
  const dark = ratio(white, page) > ratio(black, page);
  const gray = Array.from({ length: 256 }, (_, step) =>
    hex([step, step, step]),
  );
  const band = gray.filter((color) =>
    dark ? luminance(color) <= 0.15 : luminance(color) >= 0.25,
  );
  const tones = [...new Set(Object.values(surfaces).map(luminance))].sort(
    (a, b) => a - b,
  );
  const pageL = luminance(page);
  const below = band.filter((color) => luminance(color) < pageL);
  const above = band.filter((color) => luminance(color) > pageL);
  const rank = tones.indexOf(pageL);
  const preserve =
    (dark ? pageL <= 0.15 : pageL >= 0.25) &&
    below.length >= rank &&
    above.length >= tones.length - rank - 1;
  const take = (colors: Color[], index: number, count: number) =>
    colors[Math.floor(((index + 0.5) * colors.length) / count)]!;
  const mapped = tones.map((_, i) => {
    if (!preserve) return take(band, i, tones.length);
    if (i === rank) return page;
    return i < rank
      ? take(below, i, rank)
      : take(above, i - rank - 1, tones.length - rank - 1);
  });
  return Object.fromEntries(
    Object.entries(surfaces).map(([role, color]) => [
      role,
      mapped[tones.indexOf(luminance(color))]!,
    ]),
  ) as T;
}
