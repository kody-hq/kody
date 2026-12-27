---
id: files
title: Files
summary:
  Keep documents, pages, spreadsheets and folders in your workspace, and edit
  them with people and agents using comments, presence and the file tools. An
  experiment you turn on at Experiments or with experimentSet.
category: platform
---

# Files

**Experimental.** Files keeps documents, pages, spreadsheets and folders in your
workspace for you and your agents. It may change or go away.

## How to turn it on

Turn on **Files** at `/account/experiments`, or ask your agent to call
`experimentSet({ experiment: "files", enabled: true })`. The setting is yours.
Each person who works in Files needs it on, and an agent uses the setting of the
person it acts for. `experimentList` shows whether it is on. Workspaces that
already have Files keep it; opting into experiments alone only turns Files on
when Kody rolls it out to that audience, so use the toggle above if it is still
off.

Turning it off stops your access to Files. Stored files stay and still count
toward the workspace's storage.

## Work with files

Open **Files** in your workspace, or ask your agent:

> Create a page in my Kody files called Launch plan with a checklist for next
> week's release.

Search for a tool before calling it, then call it from `execute`:

- `fileList`, `fileDirectoryList` and `fileGet` read files and folders.
- `fileCreate`, `fileWrite` and `fileBatchWrite` save files. Each save is a
  revision, listed by `fileHistoryGet`.
- `pagePatch`, `workbookPatch` and `presentationPatch` change part of a page,
  workbook or presentation.
- `fileManage` renames, moves, trashes and restores.

## Comments and presence

Comment on a file in the browser, or with `fileComment` and
`fileThreadCommentsGet`. In HTML previews, use **Comment on spot** or
right-click a spot (including an image) to drop a pin anchored to the nearest
element `id`, the relative image path when clicking an image, and normalized
`x`/`y` coordinates; `fileCollaborationGet` returns those fields on the thread's
`image` anchor. Pages support live editing, so people and agents see each other
while they work. An agent publishes its presence with `filePresenceSet` and
edits the live page with `fileCollaborationGet` and `fileLiveUpdate`.

## Sharing

Files start
[private to the workspace](../../packages/worker/src/files/feature.ts) (verified
by the
[Files service tests](../../packages/worker/src/files/service.node.test.ts)).
Items
[inherit access from their folder, or you can restrict one](../../packages/worker/src/files/tree-access.node.test.ts)
and invite the people who need it. Public share links and signed asset URLs also
[need Files turned on for the whole workspace](../../packages/worker/src/files/feature.ts),
so turning it on only for yourself does not allow them. Only Kody can turn Files
on for a whole workspace; there is no workspace owner setting. To ask for it,
[contact Kody support](https://kody.codes/support) or ask your agent to submit a
request with `metaPlatformFeedbackSubmit`.
