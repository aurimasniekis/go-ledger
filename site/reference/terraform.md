# Terraform provider

Ledger's configurable objects can be managed as code with the separate Terraform provider, built on the Management API. It lives in its own repository: [aurimasniekis/terraform-provider-ledger](https://github.com/aurimasniekis/terraform-provider-ledger).

```hcl
provider "ledger" {
  # the address of your Ledger and an API token with the grants the plan needs;
  # keep the token out of the configuration (an environment variable or a secret store)
}
```

See the provider's own repository for the resource and data-source reference and the exact provider arguments.

::: warning Know the limits
- A generated API token is stored in Terraform state (the one exception to write-only secrets): protect and encrypt your state.
- The provider cannot manage bank connections, matches, merchant merges, sessions or two-factor set-up; each has its reason in the provider's coverage inventory.
- It is tested against a pinned go-ledger commit. The first signed provider release and its Terraform Registry listing are operator steps that may not have happened yet.
:::
