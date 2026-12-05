# Review guidance

Apply [code style](./docs/contributing/code-style.md). Flag:

- A `catch` that continues without logging the failure and naming the user
  impact.
- Comments that restate code or narrate history instead of giving a reason.
- Production code shaped for tests. Inject the dependency or use test support.
