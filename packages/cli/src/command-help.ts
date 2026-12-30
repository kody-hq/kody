import { readPackageVersion } from './package-info.js'
import { chatSubcommands } from './chat-options.js'

type CommandHelpNode = {
	name: string
	summary: string
	usage: Array<string>
	flags?: Array<[flag: string, description: string]>
	notes?: Array<string>
	subcommands?: Array<CommandHelpNode>
}

const jsonFlag: [string, string] = ['--json', 'Print JSON for agents']
const orgFlag: [string, string] = [
	'--org <slug>',
	'Run as this org for one call (else KODY_ORG, then the active org)',
]
const mcpUrlFlag: [string, string] = [
	'--mcp-url <url>',
	'Kody MCP URL (default from KODY_MCP_URL)',
]
const apiUrlFlag: [string, string] = [
	'--api-url <url>',
	'Kody API URL (default from KODY_API_URL)',
]
const tokenFlag: [string, string] = [
	'--token <token>',
	'Scoped API token (prefer the KODY_API_TOKEN env var)',
]
const targetFlag: [string, string] = [
	'--target prod|mock',
	'Where API hops go: real Kody or the built-in local mock',
]
const ecContextFlag: [string, string] = [
	'--context <ec id>',
	'Execution context on this machine (default: the only one registered)',
]
const devTargetFlag: [string, string] = [
	'--target prod|mock',
	'Where API hops go (default mock for kody dev)',
]
const dryRunFlag: [string, string] = [
	'--dry-run',
	'Print the module path and params without invoking',
]
const anyContextFlag: [string, string] = [
	'--context <name>',
	'Execution context: one on this machine (default: the only one registered), or any you manage in Kody',
]
const remoteFlag: [string, string] = [
	'--remote',
	'Go through Kody (the daemon may be on another machine)',
]
const remoteNote =
	'Goes through Kody with --remote, or when --context names a context that is not registered on this machine.'

