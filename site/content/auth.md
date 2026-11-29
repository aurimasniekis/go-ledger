# Authentication and OIDC

The full reference, including break-glass recovery and the power of root tokens, is [docs/auth.md](https://github.com/aurimasniekis/go-ledger/blob/main/docs/auth.md); single sign-on is [docs/oidc.md](https://github.com/aurimasniekis/go-ledger/blob/main/docs/oidc.md).

## Sign-in methods

Password (Argon2id), optional TOTP two-factor, optional OpenID Connect and, for the host only, a one-use recovery sign-in link. See [sign in and two-factor](/guides/sign-in).

## Single sign-on (OpenID Connect)

Off by default; one provider; passwords keep working unless you turn them off. Register Ledger as a confidential client using the authorization code flow, with the redirect URI `https://<your host>/api/v1/auth/oidc/callback`. Ledger always uses PKCE (S256).

```yaml
auth:
  oidc:
    enabled: true
    name: Home ID
    issuer: https://id.example.com/realms/home        # exactly as in the discovery document
    client_id: ledger
    client_secret_file: /run/secrets/ledger-oidc      # never in the YAML file itself
    redirect_url: https://ledger.example.com/api/v1/auth/oidc/callback
```

Each person signs in as usual and links their identity; a link is keyed by the provider's issuer and subject, never by email address. Identities that are not linked get no access unless you enable provisioning (`auth.oidc.provisioning`). Ledger trusts the provider's own authentication and does not ask for a Ledger TOTP code unless `auth.oidc.require_2fa` is set.

::: warning Limits
One provider, no provider logout, no claim-to-role mapping, and only tested against a fake provider. See [known limitations](/limitations).
:::

## Break-glass

If the provider is down or you are locked out, the host can issue a one-use recovery sign-in link (`ledger auth recovery-sign-in`), reset two-factor (`ledger auth reset-2fa`) or remove a single-sign-on link (`ledger auth unlink-oidc`), with `ledger serve` stopped.

## API tokens and grants

Automation uses bearer API tokens, created in the web UI or on the host (`ledger token create`). A token carries only the grants you give it, such as `commitments:read`; it can expire, be rotated and be revoked, and child tokens cascade. Root tokens are powerful: keep them short-lived and rare. Details: [docs/auth.md](https://github.com/aurimasniekis/go-ledger/blob/main/docs/auth.md#api-tokens).
