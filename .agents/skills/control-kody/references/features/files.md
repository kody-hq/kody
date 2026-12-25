# Files

## Seed / reach

Run `FILES_INCLUDED_BYTES=1048576 PORT=3748 pnpm run dev`. Pass
`--origin http://localhost:3748` to control-kody. Run
`pnpm run control-kody -- login`; create Markdown via `execute` with
`fileCreate` or the Files UI. Open `/@{$orgSlug}/-/files` and select a file:
`file` is its stable ID. No storage providers appear.

## Assert

- Create, edit, preview, save, reload and download Markdown, HTML or CSV.
  Without `FILES_INCLUDED_BYTES`, reads work; writes are disabled.
- HTML runs inline JS in opaque-origin sandbox frames: no parent DOM, cookies,
  storage, top navigation, popups, forms, ordinary network or Kody capabilities.
  The trusted wrapper accepts content only from its same-origin parent.
- Save an open draft after `fileWrite` advances the revision: keep both until
  explicit choice. History is immutable; restore creates a revision.
- Share invites via file grants. Read-only users can view/download, not
  save/delete.
- Rename/move files, folders and pages without changing IDs, links, content or
  grants. Exclude descendant destinations. Trash requires a second click and
  includes descendants; sidebar Trash lists recoverable roots. Restore recovers
  the hierarchy. A forbidden item blocks the whole mutation. Permanent deletion
  requires the agent API.
- Edit a page without Save: wait for Saved and reload. Typing during a save
  queues the next draft; navigation flushes edits. Conflicts/failures preserve
  drafts and offer retry.
- In one Tiptap surface, select across blocks, copy, delete and undo; keep block
  IDs and embeds. Check block menus and slash commands. Read-only/history views
  cannot edit.
- Open PDF, DOCX, XLSX, PPTX, SVG, audio and video. Office engines load only for
  their format; native files load none. Test sheet tabs and slide Next/Previous.
  Block Office access to parent DOM/storage and external viewers.
- Binary loaders omit base64 bodies. Range: valid 206, unsatisfiable 416. HEAD
  returns metadata without reading bytes. Asset URLs enforce grants and
  immutable revision checks. Embeds fetch only near the viewport.
