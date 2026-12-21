// Turns a scratch copy of web/ into the S10 mock app: node install.mjs <scratch web dir>. Never run it on the real web/.
import { cpSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const web = resolve(process.argv[2] ?? '')
if (!process.argv[2] || web === resolve(here, '../../../../web')) throw new Error('give a scratch copy of web/, not web/ itself')
for (const f of ['ui.tsx', 'settings-data.ts', 'a.tsx', 'b.tsx', 'c.tsx']) if (existsSync(join(here, f))) cpSync(join(here, f), join(web, 'src/s10', f))
cpSync(join(here, 'main.tsx'), join(web, 'src/main.tsx'))

const patch = (file, pairs) => {
  let s = readFileSync(join(web, file), 'utf8')
  for (const [a, b] of pairs) {
    if (s.includes(b)) continue
    if (!s.includes(a)) throw new Error(file + ': not found: ' + a)
    s = s.replace(a, () => b)
  }
  writeFileSync(join(web, file), s)
}
const PAGES = {
  a: { SettingsIndexPage: 'SettingsIndex', DeploymentSettingsPage: 'Deployment', SettingsGroupPage: 'GroupPage', PurposesSettingsPage: 'Purposes' },
  b: { DecisionSettingsPage: 'DecisionSettings', BankApplicationsPage: 'BankApplications', RatesPage: 'Rates' },
  c: { UsersPage: 'UsersPage', RolesPage: 'RolesPage', AdminTokensPage: 'AllTokens', MyTokensPage: 'MyTokens', SecurityPage: 'Security', SessionsPage: 'Sessions' },
}
let r = readFileSync(join(web, 'src/router.tsx'), 'utf8')
if (!r.includes("@/s10/")) {
  for (const [file, map] of Object.entries(PAGES)) {
    if (!existsSync(join(here, file + '.tsx'))) continue
    for (const [real, mock] of Object.entries(map)) {
      r = r.replace(new RegExp('^import \\{([^}]*\\b' + real + '\\b[^}]*)\\} from [^\\n]*\\n', 'm'), (line, names) => {
        const rest = names.split(',').map((n) => n.trim()).filter((n) => n && n !== real)
        return rest.length ? line.replace(names, ' ' + rest.join(', ') + ' ') : ''
      })
      r = "import { " + mock + " as " + real + " } from '@/s10/" + file + "'\n" + r
    }
  }
  r = r.replace('<SettingsGroupPage name={settingsGroupRoute.useParams().group} />', '<SettingsGroupPage key={settingsGroupRoute.useParams().group} />')
  writeFileSync(join(web, 'src/router.tsx'), r)
}
// The two navigation changes the build makes too: Decision settings is a page of the row, and it is the only current one there.
patch('src/components/shell/nav-model.ts', [["{ to: '/rates', label: 'Exchange rates', visible: can('rates:read') },\n", "{ to: '/rates', label: 'Exchange rates', visible: can('rates:read') },\n      { to: '/settings/decisions', label: 'Decision settings', visible: can('integrations:read') },\n"]])
patch('src/components/shell/navigation.tsx', [
  ["return to === '/admin/settings' && p === '/settings/decisions'", 'return false // one current page'],
  // The router's Link adds its own aria-current on a prefix match, so Purposes had two current pages for a screen reader.
  ["search={(p.search ?? {}) as never}\n                aria-current", "search={(p.search ?? {}) as never}\n                activeOptions={{ exact: true }}\n                aria-current"],
])
