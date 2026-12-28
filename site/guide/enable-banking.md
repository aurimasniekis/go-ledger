# Connect a bank (Enable Banking)

Ledger reads accounts, balances and transactions through [Enable Banking](https://enablebanking.com/). You register your own Enable Banking application; Ledger never collects your bank credentials, and the application's private key is the only secret it needs.

## The two modes

Ledger has two access modes. They are **Ledger's names**: Enable Banking's documentation describes the same things as a production application's activation state (restricted or unrestricted). Neither mode is the sandbox.

| Ledger mode | Enable Banking term | Accounts a connection can reach | Who it is for |
| --- | --- | --- | --- |
| `app` | Production, **unrestricted** | Every account the bank user authorises | Use beyond your own accounts. Needs a signed contract, KYB and review by Enable Banking. |
| `developer` | Production, **restricted** | **Only** accounts linked to the application in the Enable Banking Control Panel. Unlinked accounts are dropped without an error. | Your own accounts, individual non-commercial use. |
| (not a mode) | Sandbox | Simulated banks | Tests and fixtures only. |

Both modes can be configured at once, one application each. Every connection records the application it was made with, so its mode is known, and is refreshed with that application's key.

## Set up the Enable Banking side

These steps happen in the Enable Banking Control Panel; Ledger cannot do them.

1. Create an Enable Banking account.
2. Register an application per mode, with environment `Production` for both. Add your Ledger instance's redirect URL, `https://<your host>/connections/callback`, and note the application id (a UUID).
3. Create the application's RSA key (2048 bits or more). Keep the private key in a file only you can read; Ledger accepts PKCS#8 and PKCS#1 PEM.
4. **Developer mode:** link your accounts in the Control Panel and confirm the link at your bank. Linking alone does not authorise API access; each connection still goes through consent.
5. **App mode:** complete Enable Banking's production approval.

## Configure Ledger

```yaml
banking:
  # Where the bank sends you back after consent. Required: while it is empty, connecting a bank is switched off.
  redirect_url: "https://<your host>/connections/callback"
  enable_banking:
    app:                    # unrestricted production (app mode)
      enabled: true
      app_id: "00000000-0000-4000-8000-000000000000"   # placeholder: your application id
      environment: "production"
      private_key_file: "/run/secrets/enablebanking-app.pem"
    developer:              # restricted production (developer mode)
      enabled: true
      app_id: "00000000-0000-4000-8000-000000000001"   # placeholder
      environment: "production"
      private_key_file: "/run/secrets/enablebanking-developer.pem"
```

`banking.redirect_url` must equal the redirect URL you registered in the Control Panel; it is also a runtime setting (Settings screen and API). Use the `PRIVATE_KEY_FILE` form; never put the PEM in the YAML file or a flag. `ledger config check` validates the setup without any network call. Applications can also be added at runtime through the API and the Bank applications screen, with the key sealed in the database.

## Then connect

Under **Bank connections** choose **Connect a bank**, pick the country, choose **Find banks**, pick your bank, and continue to your bank to authorise. Back in Ledger, the page says how far it got; choose **Fetch accounts** to import straight away.

<Shot name="connections" alt="The bank connections screen with one connected bank, its mode, consent validity and freshness" caption="A connected bank (simulated, invented data)" />

The screen first says whether your bank data is current and whether a bank needs you. Each bank then shows when Ledger last fetched it, the bank's own date for the figures, and when your access ends.

To remove a bank with everything stored from it, disconnect it, then choose **Delete bank and data…** in its ⋯ menu under **Not connected**. The panel first says what is deleted, what changes and what stays. **It cannot be undone in Ledger.** Paid commitments stay paid. Ledger writes a backup of the whole database first, and that file still holds the bank's data until someone deletes it on Ledger's host.

When the bank application is turned off, removed or not working, Ledger cannot end the access at your bank. If the access may still be open after you disconnect, the screen says so, with its end date when Ledger knows it. The same can happen when you renew access and Ledger cannot end the earlier one: the screen then says so, without a date, and you end the earlier access and keep the one you just approved. To end access, look in your online bank for the list of services that may read your accounts. If your bank has no such list, use Enable Banking’s page: [enablebanking.com/data-sharing-consents](https://enablebanking.com/data-sharing-consents)

## What to expect from banks

- **Consent expires.** The bank sets the lifetime (often up to 180 days). Ledger reports a connection that needs reconnecting and keeps the last good data, labelled with its age.
- **History depth varies.** Full history is usually available only shortly after authorisation, so run the first import right after connecting.
- **Pending is not paid.** Pending transactions can change or vanish. They never confirm a match on their own.
- **Background fetches are limited** by many banks. Ledger stays within a daily budget and waits out rate limits.
- **Re-authorising changes account identifiers.** Ledger matches accounts by the provider's stable identification hash, so history is not duplicated.

::: warning Not checked against a live bank
Everything here follows Enable Banking's public documentation and offline fixtures. No live bank or Enable Banking account has been used to verify it, and the Terms of Service restrictions on developer mode were not read. See the [full page](https://github.com/aurimasniekis/go-ledger/blob/main/docs/enable-banking.md) and [known limitations](/development/limitations).
:::

Next: [The monthly view](/guide/monthly-view).
