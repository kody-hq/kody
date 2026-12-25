# Feature Map

Verification notes for Kody surfaces. Load one note for how to seed, reach, and
assert the area you are changing. For generated routes and coverage checks, run:

```sh
pnpm run control-kody -- map waiting
pnpm run feature-map:check
```

## Surfaces

- [login](./login.md)
- [signup](./signup.md)
- [onboarding](./onboarding.md)
- [password-reset](./password-reset.md)
- [two-factor](./two-factor.md)
- [passkeys](./passkeys.md)
- [account](./account.md)
- [chat](./chat.md)
- [files](./files.md)
- [connections](./connections.md)
- [packages](./packages.md)
- [secrets](./secrets.md)
- [integrations](./integrations.md)
- [mcp-servers](./mcp-servers.md)
- [jobs](./jobs.md)
- [workflows](./workflows.md)
- [webhooks](./webhooks.md)
- [follows](./follows.md)
- [activity](./activity.md)
- [waiting](./waiting.md)
- [experiments](./experiments.md)
- [memories](./memories.md)
- [email](./email.md)
- [billing](./billing.md)
- [admin](./admin.md)
- [community](./community.md)
- [marketing](./marketing.md)

## Seed users

Use `control-kody login` with the origin you are testing. See
[seed setup](../../../../../docs/contributing/control-kody.md) for manual
browser login. Admin-only checks need the local admin. Use the current seed's
handle in route examples; keep inventory placeholders in Assert sections
(`/@{$orgSlug}`, `/@{$username}`).
