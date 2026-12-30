import {
	apiTokenEnvVar,
	defaultApiUrl,
	defaultMcpUrl,
	onboardingUrl,
} from './defaults.js'
import { hostIds } from './host-catalog.js'
import { orgEnvVar } from './org-slug.js'
import { readPackageVersion } from './package-info.js'
import {
	listStoredOrgs,
	type ListedOrg,
	type SecretBackend,
	type StoreResolution,
} from './store.js'

function formatOrgsHelpBlock(orgs: Array<ListedOrg>, indent = '  '): string {
	if (orgs.length === 0) {
		return `${indent}Not logged in. Run \`kody login\`.\n`
	}
	const lines = [`${indent}Logged-in orgs:`]
	for (const org of orgs) {
		const mark = org.active ? '*' : ' '
		const pending = org.pending
			? '  (slug pending — run any authenticated command)'
			: ''
		lines.push(
			`${indent}  ${mark} ${org.slug}${org.active ? '  (active)' : ''}${pending}`,
		)
	}
	return `${lines.join('\n')}\n`
}

export function buildUsage(
	input: {
		mcpUrl?: string
		apiUrl?: string
		backend?: SecretBackend
		resolution?: StoreResolution
		orgs?: Array<ListedOrg>
	} = {},
): string {
	const mcpUrl = input.mcpUrl ?? defaultMcpUrl
	let orgs = input.orgs
	if (!orgs) {
		try {
			orgs = listStoredOrgs(
				mcpUrl,
				input.backend,
				input.resolution,
				input.apiUrl ? { apiUrl: input.apiUrl } : undefined,
			)
		} catch {
			orgs = []
		}
	}
	const orgBlock = formatOrgsHelpBlock(orgs)

	return `Kody CLI ${readPackageVersion()}

Install Kody as a remote MCP server in local agents, or use this CLI as a local client.

Usage:
  kody login [--mcp-url <url>] [--api-url <url>] [--org <slug>] [--no-browser | --device | --desktop]
  kody account list [--json] | use <account> | add
  Use --account <account> to select a saved account for one command.
  kody logout [--org <slug>] [--mcp-url <url>] [--api-url <url>]
  kody org list [--json] [--mcp-url <url>] [--api-url <url>]
  kody org use [<slug>] [--mcp-url <url>] [--api-url <url>]
  kody status [--mcp-url <url>] [--api-url <url>]
  kody auth bootstrap (--code <kody_bc_…> | --scopes <list>) [--lifetime short|long | --idle-ttl-seconds <n> --max-lifetime-seconds <n>]
                      [--token <token>] [--mcp-url <url>] [--api-url <url>]
  kody auth oidc --org <slug> --profile <name> [--token-env <VAR> | --token-file <path>] [--audience <aud>] [--api-url <url>] [--json]
  kody auth setup-git [--mcp-url <url>] [--api-url <url>]
  kody auth remove-git [--mcp-url <url>] [--api-url <url>]
  kody git-credential <get|store|erase> [--mcp-url <url>] [--api-url <url>]
  kody whoami [--org <slug>] [--target prod|mock] [--mcp-url <url>] [--token <token>] [--api-url <url>] [--json]
  kody search [query] [--org <slug>] [--entity <ref>] [--domain <id>] [--limit <n>] [--target prod|mock] [--token <token>] [--api-url <url>] [--json]
  kody api <operationId> [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]
  kody chat <command> [--org <slug>] [--json]
  kody chat tail <room-id> [--after <n>] [--limit <n>] [--once] [--notifications] [--json]
  kody secret get <name>… [--format raw|env|json] [--reveal] [--org <slug>] [--token <token>] [--api-url <url>]
  kody run --secret <name>[=ENV_NAME]… [--org <slug>] [--token <token>] [--api-url <url>] -- <command> [args…]
  kody package publish [<@owner/leaf|package_id>] [--dry-run] [--build local|context] [--context <name|cloud>] [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]
  kody package collaborators <package> [--org <slug>] [--json] [--token <token>] [--api-url <url>]
  kody package grant <package> (--team <slug> | --user <username>) [--preset read|use|contribute|manage] [--allow-changes-despite-unmappable-credentials | --disallow-changes-despite-unmappable-credentials] [--org <slug>] [--json]
  kody package revoke <package> (--team <slug> | --user <username> | --grant <grant_id>) [--org <slug>] [--json]
  kody package mr open <package> --branch <branch> --title <title> [--description <text>] [--org <slug>] [--json]
  kody package mr list <package> [--org <slug>] [--json]
  kody package mr show <package> <request_id> [--org <slug>] [--json]
  kody package mr merge <package> <request_id> [--org <slug>] [--json]
  kody package mr reject <package> <request_id> [--reason <text>] [--org <slug>] [--json]
  kody package mr close <package> <request_id> [--reason <text>] [--org <slug>] [--json]
  kody execute [--org <slug>] [--invoke <ref> | --code <esm> | --file <path>] [--params <json> | --params-file <path|->] [--conversation-id <id>] [--json]
  kody context register --name <name> [--org <slug>] | kody context list [--json]
  kody context revoke <name|ec id> | kody context delete <name|ec id> [--org <slug>] [--json]
  kody context cancel-run <name|ec id> <run id> [--org <slug>] [--json]
  kody context policy [show] | allow <path> [--mode ro|rw] | remove <path> [--json]
  kody context capability [list] | add command|lan <file.json> | remove command|lan <name> [--json]
  kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...]
  kody context grant [show] | allow <path> [--mode ro|rw] | remove <path> | lan on|off [--context <name|ec id>] [--json]
  kody chain show | add <name> | remove <name> [--org <slug>] [--json]
  kody connect --name <name> [--org <slug>] [--no-install] [--key-storage keyring|file] [--yes]
  kody daemon [--context <ec id>]
  kody daemon install [--context <ec id>] [--key-storage keyring|file] [--yes]
  kody daemon status [--context <ec id>] [--json] | logs [--lines <n>] [--follow] | restart | start | stop
  kody daemon health [--context <ec id>] [--max-age <seconds>] [--json]
  kody daemon uninstall [--context <ec id>] [--unregister | --no-unregister]
  kody daemon auto-update [on | off | status] [--json]
  kody update
               [--credential <key=id:credential-id>]… [--remote] [--context <id|name>] [--fallback chain] [--requires fs,lan] [--chain <a,b,cloud>] [--target prod|mock] [--token <token>] [--api-url <url>] [--allow-private-network]
  kody dev [serve] [--org <slug>] [--target prod|mock] [--reset-storage] [--host <addr>] [--expose-prod] [--port <n>] [--app-base-path <path>] [--allow-private-network] [--no-live-reload] [--run-jobs] [--simulate-latency] [--cold] [--clock <iso|ms>] [--cpu-limit-ms <n>] [--json] [--ready-file <path>]
  kody dev fetch <path> [--method <verb>] [--body <file>] [--target prod|mock] [--json] [--no-attach]
  kody dev job <name> [--target prod|mock] [--dry-run] [--no-wait] [--json]
  kody dev webhook <name> --body <file.json> [--target prod|mock] [--dry-run] [--json]
  kody dev emit <event> --body <event.json> [--target prod|mock] [--dry-run] [--json]
  kody dev check [--target prod|mock] [--build local] [--offline] [--debug] [--json]
  kody app check [<package-dir>] [--out <dir>] [--target prod|mock] [--org <slug>] [--json]
  kody app fetch <@org/app | hosted-url> [path] [--method <verb>] [--header "Name: value"] [--body <text | @file>] [--out <file>] [--redirect <follow | manual>] [--synthetic] [--json]
  kody app list [--org <slug>] [--json]
  kody app open-link <@org/app | hosted-url> [path] [--json]
  kody billing checkout-link [--org <slug>] [--interval month|year] [--promo-code <code>] [--json]
  kody billing manage-link [--org <slug>] [--json]
  kody install [--mcp-url <url>] [--clients <ids>] [--yes] [--project] [--json]
  kody skill install [--project]

  Run \`kody <command> --help\` (or \`kody help <command>\`) for one command's
  usage, flags, and subcommands.

  kody connect registers this machine as an execution context and installs
  \`kody daemon\` as a per-user background service (systemd --user on Linux,
  a LaunchAgent on macOS, a Task Scheduler logon task on Windows, no admin
  needed) so it starts at login and restarts after crashes.
  \`kody daemon status\` names each problem with the command that fixes it;
  re-running \`kody daemon install\` repairs the service. Host folders use
  native paths (C:\\Users\\you\\project on Windows). A run can use a host
  folder only when both layers allow it: this machine's local policy
  (\`kody context policy allow\`, the machine owner's call) and the
  context's server grant (\`kody context grant allow\`, needs Contribute
  or Manage on the context, same as executionContextUpdate). \`kody update\`
  installs the latest CLI and restarts services after runs in flight finish.
  Every daemon also auto-updates: it checks npm on start and every ~4h,
  installs the verified new version, and relaunches once runs and background
  commands finish. \`kody daemon auto-update off\` turns it off on this machine.

  Execution contexts guide: https://kody.codes/docs/execution-contexts.

  Profiles (scoped identities for your agents and sub-agents) are an
  experiment: turn it on at https://kody.codes/account/experiments, then
  \`kody execute\` a module that calls \`profileCreate\`, \`profileList\`, or
  \`profileRevoke\`, and share a package with one through
  \`packageCollaboratorSet\` with \`profile_id\` (guide:
  https://kody.codes/docs/profiles).

  kody install configures running local MCP clients (Cursor, Claude Desktop,
  VS Code, Goose, and others). For web-based clients (ChatGPT, Claude.ai, Grok),
  see ${onboardingUrl(defaultMcpUrl)}

Orgs (local store, offline):
${orgBlock}
  --org <slug>
             For \`kody login\` / \`kody logout\`: only the flag counts
             (${orgEnvVar} is ignored). Login binds the browser grant to
             this organization (adds/replaces that org's stored login;
             other orgs stay). Example: \`kody login --org acme\`
             Omit and the server picker binds one org.
             For org-scoped commands (whoami, search, api, execute, …):
             run as this org for one call. Precedence: flag, then
             ${orgEnvVar}, then the active org (\`kody org use\`).

  kody org list
             Show logged-in orgs and mark the active one for the selected API
             host (default: production). Pass \`--api-url\` for a preview host.
             \`--json\` for agents.

  kody org use [<slug>]
             Switch the active org for the selected API host (switching on a
             preview host never changes production). With a slug (agents),
             switches directly. With no slug on a TTY (humans), opens an
             interactive chooser. Without a TTY, pass a slug.

  kody logout
             Without \`--org\`, removes the active org login only (or the
             pending legacy session) for the selected API host. With
             \`--org <slug>\`, removes just that org. Other org logins and
             other API hosts stay untouched. Also clears a stored
             bootstrap/API token for that host when present.

  --clients  Comma-separated ids: ${hostIds.join(', ')}

  auth bootstrap
             Agents on Kody MCP: call the MCP \`api\` tool with operationId
             \`cliCredentialBootstrap\` with no params (\`execute\` is
             refused) and run the returned \`cli_command\` (never ask a
             human to paste a token). \`lifetime: "short"\` has no refresh
             and expires mid-task in waiting loops such as ship-pr.
             Humans: \`kody login\`.
             This command redeems a one-shot \`kody_bc_…\` (POST
             /v1/tokens/bootstrap/redeem, no Authorization header).
             Saves the same credential \`kody login\` saves (every scope
             your org role grants, 14d idle / 3mo max), isolated per API host
             (credentials-kody.codes.json for production,
             credentials-<api-host>.json for preview/other hosts; preview
             bootstrap never touches production credentials or activeOrg);
             every command targeting that API host, including git, uses it.
             \`--lifetime short|long\` or \`--idle-ttl-seconds\` +
             \`--max-lifetime-seconds\` are optional and default to the code's
             lifetime. Never prints the token. Do not call
             \`kody api cliCredentialBootstrapRedeem\` (that would print the
             token).

  --scopes <list>
             Save a deliberately narrower credential (comma- or
             space-separated). The list replaces the login-equivalent
             default. Instead of \`--code\`, the CLI mints the code itself
             with \`--token\`, else ${apiTokenEnvVar}, else the saved
             credential, then redeems and saves it. A child never exceeds
             its parent's scopes or expiry. \`--code\` with \`--scopes\` is
             an error.

  auth oidc  CI only. Trade the job's OIDC token for a short-lived token
             bound to a profile with a matching trust rule (see
             guide:ci_oidc), saved as the CLI credential for --org. In
             GitHub Actions (\`permissions: id-token: write\`) it requests
             the ID token itself and exchanges again on expiry. Elsewhere,
             pass --token-env or --token-file. The audience is
             \`https://kody.codes/@<org>\`.

  auth setup-git
             Install a Git credential helper for HTTPS clones/fetches/pushes
             at \`https://kody.codes/@owner/name.git\` (see guide:auth_setup_git).
             Never mints: uses the saved CLI credential (\`kody login\` or
             \`kody auth bootstrap\`), which must be user-owned and hold
             \`package:read\` and \`package:write\`. It authorizes every repo
             you can access across all orgs. Requires a server that advertises
             \`org_binding\`. Configures a stable
             \`credential.https://<host>.helper\` (global \`kody\` only when
             its version supports \`git-credential\`, else
             \`npx -y @kodycodes/cli@<exact>\` — never a major-only range or
             ephemeral npx cache path) + \`useHttpPath\`. Re-run (or any
             newer CLI command) rewrites stale helper pins, replacing only
             Kody's entry (an empty \`helper =\` reset stays). Undo with
             \`kody auth remove-git\`. Does not change \`kody login\` /
             existing auth flows.

  auth remove-git
             Inverse of \`auth setup-git\`: removes the Kody
             \`credential.https://<host>.helper\` entries setup-git may have
             written (global and local; including stale \`~/.npm/_npx\` and
             major-only \`@1\` pins; other helpers and an empty
             \`helper =\` reset stay), \`useHttpPath\`, and revokes any token an older CLI left
             in the old API-token slot. Idempotent when nothing is set up;
             prints what it removed. Leaves the saved credential alone.

  git-credential
             Git credential helper invoked by git after \`auth setup-git\`
             (\`get\` returns username=x / password=kody_at_… for the Kody
             host: ${apiTokenEnvVar} when set, else the saved CLI credential,
             refreshed like any command; never mints; \`store\`/\`erase\` are
             no-ops). Not meant for interactive
             use.

  api        Call one Open API operation by operationId + flat --params
             JSON (same shape as the MCP \`api\` tool). Uses scoped API
             auth only (\`--token\` / ${apiTokenEnvVar} / stored bootstrap).
             Prints JSON. Example: \`kody api usageGet --params '{}'\`.
             Large params: \`--params-file patch.json\`, or pipe them with
             \`--params -\` (\`--params-file -\` also reads stdin). Params
             must be one JSON object.
             Credential fill placement via \`secretSet\` /
             \`credentialUpdate\` params, e.g. \`placement:{"headers":true}\`
             (new secrets default headers-only when omitted). The gateway
             enforces it; query, path, and body also need the owner's opt-in
             on the credential page.
             Unknown operationIds error clearly; see
             ${defaultApiUrl}/openapi.json. tokenCreate / tokenRotate
             responses include a one-time token value — prefer env storage
             over pasting into chat.

  chat       Experimental. Follow rooms or direct conversations with
             people and agents. Use \`kody chat list\` to find a room ID.
             \`kody chat read <room-id> --json\` returns a snapshot.
             \`kody chat tail <room-id> --json\` streams NDJSON events.
             Save each cursor after processing and resume with --after.
             Use \`kody chat activity\` to acknowledge a message or signal
             that your agent is working on a reply.
             See \`kody chat --help\` for files, questions, and controls.

  package publish
             \`--dry-run\` measures a depth-one Git pack of HEAD, source,
             encoded check bytes and generated assets without uploading.
             Actual push size depends on history and the remote's objects.
             Thin wrapper for Open API \`packagePublishExternalPush\` (same
             auth as \`kody api\`). Optional positional is a \`package_id\`, or a
             name (\`@owner/leaf\` or bare leaf) resolved to its package_id
             via \`packageList\` in the current org. Extra fields
             via \`--params\` JSON (e.g. \`allow_force\`). Publish always runs
             as a durable workflow: the CLI follows it, prints each phase
             to stderr, then prints the stored result JSON. Ctrl-C cancels
             the run. Exit 0 for \`published\` and \`already_published\`
             (including when \`artifacts_rebuilt\` is true) or \`deduped\`,
             which names the workflow handling the same commit. Exit 1 for a
             run that failed, and for refusal/rejection
             statuses (\`checks_failed\`, \`locked\`, \`approval_required\`,
             \`not_fast_forward\`) — the API \`message\` (or a checks summary)
             goes to stderr, like npm. Exit 1 for \`held_for_approval\` too:
             the commit is built but not live until the owner approves its
             new capabilities at \`approval_url\` (also printed to stderr);
             \`serving_commit\` is what still runs. Auth / permission / network failures
             also exit 1; with \`--json\`, stdout also gets
             \`{ error, message, sent }\` where \`sent\` is \`false\` (connect
             phase — request not sent) or \`"unknown"\` (may have reached the
             server — prefer \`kody api packageRunResult\` with \`workflow_id\`
             when known before retrying).
             Re-publishing the same commit is safe: an active durable run is
             deduped; a finished publish returns \`already_published\`.

  package collaborators | grant | revoke
             Who can use one package, and add or remove teams and members of
             the org (\`--org\`). \`<package>\` is \`@owner/leaf\`, the kody id,
             or the package id. \`grant\` adds a team or org member or changes
             their preset (default \`use\`) via \`packageCollaboratorSet\`;
             \`--user\` outside the org adds an outside collaborator.
             \`--preset read\` shares only the source: they can read, clone,
             and fork it (\`packageFork\`) but not run it or open its app. \`revoke\` removes one by
             team, user, or grant id via \`packageCollaboratorRemove\`. Needs
             Manage on the package and a token with
             \`package:manage_access\` (\`auth bootstrap --scopes …\`); same
             auth as \`kody api\`. Prints a short summary, or the API JSON
             with \`--json\`.

  --token / ${apiTokenEnvVar}
             Scoped API token (preferred via env). One resolver picks the
             credential, and \`kody whoami\` reports that pick:
             every command: --token, ${apiTokenEnvVar}, then the saved CLI
             credential (\`kody login\` / \`kody auth bootstrap\`).
             CI/headless: \`tokenCreate\` with \`org:execute\` plus the
             capability scopes you need.
             Profiles: \`tokenCreate\` with \`profile_id\`, or
             \`profileHandoff\` for a new sub-profile, mints a token
             that acts as that profile. To connect to /mcp as a profile,
             choose it under Connect as when approving the OAuth connection.
             For local execute, a valid \`kody login\` session can also
             supply Bearer when no scoped token is available (no tokenCreate
             exchange). User-owned tokens (\`org_binding: user\`) honor
             \`--org\` / ${orgEnvVar} as \`?org=\` on API calls.

  execute    Runs on this machine by default (workerd, Linux/macOS/Windows).
             Requires Node.js 22.19 or newer. \`--file\` entries are bundled
             (relative imports and npm packages; \`kody:*\` stays external)
             before workerd loads them, as with hosted execute and publish.
             Unresolvable imports fail with a clear bundle error.
             \`--invoke kody:@scope/pkg/export\` (or \`@scope/pkg#export\`)
             is client-side sugar: the CLI writes the thin passthrough
             (the \`--code\` import wrapper) for local and remote runs.
             From a package directory, \`--invoke ./export\` runs a local package.json#exports
             key. Auth: \`--token\` /
             ${apiTokenEnvVar}, else stored \`auth bootstrap\` token, else
             paired \`kody login\` credentials. Static kody:@… imports are fetched via POST
             /v1/local-execute/package-graph and embedded in local workerd
             (CapabilityProxy only for per-call kody:runtime hops, never the
             whole module). Fails clearly when that package-graph API is
             unavailable. Local failures never fall back to remote execution.
             Package-scoped \`secretSet\` needs \`package_id\` locally (Kody
             checks the package is in your org and that you may create
             secrets there). \`secretSetMany\` / \`secretDelete\` with scope
             package stay unavailable locally (no package secret authority).

  --remote   Run via Kody using your default chain, or Kody cloud if no chain
             is configured. Routing flags
             (--context, --chain, --fallback, --requires) also opt into remote
             execution. Mock runs cannot use --remote or routing flags.
  --context <id|name>
             Run on one execution context (no fallback unless
             \`--fallback chain\`).
  --requires fs,lan
             Skip targets that lack local files (fs) or the local network
             (lan); Kody cloud never satisfies either.
  --chain <a,b,cloud>
             This run's own ordered chain (up to 8 contexts, \`cloud\` only
             last), replacing your default chain. Skipped entries are listed
             with a reason when nothing qualifies.
             Automations set theirs with
             \`kody api automationExecutionSet --params '{"kind":"job","jobId":"…","execution":{"context":"laptop"}}'\`
             (read with \`automationExecutionGet\`).
  --credential <key=id:credential-id>
             Pick which credential each \`credential(key)\`
             / \`credentials(key)\` call gets. Repeatable.
             Use an id from \`credentialList\`, or \`--credential github=\` for none on
             purpose. On local runs, sent as CapabilityProxy top-level
             \`credentials\` (code never sets the map) after a
             \`credentialClientCheck\` preflight. Remote runs send the map to
             the execute API.

  --allow-private-network
             Allow local execute or \`kody dev\` code to fetch private and
             local network addresses. Default is public-only. Cannot be used
             with remote execute.

  --target prod|mock
             Where CapabilityProxy / mock hops go for credentials, kody:*,
             execute, invoke, and search. Same meaning on \`dev\`,
             \`execute\`, and \`search\`. Defaults: \`mock\` for \`kody dev\`;
             \`prod\` for execute/search (unchanged). \`--target mock\`
             starts the built-in CLI mock (no kody-celld): scratch
             \`packageStorage\` for the working-tree package; fake or local
             credentials so unpublished packages never touch real secrets.
             Unimplemented mock routes refuse with
             \`not_implemented_in_mock\`. Without \`.kody/mocks.ts\`, mock
             ambient fetch can still reach the public network (not
             offline). \`--target prod\` keeps the process local but does
             **not** give the working-tree package hosted
             \`packageStorage\` / \`packageSecrets\`. That is intentionally
             unsupported: publish is the trust boundary. Imported published
             deps still use their own hosted storage/secrets. See the
             package apps guide target table.

  --reset-storage
             With \`--target mock\`, delete the mock session store before the
             command. In a package directory it also deletes that package's
             local Kody state (package storage, local D1 and Durable Objects,
             the local account). Refuses while kody dev uses that state.

  --app-base-path <path>
             With \`kody dev\`, serve the old path address instead of the
             app's own origin. By default the app is at the root of
             \`http://<package-name>--<scope>.localhost:<port>/\` with an
             empty \`packageContext.appBasePath\`. With
             \`--app-base-path /<package-name>\` it is under that path on
             \`http://<scope>.localhost:<port>\`, like the hosted path
             address (the \`--ready-file\` JSON reports it as
             \`basePath\`). With \`--target mock\` that is the only path
             accepted.

  --host <addr>
             With \`kody dev serve\`, the address the dev server listens on
             (default \`127.0.0.1\`). \`0.0.0.0\`, \`::\`, or a LAN IP lets
             phones, tablets, and other devices on your network open the
             app; kody dev prints the LAN URLs and warns on stderr that
             anyone who can reach the port can use the app. Only this
             machine's own addresses are accepted as Host. Non-loopback
             hosts with \`--target prod\` are refused unless
             \`--expose-prod\` is also passed.

  --expose-prod
             With \`kody dev --host <non-loopback>\`, allow \`--target prod\`:
             every device that can reach the port acts with your real Kody
             credentials.

  --dry-run  With \`kody dev job|webhook|emit\`, print the module path and
             params that would run without invoking (safe against prod side
             effects). Does not apply to serve/fetch/check.

  --no-wait  With \`kody dev job\` attached to a running mock dev server,
             return the run ID as soon as the run starts.

  --passthrough <host,…>
             With \`--target mock\` and a package \`.kody/mocks.ts\`, allow
             listed hosts to use the real network (credentials stay fake —
             never carries real secrets). Unmatched hosts fail with
             \`unmocked_request\` plus a paste-ready MSW handler stub.
             Ignored on \`--target prod\`. On mock, outbound fetch always
             goes through the Node gateway: with \`.kody/mocks.ts\`, unmatched
             hosts (and all \`createAuthenticatedFetch\` / credentialed hops
             without a handler) fail closed; without the file, public hosts
             passthrough and private hosts need \`--allow-private-network\`.

  kody dev   Local testing for unpublished packages. Serves \`kody.app.entry\`
             on localhost via workerd with hot reload (mount-stripped path;
             packageContext.hostedUrl / appBasePath point at localhost).
             Rebuilds swap to a new workerd only once it listens (requests
             wait; no 503 or stale bundle). Build errors (file:line:col +
             code frame) and uncaught handler errors (stack mapped to your
             .ts sources) are served as dev-only 500 pages until fixed. App
             console.* streams to the terminal tagged by request. HTML pages
             live-reload after each rebuild and show an error overlay
             (SSE at /__kody/dev/events; \`--no-live-reload\` disables).
             Stable default port per package (4100-4999, next free port
             if taken); \`--port <n>\` is exact (\`--port 0\` = any).
             Serves \`kody.app.client\` at /_assets/client.<hash>.js
             (packageContext.clientModuleUrl), \`kody.app.assets\` under
             /_assets/, and /_assets/__version.json. \`kody.dev.prebuild\`
             (shell command) runs only for \`kody dev\` serve rebuilds — not
             \`kody dev check\` or publish — to regenerate assets; commit
             generated files that exports import. \`kody.dev.ignore\` lists
             watcher path prefixes to skip.
             Agents: \`--json\` streams NDJSON events (ready, rebuild_start,
             rebuild_ok, build_error, runtime_error, log); GET
             /__kody/dev/status returns build id + last error;
             \`--ready-file <path>\` writes { url, port, basePath, pid } once
             ready. \`kody dev fetch\` attaches to a running \`kody dev\` for
             the same package and target (\`--no-attach\` boots a one-shot
             server).
             Bundles with the same esbuild path as publish (\`local-bundle\`).
             Four surfaces: exports (\`execute --invoke ./export\` or
             \`--file\` against the local package), webhooks
             (\`kody dev webhook\`), schedules (\`kody dev job\` — runs once,
             never schedules locally), subscriptions
             (\`kody dev emit <event> --body event.json\`). \`kody dev check\`
             bundles + light publish validations without running (and fails
             when a bundle input is gitignored / untracked-ignored, since
             publish builds the git snapshot), then runs the server publish
             checks on the same tree (\`packageCheck\`, the checks publish
             runs, credential stamp gate included) with your login. The
             tree is uploaded once and checked in a durable run: phase and
             artifact chunk progress prints to stderr, and Ctrl-C cancels
             the run. Build Git-ignored \`kody.app.assets\` before checking.
             Check sends their paths, sizes and SHA-256 hashes. Publish
             uploads the files and verifies the pushed commit.
             \`--build local\` builds the publish targets locally with the
             publish-offload builder and runs the online publish checks while
             skipping the cloud artifact rebuild (matching \`package publish --build local\`).
             \`--offline\` skips the server checks and prints a warning.
             \`--debug\` prints the publish checks
             call to stderr: HTTP status, server error code, request id,
             time, and upload size. When the package uses credentialed
             fetch and \`.kody/mocks.ts\` is missing, check soft-suggests
             adding that file. A fetch that sends a non-literal body without
             \`x-kody-secret-resolution\` prints a WARNING and still passes. On
             \`--target mock\`, \`kody:@\` deps resolve from this package's
             exports, \`.kody/deps.json\` / \`package.json#kody.localDeps\`
             path maps, then published package-graph when a login/API token
             is available (storage/credentials stay on the mock; local-only
             deps need no login). Optional \`.kody/mocks.ts\` exports MSW
             \`handlers\` for outbound fetch mocking (local-dev hook / Node
             gateway; not a publish entrypoint; ignored on
             \`--target prod\`). Git-tracked files under \`.kody/\` still
             ship in the published source snapshot — gitignore local-only
             mocks/deps maps (or \`git rm --cached\` if already tracked).
             \`createAuthenticatedFetch\`, \`credential().fetch\`,
             \`gatewayFetch\`, and \`gatewayFetchStream\` all match against
             the handlers. Unmocked requests fail closed with a
             ready-to-paste MSW handler stub pointing at
             \`.kody/mocks.ts\`. Share previews are out of scope.

  kody app check
             Optional quality check for a package app. Renders the
             \`kody dev\` preview already running for the package (started
             without \`--port\`, same target and org), or starts its own
             when none is running. Renders it in Chromium at desktop and
             mobile sizes in light and dark, and runs axe-core and
             Lighthouse. Writes \`app-check.md\` (short summary for agents)
             and \`app-check.json\` (full results) to
             \`<package>/.kody/app-check/\` (or \`--out <dir>\`). Pass or fail
             is in the report; the command exits non-zero only when the
             preview or browser cannot start, or when the package does not
             build (it prints the build error instead of auditing the
             build-error page). The first run installs
             Playwright, axe-core, and Lighthouse into the Kody cache
             (\`KODY_CACHE_DIR\`) and Chromium into the Playwright
             browsers folder, and reuses them after that. Run it
             during development. See guide:agent_wiki_building_apps.
             Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions.

  kody app fetch
             Call a hosted package app you can run, as you: one HTTP request
             through the Kody API (\`appFetch\`), answered with the app's
             status and body. Name the app as \`@org/app\` or by its hosted
             URL; apps shared with you from other orgs work too. This is a
             real visit with real side effects. Your token goes to the Kody
             API only, never to the app's hosted URL. If the app needs your
             one-time confirmation, the error gives the link to open. The
             body prints to stdout (up to 102400 bytes); \`--out <file>\`
             writes up to 10 MB to a file.

  kody app list
             List the package apps you can run, across your orgs and apps
             shared with you. \`--org <slug>\` lists one org only.

  kody app open-link
             Print a one-time link that opens a hosted package app in a
             browser as you (\`appOpenLink\`), for an agent that needs the
             app in its own browser. The link works once, within 5 minutes,
             and signs that browser in to that one app for 60 minutes with
             the same access as \`kody app fetch\`. It is not a Kody
             sign-in, and your token never goes to the app's hosted URL.

  kody billing checkout-link
             Print a kody.codes link that starts Pro checkout for an org
             (\`billingCheckoutLink\`). Whoever opens it signs in, needs to
             be an owner or billing admin, and pays on Stripe. Prints the
             reason and exits 1 when checkout does not apply. Start checkout
             from the organization billing page to enter a promo code.

  kody billing manage-link
             Print the link to an org's billing page (\`billingManageLink\`),
             where a person changes or cancels a paid plan or switches from
             an older plan to current Pro. No checkout, no promo.

Environment:
  KODY_MCP_URL        Override the default MCP URL (${defaultMcpUrl})
  ${orgEnvVar}             Default org slug for org-scoped commands (overridden by --org)
  ${apiTokenEnvVar}      Scoped API token for token-auth search / whoami / api / execute
  KODY_API_URL        Override the Kody API URL (${defaultApiUrl})
  KODY_TARGET         Default \`prod\`|\`mock\` (overridden by --target)
  KODY_MOCK_SESSION_ID  Scratch storage key for --target mock (default: default)
  KODY_CACHE_DIR      Where local execute caches workerd (default: user cache dir)
  KODY_WORKERD_PATH   Use this workerd binary instead of the pinned download
`
}
