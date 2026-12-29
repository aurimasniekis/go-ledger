# Merchants and organisation

## Merchants

A merchant is a display name with the alias names that transactions are matched by, so one payee can be one record however a bank spells it. Merchants appear when you confirm or correct the merchant of a transaction, or add one yourself. Nothing is merged automatically: two spellings stay two merchants until you merge them, and the merge preview says what moves and that it cannot be undone in place. Merchant identity is presentation only; it never changes an amount or a payment status.

<Shot name="merchants" alt="The merchants screen: a table of shops, each with its logo, category and number of transactions" caption="Merchants with their logos and categories" />

Your merchant assignments are your decisions, kept apart from the bank's own text. Merchants are administrator-only (they need the merchants grants).

### Company logos

A merchant with a **website** can show its company's logo. Set the website on the merchant's page, and turn company logos on under **Settings › Merchants and logos** with the secret key of your own [logo.dev](https://logo.dev) account; they are off until you do. Ledger's server asks for the logo and keeps it, so your browser never contacts logo.dev. It sends the website and your key, nothing else. **Get the logo again** fetches a new one and **Take the logo away** goes back to the category's icon. **Where names and logos come from**, on the Merchants page, says what each source is sent.

## Organisation

**Categories** (one per item, at most two levels) and **labels** (any number) describe transactions, commitments and bank accounts. **Buckets** group commitments and bank accounts; a bucket holds no money and allocates none, and choosing one narrows the [outlook](/guide/outlook) to that slice. Assign them with **Organise** where the item is shown. A category you set on a payment can teach Ledger a [rule](/guide/assistant#rules) for later ones.

Every category and label has a **colour** and may have an **icon**, so a payment can be recognised at a glance. Edit one to choose among twelve colours, search the open icon sets of [Iconify](https://iconify.design), or press **Surprise me** for both. Each colour has a shade for the light and the dark theme that keeps the words easy to read. Your browser fetches the icons from Iconify by name; an administrator can turn that off under **Settings › Merchants and logos**. Without them, or without a connection, a letter stands in and everything else works.

Archiving keeps a definition and everything assigned to it and only stops new use; deleting is for one nothing uses.

<Shot name="organisation" alt="The organisation screen: categories in their groups, each with its colour, icon and how often it is used" caption="Categories in their groups, with colours and icons" />
