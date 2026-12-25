# Activity

## Seed / reach

```bash
pnpm run control-kody -- login
pnpm run control-kody -- request GET /@jane/-/activity --contains 'Activity'
```

## Assert

- `/@{$orgSlug}/-/activity`, `/@{$orgSlug}/-/activity/$runId`
- Legacy `/account/activity`
- List and detail show started-by (handle + client); legacy runs without the
  field render as Unknown
