# Waiting inbox

## Seed / reach

```bash
pnpm run control-kody login
pnpm run control-kody request GET /@jane/-/waiting --dump --contains 'Waiting'
pnpm run control-kody request GET /account/inbox --dump --contains 'Inbox'
pnpm run control-kody request GET /account/waiting 302 --contains /account/inbox
pnpm run control-kody browse --path /@jane/-/waiting
```

Seed accounts usually still show first-use setup cards until gates clear. Create
pending grants or locked packages via `execute` / UI before asserting empty.

## Assert

- `/@{$orgSlug}/-/waiting` (HTML) is one workspace's page
- `/account/inbox` (HTML) groups every workspace's cards and newest approval
  requests; `/account/waiting` redirects to it
- Error-rate card counts **open** Activity errors in the last 7 days only
