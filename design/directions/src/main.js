import './styles.css';
import * as A from './dir-a.js';
import * as B from './dir-b.js';
import * as C from './dir-c.js';

import { home as v2home } from './v2/home.js';
const dirs = { a: A, b: B, c: C };
const p = new URLSearchParams(location.search);
const d = p.get('d');
const theme = p.get('theme') === 'dark' ? 'dark' : 'light';
const screen = p.get('s') || 'home';
document.documentElement.dataset.theme = theme;

if (p.get('v') === '2') {
  document.documentElement.classList.add('d-b');
  document.title = 'Spec v2 · ' + screen;
  document.getElementById('app').innerHTML = v2home();
} else if (!d || !dirs[d]) {
  document.documentElement.classList.add('d-c');
  const rows = Object.entries(dirs).map(([k, m]) => `<li class="py-2"><strong>${m.title}</strong>: ${['home', 'accounts', 'transactions'].map((s) => ['light', 'dark'].map((t) => `<a class="text-link underline mx-1" href="?d=${k}&s=${s}&theme=${t}">${s} (${t})</a>`).join('')).join(' · ')}</li>`).join('');
  document.getElementById('app').innerHTML = `<main class="p-8 max-w-4xl"><h1 class="text-2xl font-semibold mb-2">Ledger UI directions</h1><p class="text-muted-foreground mb-4">Static prototypes with invented demo data.</p><ul>${rows}</ul></main>`;
} else {
  document.documentElement.classList.add('d-' + d);
  document.title = dirs[d].title + ' · ' + screen;
  document.getElementById('app').innerHTML = dirs[d].render(screen);
}
