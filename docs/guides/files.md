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

## Storage and uploads

Open **Files** to see how much space the workspace has left. Each workspace gets
10 GB by default, shared by everyone. Adding people doesn't change your storage
or your bill. If your workspace has a custom limit, Files shows it instead.

Upload a file up to 5 GB to Kody storage. If a large upload stops, keep the tab
open and choose **Retry** in Uploads to resume it. Unfinished uploads reserve
space for up to 24 hours. Cancel one to release the space sooner.

Each saved version uses space, including files in Trash. When the workspace
fills up, you can still open and download files. To free space, open **Trash**
and permanently delete files you no longer need. Moving files to Trash alone
doesn't free space.

An owner can turn on **30-day cleanup** in **Storage settings**. It permanently
deletes items after 30 days in Trash and older versions 30 days after they're
replaced. Items already eligible when you turn it on get a full 30 days. Kody
keeps the current version of each active file, older HTML versions that
presentations may use, and files in connected storage. Cleanup starts off.

## Add or remove storage

If you own the workspace, open **Files** and choose **Storage settings**. Where
available, you can add 100 GB at a time for $10 a month or $120 a year. Choose
**Add storage** to check the new total, then **Continue to payment**. Finish
checkout in the new tab. If an upload ran out of space, go back to the original
tab and choose **Retry**. You don't have to pick the file again.

To change how much space you pay for, choose an amount under **Extra storage**,
then **Review change**. Check the amount due today before confirming. To cancel,
choose **No extra storage**, **Review change**, then **Stop renewal**. You keep
the space until the date shown. If your files exceed the new limit, you can
still open, download and delete them. Free up space to save more.

Turning off Files or connecting a bucket leaves your subscription in place. You
can also manage an existing subscription in **Billing** under **Manage file
storage**. Buying space doesn't change other workspace limits.

Under **Advanced**, an owner can connect a private Cloudflare R2, Amazon S3,
Backblaze B2, or DigitalOcean Spaces bucket. Use a dedicated credential in Kody
and approve the provider's endpoint. New uploads to connected storage are
limited to 16 MiB per file. You can move existing versions separately. Keep the
connection available while it holds files you still need.

## Work with files

Open **Files** in your workspace, or ask your agent:

> Create a page in my Kody files called Launch plan with a checklist for next
> week's release.

Search for a tool before calling it, then call it from `execute`:

- `fileList` returns up to 100 files per page. Pass `nextCursor` as `cursor`
  with the same filters until it is null. `fileDirectoryList` does the same for
  one folder in alphabetical order. `fileGet` reads one file.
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