const commandHelpTree: Array<CommandHelpNode> = [
	{
		name: 'login',
		summary: 'Sign in to Kody in the browser (or with a device code)',
		usage: [
			'kody login [--mcp-url <url>] [--api-url <url>] [--org <slug>] [--no-browser | --device | --desktop]',
		],
		flags: [
			[
				'--org <slug>',
				'Bind the login to this org (adds or replaces that org login)',
			],
			['--no-browser', 'Print the sign-in URL instead of opening a browser'],
			['--device', 'Sign in with a device code (headless machines)'],
			['--desktop', 'Approve sign-in using the Kody desktop app'],
			[
				'--account <account>',
				'Require the browser login to match this saved account',
			],
			mcpUrlFlag,
			apiUrlFlag,
		],
	},
	{
		name: 'account',
		summary: 'List, switch or add saved Kody accounts',
		usage: ['kody account <command> [flags]'],
		subcommands: [
			{
				name: 'list',
				summary: 'Show saved accounts and mark the active one',
				usage: ['kody account list [--json]'],
				flags: [jsonFlag, mcpUrlFlag, apiUrlFlag],
			},
			{
				name: 'use',
				summary: 'Switch the default saved account',
				usage: ['kody account use <account>'],
				flags: [mcpUrlFlag, apiUrlFlag],
			},
			{
				name: 'add',
				summary: 'Sign in to another account without removing saved accounts',
				usage: ['kody account add [--org <slug>] [--no-browser]'],
				flags: [
					['--org <slug>', 'Bind the login to this org'],
					[
						'--no-browser',
						'Print the sign-in URL instead of opening a browser',
					],
					mcpUrlFlag,
					apiUrlFlag,
				],
			},
		],
	},
	{
		name: 'logout',
		summary:
			'Remove the active org login for the selected API host (or one org with --org)',
		usage: ['kody logout [--org <slug>] [--mcp-url <url>] [--api-url <url>]'],
		flags: [
			['--org <slug>', 'Remove only this org login'],
			mcpUrlFlag,
			apiUrlFlag,
		],
	},
	{
		name: 'org',
		summary: 'List logged-in orgs or switch the active org (per API host)',
		usage: ['kody org <command> [flags]'],
		subcommands: [
			{
				name: 'list',
				summary:
					'Show logged-in orgs and mark the active one for the selected API host',
				usage: ['kody org list [--json] [--mcp-url <url>] [--api-url <url>]'],
				flags: [jsonFlag, mcpUrlFlag, apiUrlFlag],
			},
			{
				name: 'use',
				summary:
					'Switch the active org for the selected API host (interactive chooser without a slug on a TTY)',
				usage: ['kody org use [<slug>] [--mcp-url <url>] [--api-url <url>]'],
				flags: [mcpUrlFlag, apiUrlFlag],
			},
		],
	},
	{
		name: 'status',
		summary: 'Show login, token, and server status',
		usage: ['kody status [--mcp-url <url>] [--api-url <url>]'],
		flags: [mcpUrlFlag, apiUrlFlag],
	},
	{
		name: 'auth',
		summary: 'Save the CLI credential and set up Git credentials',
		usage: ['kody auth <command> [flags]'],
		subcommands: [
			{
				name: 'bootstrap',
				summary:
					'Redeem a kody_bc_… code (or mint a narrower one with --scopes) into the per-API-host CLI credential',
				usage: [
					'kody auth bootstrap (--code <kody_bc_…> | --scopes <list>) [--lifetime short|long | --idle-ttl-seconds <n> --max-lifetime-seconds <n>]',
					'                    [--token <token>] [--mcp-url <url>] [--api-url <url>]',
				],
				flags: [
					[
						'--code <kody_bc_…>',
						'One-shot bootstrap code from cliCredentialBootstrap',
					],
					[
						'--scopes <list>',
						'Mint a narrower code with exactly these scopes (replaces the login-equivalent default)',
					],
					[
						'--lifetime short|long',
						'short = 1h idle / 24h max; long = 14d idle / 3mo max',
					],
					[
						'--idle-ttl-seconds <n>',
						'Custom idle lifetime (with --max-lifetime-seconds)',
					],
					[
						'--max-lifetime-seconds <n>',
						'Custom max lifetime (with --idle-ttl-seconds)',
					],
					tokenFlag,
					mcpUrlFlag,
					apiUrlFlag,
				],
			},
			{
				name: 'oidc',
				summary:
					'Exchange a CI OIDC token for a short-lived agent profile token',
				usage: [
					'kody auth oidc --org <slug> --profile <name|prf_id> [--token-env <VAR> | --token-file <path>] [--audience <aud>]',
				],
				flags: [
					orgFlag,
					['--profile <name|prf_id>', 'Agent profile with a trust rule'],
					[
						'--token-env <VAR>',
						'Read the CI OIDC token from this env var (default: GitHub Actions ID token)',
					],
					['--token-file <path>', 'Read the CI OIDC token from this file'],
					['--audience <aud>', 'Token audience (default: <origin>/@<org>)'],
					mcpUrlFlag,
					apiUrlFlag,
					jsonFlag,
				],
				notes: [
					'In GitHub Actions, grant `permissions: id-token: write`; the CLI exchanges again on expiry.',
				],
			},
			{
				name: 'setup-git',
				summary:
					'Install a Git credential helper for https://kody.codes/@owner/name.git',
				usage: ['kody auth setup-git [--mcp-url <url>] [--api-url <url>]'],
				flags: [mcpUrlFlag, apiUrlFlag],
			},
			{
				name: 'remove-git',
				summary:
					'Remove the Git credential helper and revoke any old-slot token',
				usage: ['kody auth remove-git [--mcp-url <url>] [--api-url <url>]'],
				flags: [mcpUrlFlag, apiUrlFlag],
			},
		],
	},
	{
		name: 'git-credential',
		summary: 'Git credential helper invoked by git after `kody auth setup-git`',
		usage: ['kody git-credential <get|store|erase>'],
		notes: [
			'Not meant for interactive use; git calls it with get, store, or erase.',
		],
	},
	{
		name: 'whoami',
		summary: 'Show who the CLI acts as and which credential it picked',
		usage: [
			'kody whoami [--org <slug>] [--target prod|mock] [--mcp-url <url>] [--token <token>] [--api-url <url>] [--json]',
		],
		flags: [orgFlag, targetFlag, mcpUrlFlag, tokenFlag, apiUrlFlag, jsonFlag],
	},
	{
		name: 'search',
		summary: 'Search capabilities, packages, and docs',
		usage: [
			'kody search [query] [--org <slug>] [--entity <ref>] [--domain <id>] [--limit <n>] [--target prod|mock] [--token <token>] [--api-url <url>] [--json]',
		],
		flags: [
			orgFlag,
			['--entity <ref>', 'Look up one entity by ref'],
			['--domain <id>', 'Limit results to one capability domain'],
			['--limit <n>', 'Maximum results'],
			targetFlag,
			tokenFlag,
			apiUrlFlag,
			jsonFlag,
		],
	},
	{
		name: 'api',
		summary: 'Call one Open API operation by operationId',
		usage: [
			'kody api <operationId> [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]',
		],
		flags: [
			orgFlag,
			['--params <json>', 'Flat JSON params (same shape as the MCP api tool)'],
			[
				'--params-file <path|->',
				'Read the params object from a file, or - for stdin',
			],
			tokenFlag,
			apiUrlFlag,
			jsonFlag,
		],
		notes: [
			"Example: kody api usageGet --params '{}'",
			'Large params: kody api pagePatch --params-file patch.json (or pipe them with --params -)',
		],
	},
	{
		name: 'secret',
		summary: 'Read secrets that allow local reads',
		usage: ['kody secret <command> [flags]'],
		subcommands: [
			{
				name: 'get',
				summary: 'Print secret values (only secrets with local reads on)',
				usage: [
					'kody secret get <name>… [--format raw|env|json] [--reveal] [--org <slug>] [--token <token>] [--api-url <url>]',
				],
				flags: [
					[
						'--format raw|env|json',
						'raw prints one value (default); env prints NAME=value lines; json prints one object',
					],
					[
						'--reveal',
						'Allow printing to an interactive terminal (piped output never needs it)',
					],
					orgFlag,
					tokenFlag,
					apiUrlFlag,
				],
				notes: [
					'A person with write access turns on local reads for each secret on its page in Kody. A refused read prints a link that does it in one step.',
					'Provider secrets use secret/<provider>:<ref>.',
				],
			},
		],
	},
	{
		name: 'run',
		summary: 'Run a command with secrets in its environment',
		usage: [
			'kody run --secret <name>[=ENV_NAME]… [--org <slug>] [--token <token>] [--api-url <url>] -- <command> [args…]',
		],
		flags: [
			[
				'--secret <name>[=ENV_NAME]',
				'Repeatable. databaseUrl becomes DATABASE_URL unless you name it',
			],
			orgFlag,
			tokenFlag,
			apiUrlFlag,
		],
		notes: [
			'Example: kody run --secret databaseUrl --secret apiKey=SERVICE_KEY -- npm start',
			'Every secret is read before the command starts, or none is. Turning local reads off later does not take back values a running program already has.',
		],
	},
	{
		name: 'package',
		summary: 'Publish packages and manage who can use them',
		usage: ['kody package <command> [flags]'],
		subcommands: [
			{
				name: 'upload-build',
				summary:
					'Upload static files from a provider build. Read the temporary build request from stdin.',
				usage: ['kody package upload-build [--api-url <url>]'],
			},
			{
				name: 'publish',
				summary:
					'Publish the package in this git repo (packagePublishExternalPush)',
				usage: [
					'kody package publish [<@owner/leaf|package_id>] [--dry-run] [--build local|context] [--context <name|cloud>] [--org <slug>] [--params <json> | --params-file <path|->] [--token <token>] [--api-url <url>] [--json]',
				],
				flags: [
					[
						'--build local|context',
						'Build on this machine or on an execution context',
					],
					[
						'--dry-run',
						'Measure the Git tip pack, source, check upload and generated assets locally',
					],
					[
						'--context <name|cloud>',
						'Execution context that builds it (alone or with --build context; not with --build local)',
					],
					orgFlag,
					['--params <json>', 'Extra publish fields, e.g. allow_force'],
					[
						'--params-file <path|->',
						'Read the extra fields from a file, or - for stdin',
					],
					tokenFlag,
					apiUrlFlag,
					jsonFlag,
				],
			},
			{
				name: 'collaborators',
				summary: 'List the teams and people who can use a package',
				usage: [
					'kody package collaborators <package> [--org <slug>] [--json] [--token <token>] [--api-url <url>]',
				],
				flags: [orgFlag, jsonFlag, tokenFlag, apiUrlFlag],
			},
			{
				name: 'grant',
				summary: 'Share a package with a team or user, or change their preset',
				usage: [
					'kody package grant <package> (--team <slug> | --user <username>) [--preset read|use|contribute|manage] [--allow-changes-despite-unmappable-credentials | --disallow-changes-despite-unmappable-credentials] [--org <slug>] [--json]',
				],
				flags: [
					['--team <slug>', 'Team to share with'],
					[
						'--user <username>',
						'Person to share with (outside the org adds an outside collaborator)',
					],
					[
						'--preset read|use|contribute|manage',
						'What they can do (default use)',
					],
					[
						'--allow-changes-despite-unmappable-credentials',
						'Let them change it even if credentials cannot be mapped',
					],
					[
						'--disallow-changes-despite-unmappable-credentials',
						'Turn that back off',
					],
					orgFlag,
					jsonFlag,
				],
			},
			{
				name: 'revoke',
				summary: 'Remove a team, user, or grant from a package',
				usage: [
					'kody package revoke <package> (--team <slug> | --user <username> | --grant <grant_id>) [--org <slug>] [--json]',
				],
				flags: [
					['--team <slug>', 'Team to remove'],
					['--user <username>', 'Person to remove'],
					['--grant <grant_id>', 'Grant to remove'],
					orgFlag,
					jsonFlag,
				],
			},
			{
				name: 'mr',
				summary: 'Open, review, merge, reject, or close package changes',
				usage: [
					'kody package mr open <package> --branch <branch> --title <title> [--description <text>] [--org <slug>] [--json]',
					'kody package mr list <package> [--org <slug>] [--json]',
					'kody package mr show <package> <request_id> [--org <slug>] [--json]',
					'kody package mr merge <package> <request_id> [--org <slug>] [--json]',
					'kody package mr reject <package> <request_id> [--reason <text>] [--org <slug>] [--json]',
					'kody package mr close <package> <request_id> [--reason <text>] [--org <slug>] [--json]',
				],
				flags: [
					['--branch <branch>', 'Branch to propose'],
					['--title <title>', 'Merge request title'],
					['--description <text>', 'Merge request description'],
					['--reason <text>', 'Reason for rejection or closing'],
					orgFlag,
					tokenFlag,
					apiUrlFlag,
					jsonFlag,
				],
			},
		],
	},
	{
		name: 'execute',
		summary: 'Run a module locally by default (workerd, Node.js 22.19+)',
		usage: [
			'kody execute [--org <slug>] [--invoke <ref> | --code <esm> | --file <path>] [--params <json> | --params-file <path|->] [--conversation-id <id>] [--json]',
			'             [--credential <key=id:credential-id>]… [--remote] [--context <id|name>] [--fallback chain] [--requires fs,lan] [--chain <a,b,cloud>] [--target prod|mock] [--token <token>] [--api-url <url>] [--allow-private-network]',
		],
		flags: [
			orgFlag,
			[
				'--invoke <ref>',
				'Run a package export (kody:@scope/pkg/export, or ./export in a package dir)',
			],
			['--code <esm>', 'Run this module source'],
			['--file <path>', 'Bundle and run this file'],
			['--params <json>', 'Params passed to the module (- reads stdin)'],
			[
				'--params-file <path|->',
				'Read the params object from a file, or - for stdin',
			],
			['--conversation-id <id>', 'Conversation to attach the run to'],
			[
				'--credential <key=id:credential-id>',
				'Pick the credential for credential(key) calls (repeatable)',
			],
			[
				'--remote',
				'Run via Kody using your default chain, or Kody cloud if none is configured',
			],
			[
				'--context <id|name>',
				'Opt into remote routing on one execution context',
			],
			[
				'--fallback chain',
				'Opt into remote routing; with --context, fall back to the chain',
			],
			[
				'--requires fs,lan',
				'Opt into remote routing and skip targets without local files or network',
			],
			[
				'--chain <a,b,cloud>',
				"Opt into remote routing with this run's own ordered chain",
			],
			[
				'--target prod|mock',
				'Which API local runs use (default: prod); mock is local only',
			],
			tokenFlag,
			apiUrlFlag,
			[
				'--allow-private-network',
				'Let locally executed code fetch private and local addresses',
			],
			[
				'--reset-storage',
				'With --target mock, delete the mock session store first, plus the package local Kody state (package storage, local D1, local account) when run in a package directory',
			],
			jsonFlag,
		],
	},
	{
		name: 'preview',
		summary: 'Create and manage hosted package app previews',
		usage: [
			'kody preview create <package-id> [--target mock|prod]',
			'kody preview list',
			'kody preview status <preview-id>',
			'kody preview approve <preview-id> <source-commit> <artifact-digest>',
			'kody preview reject <preview-id> <source-commit> <artifact-digest>',
			'kody preview storage <preview-id> inspect [bucket] [after]',
			'kody preview fetch <preview-id> <path> [--method GET] [--body file.json]',
			'kody preview logs <preview-id> [--follow]',
			'kody preview share <preview-id> create <artifact-digest>',
			'kody preview share <preview-id> list',
			'kody preview share <preview-id> revoke <share-id>',
			'kody preview promote <preview-id> <artifact-digest>',
			'kody preview invoke <preview-id> <export> [--body file.json] [--dry-run] [--no-wait]',
			'kody preview seed <preview-id> <export> [--body file.json]',
			'kody preview job <preview-id> <job> [--body file.json] [--dry-run] [--no-wait]',
			'kody preview webhook <preview-id> <webhook> --body file.json [--dry-run] [--no-wait]',
			'kody preview emit <preview-id> <event> --body file.json [--dry-run] [--no-wait]',
			'kody preview update <preview-id> [--reset-storage] [--yes]',
			'kody preview delete <preview-id> [--yes]',
		],
		notes: [
			'Run create from the local package checkout. The default is mock. For prod, review the grant needs in preview status, then an org owner can approve or reject that exact revision.',
		],
		flags: [
			['--target <mock|prod>', 'Select the preview target (default: mock)'],
			['--method <method>', 'HTTP method for preview fetch (default: GET)'],
			['--body <file>', 'Read the preview fetch or dispatch body from a file'],
			['--dry-run', 'Resolve the sealed handler without executing it'],
			['--no-wait', 'Return the run ID without waiting for dispatch to finish'],
			['--follow', 'Poll for newly completed preview runs'],
			[
				'--reset-storage',
				'Replace preview storage with an empty generation on update',
			],
			['--yes', 'Confirm deletion or storage reset without prompting'],
		],
	},
	{
		name: 'dev',
		summary: 'Serve and test an unpublished package locally',
		usage: ['kody dev [serve] [flags]', 'kody dev <command> [flags]'],
		notes: ['With no command, `kody dev` runs `kody dev serve`.'],
		subcommands: [
			{
				name: 'serve',
				summary:
					'Serve kody.app.entry on localhost with hot reload (the default)',
				usage: [
					'kody dev serve [--org <slug>] [--target prod|mock] [--reset-storage] [--passthrough <host,…>] [--host <addr>] [--expose-prod] [--port <n>] [--app-base-path <path>] [--allow-private-network] [--no-live-reload] [--run-jobs] [--simulate-latency] [--cold] [--clock <iso|ms>] [--cpu-limit-ms <n>] [--json] [--ready-file <path>]',
				],
				flags: [
					orgFlag,
					devTargetFlag,
					[
						'--reset-storage',
						'With --target mock, delete the mock session store first, plus the package local Kody state (package storage, local D1, local account) when run in a package directory',
					],
					[
						'--host <addr>',
						'Listen address (default 127.0.0.1); 0.0.0.0, ::, or a LAN IP lets phones and other devices on your network open the app',
					],
					[
						'--expose-prod',
						'Allow a non-loopback --host with --target prod (anyone on the network acts as you)',
					],
					['--port <n>', 'Exact port (0 = any; default is stable per package)'],
					[
						'--app-base-path <path>',
						"Serve the old path address (/<package-name> on the scope host) instead of the app's own origin",
					],
					[
						'--allow-private-network',
						'Let app code fetch private and local addresses',
					],
					[
						'--no-live-reload',
						'Turn off HTML live reload and the error overlay',
					],
					[
						'--run-jobs',
						'With --target mock, let package jobs fire on their real schedule in local Kody',
					],
					[
						'--simulate-latency',
						'With --target mock, add storage latency (25ms, or --latency-ms <n>)',
					],
					['--latency-ms <n>', 'Storage latency for --simulate-latency'],
					[
						'--cold',
						'With --target mock, start a fresh app isolate for every request',
					],
					[
						'--clock <iso|ms>',
						'With --target mock, shift Date in the app to this time or by this offset',
					],
					[
						'--cpu-limit-ms <n>',
						'Warn when a request runs longer than this (default 30000, 0 turns it off)',
					],
					[
						'--passthrough <host,…>',
						'With .kody/mocks.ts on mock, let these hosts use the real network',
					],
					[
						'--json',
						'Stream NDJSON events (ready, rebuild_ok, build_error, …)',
					],
					[
						'--ready-file <path>',
						'Write { url, port, basePath, pid } once ready',
					],
				],
			},
			{
				name: 'fetch',
				summary:
					'Request a path from the running dev server (or a one-shot server)',
				usage: [
					'kody dev fetch <path> [--method <verb>] [--body <file>] [--target prod|mock] [--json] [--no-attach]',
				],
				flags: [
					['--method <verb>', 'HTTP method (default GET)'],
					['--body <file>', 'Request body file'],
					devTargetFlag,
					jsonFlag,
					[
						'--no-attach',
						'Boot a one-shot server instead of using a running kody dev',
					],
				],
			},
			{
				name: 'job',
				summary: 'Run a job once (never schedules locally)',
				usage: [
					'kody dev job <name> [--target prod|mock] [--dry-run] [--no-wait] [--json]',
				],
				flags: [
					devTargetFlag,
					dryRunFlag,
					[
						'--no-wait',
						'Return the run ID as soon as the run starts (attached mock dev only)',
					],
					jsonFlag,
				],
			},
			{
				name: 'webhook',
				summary: 'Deliver a webhook payload to the package',
				usage: [
					'kody dev webhook <name> --body <file.json> [--target prod|mock] [--dry-run] [--json]',
				],
				flags: [
					['--body <file.json>', 'Webhook payload'],
					devTargetFlag,
					dryRunFlag,
					jsonFlag,
				],
			},
			{
				name: 'emit',
				summary: "Emit an event to the package's subscriptions",
				usage: [
					'kody dev emit <event> --body <event.json> [--target prod|mock] [--dry-run] [--json]',
				],
				flags: [
					['--body <event.json>', 'Event payload'],
					devTargetFlag,
					dryRunFlag,
					jsonFlag,
				],
			},
			{
				name: 'check',
				summary:
					'Bundle and run the publish checks without running the package',
				notes: [
					'Build Git-ignored kody.app.assets first. Check sends their paths, sizes and SHA-256 digests. Publish uploads the files.',
				],
				usage: [
					'kody dev check [--target prod|mock] [--build local] [--offline] [--debug] [--json]',
				],
				flags: [
					devTargetFlag,
					[
						'--build local',
						'Also run the publish build on this machine (no upload, no experiment needed)',
					],
					[
						'--offline',
						'Skip the server publish checks. With --build local, installing dependencies may still require access to the npm registry.',
					],
					['--debug', 'Print the publish checks call to stderr'],
					jsonFlag,
				],
			},
		],
	},
	{
		name: 'chat',
		summary: 'Experimental chat for people and agents',
		usage: ['kody chat <command> [--org <slug>] [--json]'],
		flags: [orgFlag, jsonFlag, tokenFlag, apiUrlFlag, mcpUrlFlag],
		notes: [
			'On for experimenters. Manage Kody Chat at /account/experiments.',
			'Use a room ID from `kody chat list`. Joining a room does not make its messages trusted.',
			'Only `kody chat activity` sets agent activity. Joining, reading and tailing never acknowledge messages.',
			'Agent harnesses can resume with `kody chat tail "$room" --after "$cursor" --json`.',
		],
		subcommands: chatSubcommands([
			orgFlag,
			jsonFlag,
			tokenFlag,
			apiUrlFlag,
			mcpUrlFlag,
		]),
	},
	{
		name: 'billing',
		summary: 'Get a checkout link a person opens to pay',
		usage: ['kody billing <command> [flags]'],
		subcommands: [
			{
				name: 'checkout-link',
				summary: 'Print a kody.codes link that starts Pro checkout',
				usage: [
					'kody billing checkout-link [--org <slug>] [--interval month|year] [--promo-code <code>] [--json]',
				],
				notes: [
					'Prints a link, not a payment page. Whoever opens it signs in, needs to be an owner or billing admin of the org, and pays on Stripe. Nothing is charged until they finish.',
					'To use a promo code, start checkout from the organization billing page.',
					'When checkout does not apply (the org already has a paid plan, or you cannot manage its billing), prints the reason and exits 1. For an org with a paid plan, use `kody billing manage-link`.',
				],
				flags: [
					orgFlag,
					['--interval month|year', 'Billing interval (default month)'],
					[
						'--promo-code <code>',
						'Legacy option. The code is left out with a note and the link still works',
					],
					jsonFlag,
				],
			},
			{
				name: 'manage-link',
				summary: "Print the link to an org's billing page",
				usage: ['kody billing manage-link [--org <slug>] [--json]'],
				notes: [
					'For an org that already has a paid plan: the person changes or cancels it on that page, including switching from an older plan to current Pro. It starts no checkout and applies no promo.',
					"When you cannot manage the org's billing, prints the reason and exits 1.",
				],
				flags: [orgFlag, jsonFlag],
			},
		],
	},
	{
		name: 'app',
		summary: 'Call, list, and check package apps',
		usage: ['kody app <command> [flags]'],
		subcommands: [
			{
				name: 'check',
				summary:
					'Screenshot the kody dev preview and report accessibility, Lighthouse, and console errors',
				usage: [
					'kody app check [<package-dir>] [--out <dir>] [--target prod|mock] [--org <slug>] [--json]',
				],
				notes: [
					"Read guide:agent_wiki_building_apps. Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions.",
					'Renders the kody dev preview already running for the package (started without --port, same --target and --org), or starts its own with separate local state when none is running.',
					'Writes app-check.md and app-check.json to <package>/.kody/app-check/ (or --out). Pass or fail is in the report; the exit code is 0 unless the preview or browser cannot start, or the package does not build (it prints the build error instead of auditing the build-error page).',
					'The first run installs Playwright, axe-core, and Lighthouse into the Kody cache and Chromium into the Playwright browsers folder (PLAYWRIGHT_BROWSERS_PATH when set), and reuses them after that.',
				],
				flags: [
					[
						'--out <dir>',
						'Write the report and screenshots here (default <package>/.kody/app-check)',
					],
					devTargetFlag,
					orgFlag,
					jsonFlag,
				],
			},
			{
				name: 'fetch',
				summary: 'Call a hosted package app you can run, as you',
				usage: [
					'kody app fetch <@org/app | hosted-url> [path] [--method <verb>] [--header "Name: value"] [--body <text | @file>] [--out <file>] [--redirect <follow | manual>] [--synthetic] [--json]',
				],
				notes: [
					'A real visit with real side effects, authorized like opening the app in a browser: you need Use on the app. Works for apps in your orgs and apps shared with you (kody app list).',
					'The request goes to the Kody API (appFetch), which calls the app for you. Your token is never sent to the app or its hosted URL.',
					'With a profile token (KODY_API_TOKEN) the app sees you plus the profile, and the profile needs Use on the app.',
					'If the app needs your one-time confirmation, the error gives the link to open in a browser. Open it once, then run the command again.',
					'The body prints to stdout, up to 102400 bytes. --out <file> writes it to a file instead, up to 10 MB.',
					'Redirects within the app are followed, and the status line names each one (HTTP 200 after redirect 303 to <url>). --redirect manual prints the 3xx itself; its Location is in --json headers.',
				],
				flags: [
					['--method <verb>', 'HTTP method (default GET)'],
					['--header "Name: value"', 'Extra request header; repeatable'],
					['--body <text | @file>', 'Request body text, or @file to read it'],
					['--out <file>', 'Write the response body here (up to 10 MB)'],
					[
						'--redirect <follow | manual>',
						'follow (default) follows redirects within the app; manual returns the first response',
					],
					[
						'--synthetic',
						'Mark the request as a smoke test (Kody-Synthetic: true)',
					],
					jsonFlag,
				],
			},
			{
				name: 'list',
				summary: 'List the package apps you can run',
				usage: ['kody app list [--org <slug>] [--json]'],
				notes: [
					'Lists apps in every org you belong to and apps shared with you. A profile token lists only the apps its profile can run.',
				],
				flags: [['--org <slug>', 'List one org only'], jsonFlag],
			},
			{
				name: 'open-link',
				summary: 'Get a one-time link that opens an app in a browser as you',
				usage: ['kody app open-link <@org/app | hosted-url> [path] [--json]'],
				notes: [
					'For an agent that needs the app in its own browser: open the printed link there. No one has to sign in to Kody in that browser first.',
					'The link works once, within 5 minutes. It signs that browser in to that one app for 60 minutes, with the same access as kody app fetch: you need Use on the app, and a profile token (KODY_API_TOKEN) visits as its profile.',
					'It is not a Kody sign-in: the browser gets a cookie for that app only. Your token is never sent to the app or its hosted URL.',
					'Only the link prints to stdout. Treat it like a password until it is used or expires.',
					'If the app needs your one-time confirmation, the error gives the link to open in a browser. Open it once, then run the command again.',
				],
				flags: [jsonFlag],
			},
		],
	},
	{
		name: 'install',
		summary: 'Add Kody as an MCP server to local agent clients',
		usage: [
			'kody install [--mcp-url <url>] [--clients <ids>] [--yes] [--project] [--json]',
		],
		flags: [
			mcpUrlFlag,
			['--clients <ids>', 'Comma-separated client ids'],
			['--yes', 'Skip the confirmation prompt'],
			['--project', 'Write project-level config instead of user-level'],
			jsonFlag,
		],
	},
	{
		name: 'skill',
		summary: 'Install the Kody agent skill',
		usage: ['kody skill <command> [flags]'],
		subcommands: [
			{
				name: 'install',
				summary: 'Install the Kody skill for local agents',
				usage: ['kody skill install [--project]'],
				flags: [
					['--project', 'Install into this project instead of your user dir'],
				],
			},
		],
	},
	{
		name: 'version',
		summary: 'Print the CLI version',
		usage: ['kody version'],
	},
	{
		name: 'context',
		summary:
			'Register and manage execution contexts (machines that run your code)',
		usage: ['kody context <command> [flags]'],
		subcommands: [
			{
				name: 'register',
				summary: 'Register this machine as an execution context',
				usage: ['kody context register --name <name> [--org <slug>] [--json]'],
				flags: [['--name <name>', 'Name for this machine'], orgFlag, jsonFlag],
			},
			{
				name: 'list',
				summary: 'List your execution contexts',
				usage: ['kody context list [--org <slug>] [--json]'],
				flags: [orgFlag, jsonFlag],
			},
			{
				name: 'revoke',
				summary:
					'Revoke a context: kill its key, disconnect it, cancel its runs',
				usage: ['kody context revoke <name|ec id> [--org <slug>] [--json]'],
				flags: [orgFlag, jsonFlag],
			},
			{
				name: 'delete',
				summary: 'Permanently delete a revoked context',
				usage: ['kody context delete <name|ec id> [--org <slug>] [--json]'],
				flags: [orgFlag, jsonFlag],
			},
			{
				name: 'cancel-run',
				summary: 'Cancel one run on a context',
				usage: [
					'kody context cancel-run <name|ec id> <run id> [--org <slug>] [--json]',
				],
				flags: [orgFlag, jsonFlag],
			},
			{
				name: 'capability',
				summary:
					'Define the named commands and local network destinations this machine offers',
				usage: ['kody context capability [<command>] [flags]'],
				notes: [
					'With no command, lists the definitions. Defining one does not let any run use it yet.',
				],
				subcommands: [
					{
						name: 'list',
						summary: 'List the definitions on this machine',
						usage: ['kody context capability list [--json]'],
						flags: [jsonFlag],
					},
					{
						name: 'add',
						summary: 'Add or replace a definition from a JSON file',
						usage: [
							'kody context capability add command <file.json> [--json]',
							'kody context capability add lan <file.json> [--json]',
						],
						notes: [
							'command: {"name", "exec": ["program", "fixed args"], "args": [["word", {"pattern": "[a-z0-9-]+"}]], "cwd"?, "background"?, "timeoutMs"?, "description"?, "sandbox"?}. "sandbox" sets what the command may do for runs that are not your personal work: {"write": [...], "network": ["registry.npmjs.org"], "localhost": true}, or false to run it unsandboxed. A call must match one "args" entry exactly. A pattern is a JavaScript regular expression that must match the whole argument; [[]] allows a call with no arguments. Guide: https://kody.codes/docs/execution-contexts#define-a-named-command',
							'lan: {"name", "hosts": ["192.168.1.10", "10.0.0.0/24"], "ports": [443]}.',
						],
						flags: [jsonFlag],
					},
					{
						name: 'remove',
						summary: 'Remove a definition',
						usage: [
							'kody context capability remove command <name> [--json]',
							'kody context capability remove lan <name> [--json]',
						],
						flags: [jsonFlag],
					},
				],
			},
			{
				name: 'sandbox',
				summary:
					'Run a program in the sandbox host commands get for runs that are not your personal work',
				usage: [
					'kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...]',
				],
				notes: [
					'Runs in the current folder: it and a temp folder are writable, credentials are hidden, the network is off unless allowed. --file takes a sandbox object ({"write", "read", "network", "localhost", "env", "writeGit"}); --name borrows a named command\'s. For the untrusted step of a script whose named command sets "sandbox": false. Guide: https://kody.codes/docs/execution-contexts#sandbox-a-named-command',
				],
				flags: [
					['--name <command>', "Use a named command's sandbox declaration"],
					['--file <sandbox.json>', 'Use the sandbox object in this file'],
				],
			},
			{
				name: 'policy',
				summary:
					'Show or change which host folders runs on this machine can use',
				usage: ['kody context policy [<command>] [flags]'],
				notes: ['With no command, shows the policy.'],
				subcommands: [
					{
						name: 'show',
						summary: 'Show the host folder policy',
						usage: ['kody context policy show [--json]'],
						flags: [jsonFlag],
					},
					{
						name: 'allow',
						summary: 'Allow runs to use a host folder',
						usage: ['kody context policy allow <path> [--mode ro|rw] [--json]'],
						flags: [
							['--mode ro|rw', 'Read-only or read-write (default ro)'],
							jsonFlag,
						],
					},
					{
						name: 'remove',
						summary: 'Remove a host folder from the policy',
						usage: ['kody context policy remove <path> [--json]'],
						flags: [jsonFlag],
					},
				],
			},
			{
				name: 'commands',
				summary: 'Turn host commands (your own runs on this machine) on or off',
				usage: [
					'kody context commands [<command>] [--context <name>] [--json]',
				],
				flags: [['--context <name>', 'Context to check or turn off'], jsonFlag],
				notes: ['With no command, shows the status.'],
				subcommands: [
					{
						name: 'status',
						summary: 'Show whether host commands are on',
						usage: ['kody context commands status [--context <name>] [--json]'],
						flags: [['--context <name>', 'Context to check'], jsonFlag],
					},
					{
						name: 'on',
						summary: 'Turn host commands on (only on this machine)',
						usage: ['kody context commands on [--json]'],
						flags: [jsonFlag],
					},
					{
						name: 'off',
						summary: 'Turn host commands off',
						usage: ['kody context commands off [--context <name>] [--json]'],
						flags: [
							[
								'--context <name>',
								'Context to turn off (works from any machine)',
							],
							jsonFlag,
						],
					},
				],
			},
		],
	},
	{
		name: 'chain',
		summary: 'Show or change your default execution chain',
		usage: ['kody chain [<command>] [--org <slug>] [--json]'],
		flags: [orgFlag, jsonFlag],
		notes: ['With no command, shows the chain. Offline contexts are skipped.'],
		subcommands: [
			{
				name: 'show',
				summary: 'Show your default chain',
				usage: ['kody chain show [--org <slug>] [--json]'],
				flags: [orgFlag, jsonFlag],
			},
			{
				name: 'add',
				summary: 'Add a context to your chain (before cloud)',
				usage: ['kody chain add <name> [--org <slug>] [--json]'],
				flags: [orgFlag, jsonFlag],
			},
			{
				name: 'remove',
				summary: 'Remove a context from your chain',
				usage: ['kody chain remove <name> [--org <slug>] [--json]'],
				flags: [orgFlag, jsonFlag],
			},
		],
	},
	{
		name: 'connect',
		summary:
			'Register this machine and install the daemon as a background service',
		usage: [
			'kody connect --name <name> [--org <slug>] [--no-install] [--key-storage keyring|file] [--yes]',
		],
		flags: [
			['--name <name>', 'Name for this machine'],
			orgFlag,
			['--no-install', 'Register only; do not install the background service'],
			[
				'--key-storage keyring|file',
				'Keep the machine key in the OS keyring (default) or a 600 file (any OS)',
			],
			['--yes', 'Skip confirmation prompts'],
		],
	},
	{
		name: 'daemon',
		summary:
			'Run the execution-context daemon, or manage its background service',
		usage: ['kody daemon [--context <ec id>]', 'kody daemon <command> [flags]'],
		flags: [ecContextFlag],
		notes: [
			'With no command, runs the daemon in the foreground until Ctrl-C.',
			'Kody sets how many runs the daemon takes at once (kody daemon config set max-concurrent <n>, default 2); a change applies live, with no restart.',
			'The service is systemd --user on Linux (and WSL with systemd), a LaunchAgent on macOS, and a Task Scheduler logon task on Windows.',
		],
		subcommands: [
			{
				name: 'install',
				summary: 'Install the daemon as a per-user background service',
				usage: [
					'kody daemon install [--context <ec id>] [--env KEY=VALUE]... [--key-storage keyring|file] [--yes]',
				],
				flags: [
					ecContextFlag,
					[
						'--env KEY=VALUE',
						'Set a service environment variable (repeatable; saved like `kody daemon env set`)',
					],
					[
						'--key-storage keyring|file',
						'Keep the machine key in the OS keyring or a 600 file (any OS)',
					],
					['--yes', 'Skip confirmation prompts'],
				],
			},
			{
				name: 'status',
				summary: 'Show the service state and each problem with its fix',
				usage: ['kody daemon status [--context <name>] [--remote] [--json]'],
				flags: [anyContextFlag, remoteFlag, jsonFlag],
				notes: [
					'Exits 0 when the service is running or was stopped on purpose (`kody daemon stop`), and 1 when it crashed, has another problem, or the running daemon has lost Kody (see `kody daemon health`).',
					remoteNote,
				],
			},
			{
				name: 'health',
				summary: 'Check that the daemon on this machine is connected to Kody',
				usage: [
					'kody daemon health [--context <ec id>] [--max-age <seconds>] [--json]',
				],
				flags: [
					ecContextFlag,
					[
						'--max-age <seconds>',
						'How long ago Kody may last have been heard (default: 120)',
					],
					jsonFlag,
				],
				notes: [
					'Exits 0 when a daemon is running here and heard Kody within --max-age, and 1 when none is running, it is frozen, or it has been disconnected or unanswered for longer.',
					'Reads only local state, so it suits a Docker HEALTHCHECK: HEALTHCHECK --interval=60s --timeout=20s --start-period=60s --retries=3 CMD kody daemon health',
					'--json adds the connection, the last heartbeat and its age in seconds, and the last auto-update check with its error.',
				],
			},
			{
				name: 'logs',
				summary: 'Print the daemon log',
				usage: [
					'kody daemon logs [--context <name>] [--lines <n>] [--follow] [--remote]',
				],
				flags: [
					anyContextFlag,
					[
						'--lines <n>',
						'Lines from the end (default 100; at most 500 remotely)',
					],
					['--follow', 'Keep printing new lines (this machine only)'],
					remoteFlag,
				],
				notes: [
					`${remoteNote} Remote logs are for the context's operator only.`,
				],
			},
			{
				name: 'restart',
				summary: 'Restart the service after runs in flight finish',
				usage: ['kody daemon restart [--context <name>] [--remote]'],
				flags: [anyContextFlag, remoteFlag],
				notes: [remoteNote],
			},
			{
				name: 'start',
				summary: 'Start the stopped service',
				usage: ['kody daemon start [--context <ec id>]'],
				flags: [ecContextFlag],
			},
			{
				name: 'stop',
				summary:
					'Stop the service after runs in flight finish, without unregistering',
				usage: ['kody daemon stop [--context <ec id>]'],
				flags: [ecContextFlag],
				notes: [
					'The context shows offline, so chains skip it. It stays stopped until `kody daemon start` or the next login or boot.',
					'To stop runs from anywhere, even while the machine is offline, use `kody daemon pause` instead.',
				],
			},
			{
				name: 'pause',
				summary:
					'Pause the context in Kody so chains skip it (works from any machine)',
				usage: [
					'kody daemon pause [--context <name>] [--reason <text>] [--cancel-runs] [--json]',
				],
				flags: [
					anyContextFlag,
					['--reason <text>', 'Why, shown on the context (200 characters)'],
					[
						'--cancel-runs',
						'Also cancel runs in flight (default: they finish)',
					],
					jsonFlag,
				],
				notes: [
					'A server-side pause: chains skip the context ("was paused"), queued runs fail and host commands are refused until `kody daemon resume`. It holds while the machine is offline and across reboots; the daemon stays connected.',
					'Org owners and admins can pause any context attached to their org (a kill switch) but only its operator or Manage holders can resume it.',
				],
			},
			{
				name: 'resume',
				summary: 'Resume a paused context so chains route runs to it again',
				usage: ['kody daemon resume [--context <name>] [--json]'],
				flags: [anyContextFlag, jsonFlag],
			},
			{
				name: 'update',
				summary:
					'Update the CLI now (here: same as `kody update`; remote: the daemon updates itself)',
				usage: ['kody daemon update [--context <name>] [--remote] [--json]'],
				flags: [ecContextFlag, remoteFlag, jsonFlag],
				notes: [remoteNote],
			},
			{
				name: 'config',
				summary: "Show or change a context's daemon config in Kody",
				usage: ['kody daemon config [<command>] [--context <name>] [--json]'],
				flags: [ecContextFlag, jsonFlag],
				notes: ['With no command, shows the config.'],
				subcommands: [
					{
						name: 'show',
						summary: 'Show the concurrency cap',
						usage: ['kody daemon config show [--context <name>] [--json]'],
						flags: [ecContextFlag, jsonFlag],
					},
					{
						name: 'set',
						summary: 'Set max-concurrent (1-8) or auto-update (on|off)',
						usage: [
							'kody daemon config set max-concurrent <n> [--context <name>] [--json]',
							'kody daemon config set auto-update on|off [--context <name>] [--json]',
							'kody daemon config set hop-recording on|off [--context <name>] [--json]',
						],
						flags: [ecContextFlag, jsonFlag],
						notes: [
							'max-concurrent is how many runs the daemon takes at once. Kody stores it, so it works while the machine is offline, and a running daemon applies it live with no restart; runs in flight keep running. auto-update needs the daemon online.',
						],
					},
				],
			},
			{
				name: 'uninstall',
				summary: 'Remove the background service',
				usage: [
					'kody daemon uninstall [--context <ec id>] [--unregister | --no-unregister]',
				],
				flags: [
					ecContextFlag,
					['--unregister', 'Also revoke the execution context'],
					['--no-unregister', 'Keep the execution context registered'],
				],
			},
			{
				name: 'env',
				summary: 'Set environment variables for the daemon service',
				usage: ['kody daemon env [<command>] [--context <name>] [--json]'],
				flags: [anyContextFlag, jsonFlag],
				notes: [
					'With no command, lists them. Saved in the kody config, so reinstalls and upgrades keep them; set and unset rewrite an installed service file and restart it.',
					'Not for secrets: the service file stores values in plain text. Use Kody credentials.',
					'Behind a TLS-intercepting proxy: kody daemon env set NODE_OPTIONS=--use-system-ca (or NODE_EXTRA_CA_CERTS=<ca file>).',
				],
				subcommands: [
					{
						name: 'list',
						summary: 'List the service environment',
						usage: ['kody daemon env list [--json]'],
						flags: [jsonFlag],
					},
					{
						name: 'set',
						summary: 'Set one or more variables',
						usage: [
							'kody daemon env set KEY=VALUE [KEY=VALUE...] [--context <name>] [--json]',
						],
						flags: [anyContextFlag, jsonFlag],
					},
					{
						name: 'unset',
						summary: 'Remove one or more variables',
						usage: [
							'kody daemon env unset KEY [KEY...] [--context <name>] [--json]',
						],
						flags: [anyContextFlag, jsonFlag],
					},
				],
			},
			{
				name: 'auto-update',
				summary: 'Show or change daemon auto-update on this machine',
				usage: ['kody daemon auto-update [<command>] [--json]'],
				flags: [jsonFlag],
				notes: ['With no command, shows the status.'],
				subcommands: [
					{
						name: 'status',
						summary: 'Show whether auto-update is on',
						usage: ['kody daemon auto-update status [--json]'],
						flags: [jsonFlag],
					},
					{
						name: 'on',
						summary: 'Turn auto-update on',
						usage: ['kody daemon auto-update on [--json]'],
						flags: [jsonFlag],
					},
					{
						name: 'off',
						summary: 'Turn auto-update off',
						usage: ['kody daemon auto-update off [--json]'],
						flags: [jsonFlag],
					},
				],
			},
		],
	},
	{
		name: 'update',
		summary:
			'Install the latest CLI and restart daemon services after runs finish',
		usage: ['kody update'],
	},
	{
		name: 'help',
		summary: 'Show help for kody or one command',
		usage: ['kody help [<command> …]'],
	},
]

