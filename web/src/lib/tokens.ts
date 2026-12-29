// Token catalogue for the /design page and the contrast tests' coverage check.
// Swatch classes are written out in full so Tailwind sees them.
export interface TokenInfo {
  name: string
  swatch: string
  note: string
}
export const TOKEN_GROUPS: { id: string; title: string; tokens: TokenInfo[] }[] = [
  {
    id: 'surfaces',
    title: 'Surfaces and text',
    tokens: [
      { name: 'background', swatch: 'bg-background', note: 'Page background' },
      { name: 'surface', swatch: 'bg-surface', note: 'Panels and cards' },
      { name: 'surface-raised', swatch: 'bg-surface-raised', note: 'Popovers, raised panels' },
      { name: 'muted', swatch: 'bg-muted', note: 'Subtle fills' },
      { name: 'skeleton', swatch: 'bg-skeleton', note: 'Loading blocks, seen on every surface' },
      { name: 'foreground', swatch: 'bg-foreground', note: 'Body text' },
      { name: 'muted-foreground', swatch: 'bg-muted-foreground', note: 'Secondary text' },
      { name: 'scrim', swatch: 'bg-scrim', note: 'Backdrop of dialogs and sheets, at 40 to 50 %' },
    ],
  },
  {
    id: 'borders',
    title: 'Borders and focus',
    tokens: [
      { name: 'border', swatch: 'bg-border', note: 'Decorative dividers (not a control boundary)' },
      { name: 'border-control', swatch: 'bg-border-control', note: 'Form-control boundaries, at least 3:1' },
      { name: 'ring', swatch: 'bg-ring', note: 'Focus indicator, at least 3:1' },
    ],
  },
  {
    id: 'accents',
    title: 'Accents',
    tokens: [
      { name: 'primary', swatch: 'bg-primary', note: 'Primary actions, active navigation (navy; periwinkle in dark)' },
      { name: 'link', swatch: 'bg-link', note: 'Text links such as "View all"' },
      { name: 'accent-teal', swatch: 'bg-accent-teal', note: 'Teal' },
      { name: 'accent-cyan', swatch: 'bg-accent-cyan', note: 'Cyan' },
      { name: 'accent-violet', swatch: 'bg-accent-violet', note: 'Violet' },
      { name: 'accent-warm', swatch: 'bg-accent-warm', note: 'Warm' },
    ],
  },
  {
    id: 'navigation',
    title: 'Navigation',
    tokens: [
      { name: 'sidebar', swatch: 'bg-sidebar', note: 'Icon rail and tab bar surface' },
      { name: 'sidebar-active', swatch: 'bg-sidebar-active', note: 'Active rail item fill' },
      { name: 'sidebar-active-foreground', swatch: 'bg-sidebar-active-foreground', note: 'Label and icon on the active rail item' },
    ],
  },
  {
    id: 'charts',
    title: 'Charts and provenance',
    tokens: [
      { name: 'chart-1', swatch: 'bg-chart-1', note: 'Main series and the upcoming part of a split, at least 3:1' },
      { name: 'chart-2', swatch: 'bg-chart-2', note: 'Second series, at least 3:1' },
      { name: 'chart-track', swatch: 'bg-chart-track', note: 'Empty track behind bars (decorative)' },
      { name: 'manual', swatch: 'bg-manual', note: 'Changed or recorded by you (pen, hand); pair with an icon and words' },
    ],
  },
  {
    id: 'status',
    title: 'Status',
    tokens: [
      { name: 'status-paid', swatch: 'bg-status-paid', note: 'Text and icon colour; pair with a label' },
      { name: 'status-upcoming', swatch: 'bg-status-upcoming', note: 'Text and icon colour; pair with a label' },
      { name: 'status-overdue', swatch: 'bg-status-overdue', note: 'Text and icon colour; pair with a label' },
      { name: 'status-deferred', swatch: 'bg-status-deferred', note: 'Text and icon colour; pair with a label' },
      { name: 'status-stale', swatch: 'bg-status-stale', note: 'Text and icon colour; pair with a label' },
      { name: 'status-error', swatch: 'bg-status-error', note: 'Text and icon colour; pair with a label' },
      { name: 'status-strong-foreground', swatch: 'bg-status-strong-foreground', note: 'Label on the solid fill of strong badges (overdue, error)' },
    ],
  },
  {
    id: 'tones',
    title: 'Colours of categories and labels',
    tokens: [
      { name: 'tone-slate', swatch: 'bg-tone-slate', note: 'Ink of slate, on its tint and on cards; always with the name' },
      { name: 'tone-slate-fill', swatch: 'bg-tone-slate-fill', note: 'Chart marks in slate, at least 3:1' },
      { name: 'tone-red', swatch: 'bg-tone-red', note: 'Ink of red, on its tint and on cards; always with the name' },
      { name: 'tone-red-fill', swatch: 'bg-tone-red-fill', note: 'Chart marks in red, at least 3:1' },
      { name: 'tone-orange', swatch: 'bg-tone-orange', note: 'Ink of orange, on its tint and on cards; always with the name' },
      { name: 'tone-orange-fill', swatch: 'bg-tone-orange-fill', note: 'Chart marks in orange, at least 3:1' },
      { name: 'tone-amber', swatch: 'bg-tone-amber', note: 'Ink of amber, on its tint and on cards; always with the name' },
      { name: 'tone-amber-fill', swatch: 'bg-tone-amber-fill', note: 'Chart marks in amber, at least 3:1' },
      { name: 'tone-lime', swatch: 'bg-tone-lime', note: 'Ink of lime, on its tint and on cards; always with the name' },
      { name: 'tone-lime-fill', swatch: 'bg-tone-lime-fill', note: 'Chart marks in lime, at least 3:1' },
      { name: 'tone-green', swatch: 'bg-tone-green', note: 'Ink of green, on its tint and on cards; always with the name' },
      { name: 'tone-green-fill', swatch: 'bg-tone-green-fill', note: 'Chart marks in green, at least 3:1' },
      { name: 'tone-teal', swatch: 'bg-tone-teal', note: 'Ink of teal, on its tint and on cards; always with the name' },
      { name: 'tone-teal-fill', swatch: 'bg-tone-teal-fill', note: 'Chart marks in teal, at least 3:1' },
      { name: 'tone-cyan', swatch: 'bg-tone-cyan', note: 'Ink of cyan, on its tint and on cards; always with the name' },
      { name: 'tone-cyan-fill', swatch: 'bg-tone-cyan-fill', note: 'Chart marks in cyan, at least 3:1' },
      { name: 'tone-blue', swatch: 'bg-tone-blue', note: 'Ink of blue, on its tint and on cards; always with the name' },
      { name: 'tone-blue-fill', swatch: 'bg-tone-blue-fill', note: 'Chart marks in blue, at least 3:1' },
      { name: 'tone-indigo', swatch: 'bg-tone-indigo', note: 'Ink of indigo, on its tint and on cards; always with the name' },
      { name: 'tone-indigo-fill', swatch: 'bg-tone-indigo-fill', note: 'Chart marks in indigo, at least 3:1' },
      { name: 'tone-violet', swatch: 'bg-tone-violet', note: 'Ink of violet, on its tint and on cards; always with the name' },
      { name: 'tone-violet-fill', swatch: 'bg-tone-violet-fill', note: 'Chart marks in violet, at least 3:1' },
      { name: 'tone-pink', swatch: 'bg-tone-pink', note: 'Ink of pink, on its tint and on cards; always with the name' },
      { name: 'tone-pink-fill', swatch: 'bg-tone-pink-fill', note: 'Chart marks in pink, at least 3:1' },
    ],
  },
  {
    id: 'warning',
    title: 'Warning (caution, not a status)',
    tokens: [
      { name: 'warning', swatch: 'bg-warning', note: 'Ink and border of a caution note (security, root token); pair with the icon and a label' },
      { name: 'warning-bg', swatch: 'bg-warning-bg', note: 'Tint behind a caution note' },
    ],
  },
]
