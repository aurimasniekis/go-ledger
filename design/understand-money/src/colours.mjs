// The twelve colours a category or a label can have. Each is a set of three per theme: ink (words and icon on the tint,
// 4.5:1), tint (chip and tile background) and fill (chart marks, 3:1 on a card). Made in OKLCH, written as sRGB hex.
export const HUES = { red: 25, orange: 52, amber: 80, lime: 118, green: 150, teal: 182, cyan: 218, blue: 255, indigo: 277, violet: 303, pink: 350, slate: 257 }
const toRgb = (L, C, h) => {
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
}
export function hex(L, C, h) {
  let c = C, rgb = toRgb(L, c, h)
  while (rgb.some((v) => v < -0.0005 || v > 1.0005) && c > 0) rgb = toRgb(L, (c -= 0.004), h)
  return '#' + rgb.map((v) => { v = Math.min(1, Math.max(0, v)); v = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055; return Math.round(v * 255).toString(16).padStart(2, '0') }).join('')
}
// Fills step in lightness between neighbours, so that two of them differ for a reader who does not see the hue.
const FILL = { red: 0.55, orange: 0.64, amber: 0.62, lime: 0.6, green: 0.56, teal: 0.63, cyan: 0.56, blue: 0.55, indigo: 0.5, violet: 0.56, pink: 0.62, slate: 0.56 }
const DARK = { red: 0.63, orange: 0.735, amber: 0.735, lime: 0.7, green: 0.68, teal: 0.72, cyan: 0.66, blue: 0.67, indigo: 0.59, violet: 0.65, pink: 0.65, slate: 0.62 }
export const palette = Object.fromEntries(Object.entries(HUES).map(([n, h]) => {
  const grey = n === 'slate', k = grey ? 0.22 : 1, f = FILL[n]
  return [n, { light: [hex(0.44, 0.13 * k, h), hex(0.95, grey ? 0.01 : 0.035, h), hex(f, 0.15 * k, h)], dark: [hex(0.84, 0.1 * k, h), hex(0.31, grey ? 0.025 : 0.055, h), hex(DARK[n], 0.135 * k, h)] }]
}))
const vars = (p) => '{--c:' + p[0] + ';--cb:' + p[1] + ';--cf:' + p[2] + '}'
export const css = Object.entries(palette).map(([n, p]) => '.c-' + n + vars(p.light) + "\n:root[data-theme='dark'] .c-" + n + vars(p.dark)).join('\n')
