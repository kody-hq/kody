# Follows

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /@jane/-/follows --contains 'Follow'
```

Follow controls on a package page are under packages notes
(`/@{$username}/$kodyId`).

## Assert

- `/@{$orgSlug}/-/follows`
