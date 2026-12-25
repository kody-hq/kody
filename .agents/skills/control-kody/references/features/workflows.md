# Workflows

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /@jane/-/workflows --contains 'Workflows'
```

## Assert

- `/@{$orgSlug}/-/workflows`, `/@{$orgSlug}/-/workflows/{-$workflowId}`
