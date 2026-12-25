# Memories

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /@jane/-/memories --contains 'Memories'
```

Create memories via `execute` / memory capabilities when asserting detail pages.

## Assert

- `/@{$orgSlug}/-/memories`, `/@{$orgSlug}/-/memories/$memoryId`
- Export: `GET /account/memories-export.json`
