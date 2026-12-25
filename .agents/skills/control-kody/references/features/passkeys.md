# Passkeys

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /account/passkeys --contains 'Passkey'
```

## Assert

- `/account/passkeys` (browser WebAuthn; prefer unit/e2e for register/assert)
