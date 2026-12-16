# No breaking changes

We do not break people and their packages. If we ever need to make a breaking
change, we do it through a phased migration with a codemod, so users don't even
need to know what's going on. If a codemod isn't possible, we run a phased
migration and send a manual email explaining the change, including prompts users
can hand their agents to do the migration (or manual instructions if needed).
Then we give them time to migrate, proportional to how long, how complicated,
and how impactful the migration is.

## Example

Every publish stamps the package's declared `kody.credentials` slots. At runtime
a stamped package can use only declared credentials. A package may keep
`kody.secretMounts` so a stale static dependent that bundled
`packageSecrets.get` keeps resolving that alias against the current published
manifest. The kept mount grants nothing new: resolution still checks the
declared credential slot, actor Use, package approval, and a fresh secret
lookup. Removing a mount, or deleting the secret it names, cuts those dependents
off on their next call, and publish warnings name them. Existing unstamped
versions remain on the legacy path while the global flag is off. Before
publishing a new version, declare and describe every credential it uses. The
runtime error names a missing declaration if one was overlooked.

## Related

- [Two-way and one-way doors](./two-way-doors.md): when a public contract is a
  one-way door
- [Cleanup](./cleanup.md): finish the migration by deleting the old lane
- [Cleanup after migrations](../contributing/cleanup-after-migrations.md)
