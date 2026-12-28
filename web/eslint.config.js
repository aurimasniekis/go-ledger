import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

// outline-none sets the outline style that outline-2 reads, so together they draw no ring at all. Both in one string, or
// both among the strings of one cn() or cva() call.
const NO_OUTLINE = '/(^|[\\s:])outline-(none|hidden)(\\s|$)/'
const RING = '/focus-visible:(\\S*:)?-?outline-[0-9]/'
const CLASS_CALL = 'CallExpression[callee.name=/^(cn|cva)$/]'
const outlineClash = [
  `Literal[value=${NO_OUTLINE}][value=${RING}]`,
  `TemplateLiteral:has(TemplateElement[value.raw=${NO_OUTLINE}]):has(TemplateElement[value.raw=${RING}])`,
  `${CLASS_CALL}:has(Literal[value=${NO_OUTLINE}]):has(Literal[value=${RING}])`,
].map((selector) => ({ selector, message: 'outline-none cancels the focus-visible outline: drop outline-none.' }))

// Inside a form a button without a type submits it: say which one it is. A form that a component renders around its
// children (the form prop of Sheet) is out of this rule's sight.
const untypedInForm = {
  selector: "JSXElement[openingElement.name.name='form'] JSXOpeningElement[name.name=/^(Button|button)$/]:not(:has(> JSXAttribute[name.name=/^(type|asChild)$/]))",
  message: 'A button inside a form needs a type: "button", or "submit" when it sends the form.',
}

export default tseslint.config(
  { ignores: ['node_modules', 'public', '../internal/web/dist', 'playwright-report', 'test-results'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    // Colours come from the semantic tokens in src/index.css only (F8, docs/design-system.md).
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/#[0-9a-fA-F]{3,8}\\b|\\b(rgb|rgba|hsl|hsla|oklch|oklab|hwb)\\(/]',
          message: 'No one-off colours: use a semantic token (see docs/design-system.md).',
        },
        {
          selector:
            'Literal[value=/\\b(bg|text|border|ring|outline|fill|stroke|from|to|via|divide|shadow|decoration|caret|accent)-((slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}|white|black)\\b/]',
          message: 'Tailwind default-palette colours are not part of the theme: use a semantic token.',
        },
        {
          selector: 'TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}\\b|\\b(rgb|rgba|hsl|hsla|oklch|oklab|hwb)\\(/]',
          message: 'No one-off colours: use a semantic token (see docs/design-system.md).',
        },
        ...outlineClash,
        untypedInForm,
      ],
    },
  },
  { files: ['*.config.{js,ts}', 'e2e/**', 'scripts/**'], languageOptions: { globals: { ...globals.node } } },
)
