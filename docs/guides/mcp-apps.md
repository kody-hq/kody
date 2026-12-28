---
id: mcp_apps
title: Building MCP apps
summary:
  Playbook for an agent that builds a Kody MCP app, a client-only view that
  renders inline in an MCP host through Kody's one app shell. Covers the
  `type: "mcp"` manifest entry, returning `__kodyApp` from execute, the data,
  buttons, and actions a result carries, the `kody` primitives the client gets,
  and how to preview it.
category: platform
audience: agents
unadvertised: true
---

# Building MCP apps

An MCP app is a view that renders inside the chat of an MCP host that supports
MCP Apps (`io.modelcontextprotocol/ui`). It is client only: there is no server
entry, no hosted URL, and nothing is server rendered. Follow this guide when a
person asks for UI that shows up in the conversation instead of on a `kody.run`
page.

## How it renders

Kody predeclares one UI resource, `ui://kody/app-shell`, and the `execute` tool
points at it. Hosts can reuse that shell across results. The public tool list
stays `search`, `execute`, and `api`: an app never adds a tool.

A result becomes UI when the module you run with `execute` returns a `__kodyApp`
key:

```ts
export default async function main() {
	return {
		__kodyApp: {
			data: {
				title: 'Open invoices',
				text: '3 invoices need review.',
				fields: { Total: '$1,240.00' },
				items: [{ title: 'INV-104', text: 'Acme, $400.00' }],
			},
			actions: [
				{
					label: 'Refresh',
					tool: 'execute',
					arguments: {
						code: 'import { list } from "kody:@acme/billing/invoices"; export default () => list()',
					},
				},
			],
		},
		count: 3,
	}
}
```

Kody moves `__kodyApp` out of the model-visible result into
`structuredContent.kodyApp`. Everything else you return (`count` above) stays
the result the model reads, so a host without MCP Apps support still gets a
useful answer. Always return that text or data alongside the view.

## Data, buttons, and actions

Without a package, the shell's generic view renders `data`:

- `title` and `text`: a heading and a paragraph.
- `fields`: an object shown as label and value rows.
- `items`: a list; each item takes `title`, `text`, and its own `actions`.

Each entry of `actions` is a button:

| Field          | Meaning                                                        |
| -------------- | -------------------------------------------------------------- |
| `label`        | Button text. Required.                                         |
| `tool`         | `execute` (default), `search`, or `api`.                       |
| `arguments`    | Arguments for that tool call.                                  |
| `type`         | `tool` (default), `link` with `url`, or `message` with `text`. |
| `variant`      | `primary` or `secondary`.                                      |
| `pendingLabel` | Button text while the call runs.                               |

A tool action asks the host to call a Kody tool. The host decides whether to ask
the person first. When the call's result carries `structuredContent.kodyApp`,
the shell renders it in place, so an action that returns the next view is how an
app navigates. Link and message actions ask the host to open a URL or add a
message to the conversation.

Limits: 24 top-level actions and 256 KiB of data and actions combined per
result. Item actions are part of `data`. Return a page and let an action load
more.

## A custom client

For anything past the generic view, declare a client-only app in the package and
name it in the result:

```json
{
	"kody": {
		"app": {
			"default": { "entry": "app/router.ts" },
			"board": {
				"type": "mcp",
				"client": "mcp/board.client.ts",
				"title": "Invoice board"
			}
		}
	}
}
```

```ts
return {
	__kodyApp: { package: '@acme/billing', app: 'board', data: { invoices } },
	count: invoices.length,
}
```

The client is bundled on publish to one browser module. It default-exports a
mount function:

```ts
export default function mount({ root, data, actions, kody }) {
	const list = document.createElement('ul')
	const draw = (next) => {
		list.replaceChildren(
			...next.invoices.map((invoice) => {
				const row = document.createElement('li')
				row.textContent = invoice.number
				row.onclick = () =>
					kody.execute(
						'import { open } from "kody:@acme/billing/invoices"; export default (p) => open(p.id)',
						{ id: invoice.id },
					)
				return row
			}),
		)
	}
	root.append(list)
	draw(data)
	return { update: ({ data }) => draw(data), unmount: () => list.remove() }
}
```

Return `update` to redraw in place when a later result targets the same app, and
`unmount` to clean up. The
[browser bundle build rejects server-only imports](../../packages/worker/src/package-runtime/module-graph-client-bundle.ts#L138-L151)
such as `kody:`, `cloudflare:`, and `node:`. Use the supplied `kody` object to
reach Kody through the host.

## The `kody` primitives

Utilities:

- `kody.execute(code, params?, options?)`: run Kody code and get its return
  value. A result with `__kodyApp` also re-renders the view.
- `kody.search(args)` and `kody.api(args)`: the other two public tools.
- `kody.runAction(action)`: run one action object, as a button does.
- `kody.sendMessage(text)`: add a message to the conversation.
- `kody.openLink(url)`: ask the host to open a link.
- `kody.updateModelContext(textOrObject)`: tell the model what the person now
  sees.
- `kody.onData(listener)` and `kody.onHostContext(listener)`: subscribe to new
  results and to theme or size changes. `kody.hostContext` is the latest.

Low-level primitives, for anything the utilities do not cover:

- `kody.callTool(name, args)`: one `tools/call`, returning the raw successful
  result and throwing when the tool reports `isError`.
- `kody.request(method, params)` and `kody.notify(method, params)`: raw MCP Apps
  JSON-RPC to the host.

## What apps in one package share

An MCP app is one more app of its package, so it shares what every app there
shares: the package's exports (data models and utilities), `packageStorage()`,
and its events. Put the logic in exports and call them from the code an action
runs. The client holds only presentation.

## Preview and publish

A package preview renders an MCP app with the same shell at
`/-/mcp-app-preview`. Name the app with `app` and pass sample data as
URL-encoded JSON in `data`, for example
`/-/mcp-app-preview?app=board&data=%7B%22invoices%22%3A%5B%5D%7D`. Without `app`
the page shows the package's default web app. The
[preview host rejects tool calls](../../packages/worker/src/mcp/app-shell/preview-host.ts#L60-L62);
publish and use an MCP host to test tool actions. Publish builds the client with
the package's other apps in one commit. The published client module URL carries
a signed token; the
[module handler verifies it and loads the artifact for the token's commit](../../packages/worker/src/mcp/app-shell/client-module.ts#L193-L205).

## Checklist

1. The result is useful as text without the view.
2. Actions call `execute` with exports, not long inline code.
3. Data stays under the limits and pages through an action.
4. The client renders with `textContent` or a framework, never raw HTML from
   data.