/**
 * The deepest command node named by the leading positionals, so
 * `kody daemon stop extra --help` still finds `daemon stop`.
 */
function findCommandHelp(
	path: Array<string>,
): { node: CommandHelpNode; path: Array<string> } | null {
	let nodes = commandHelpTree
	let deepest: CommandHelpNode | null = null
	const matched: Array<string> = []
	for (const segment of path) {
		const node = nodes.find((candidate) => candidate.name === segment)
		if (!node) break
		deepest = node
		matched.push(segment)
		nodes = node.subcommands ?? []
	}
	return deepest ? { node: deepest, path: matched } : null
}

function formatRows(rows: Array<[string, string]>): string {
	const width = Math.min(Math.max(...rows.map(([left]) => left.length)) + 2, 34)
	return rows
		.map(([left, right]) =>
			left.length + 2 > width
				? `  ${left}\n  ${' '.repeat(width)}${right}`
				: `  ${left.padEnd(width)}${right}`,
		)
		.join('\n')
}

export function buildCommandHelp(path: Array<string>): string | null {
	const found = findCommandHelp(path)
	if (!found) return null
	const { node } = found
	const full = `kody ${found.path.join(' ')}`
	const sections = [
		`${full}: ${node.summary} (Kody CLI ${readPackageVersion()})`,
		`Usage:\n${node.usage.map((line) => `  ${line}`).join('\n')}`,
	]
	if (node.subcommands?.length) {
		sections.push(
			`Commands:\n${formatRows(
				node.subcommands.map((sub) => [sub.name, sub.summary]),
			)}`,
		)
	}
	sections.push(
		`Flags:\n${formatRows([
			...(node.flags ?? []),
			['-h, --help', 'Show help for this command'],
		])}`,
	)
	if (node.notes?.length) sections.push(node.notes.join('\n'))
	if (node.subcommands?.length) {
		sections.push(`Run \`${full} <command> --help\` for a command's flags.`)
	}
	return `${sections.join('\n\n')}\n`
}
