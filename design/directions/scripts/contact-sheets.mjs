// One contact sheet per direction: rows are screens, columns are 1440 light, 1440 dark, 390 light, 390 dark.
import sharp from 'sharp';

const shots = new URL('../shots/', import.meta.url).pathname;
const titles = { a: 'A · Ledger Desk (calm, dense, tables)', b: 'B · Bento (cards, big numerals)', c: 'C · Structured hybrid (recommended)' };
const screens = ['home', 'accounts', 'transactions'];
const W = 640, H = 400, PW = 185, GAP = 16, PAD = 24, LABEL = 30, HEAD = 56;
const cols = [['1440', 'light', W], ['1440', 'dark', W], ['390', 'light', PW], ['390', 'dark', PW]];
const width = PAD * 2 + W * 2 + PW * 2 + GAP * 3;
const height = PAD + HEAD + screens.length * (LABEL + H + GAP) + PAD - GAP;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const text = (t, size, weight = 600, fill = '#1b2b3a') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.round(size * 1.6)}"><text x="0" y="${size}" font-family="Inter, DejaVu Sans, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(t)}</text></svg>`);

for (const d of Object.keys(titles)) {
  const layers = [{ input: text(titles[d], 26), left: PAD, top: PAD }];
  let top = PAD + HEAD;
  for (const s of screens) {
    let left = PAD;
    for (const [w, t, cw] of cols) {
      layers.push({ input: text(`${s} · ${w} · ${t}`, 14, 500, '#4a5b6c'), left, top: top + 4 });
      const img = await sharp(`${shots}${d}-${s}-${w}-${t}.png`).resize({ width: cw, height: H, fit: 'cover', position: 'top' }).toBuffer();
      const frame = await sharp({ create: { width: cw + 2, height: H + 2, channels: 3, background: '#c9d3de' } }).png().toBuffer();
      layers.push({ input: frame, left: left - 1, top: top + LABEL - 1 }, { input: img, left, top: top + LABEL });
      left += cw + GAP;
    }
    top += LABEL + H + GAP;
  }
  await sharp({ create: { width, height, channels: 3, background: '#f3f5f8' } }).composite(layers).webp({ quality: 82 }).toFile(`${shots}sheet-${d}.webp`);
  console.log('sheet-' + d + '.webp', width + 'x' + height);
}
