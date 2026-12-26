import { join } from 'node:path'
import type { LeftoverHostId } from './host-config.js'
import {
	haystackMatches,
	nameEquals,
	type ProcessInfo,
} from './process-info.js'

export const hostIds = [
	'amazon-q',
	'antigravity',
	'claude-code',
	'claude-desktop',
	'cline',
	'cline-cli',
	'codex',
	'copilot-cli',
	'cursor',
	'fx',
	'gemini-cli',
	'goose',
	'grok-build',
	'jetbrains',
	'kilo-code',
	'kimi-code',
	'kiro-cli',
	'mastracode',
	'mcporter',
	'opencode',
	'pi',
	'qwen-code',
	'visual-studio',
	'vscode',
	'vscode-insiders',
	'windsurf',
	'zed',
] as const

export type HostId = (typeof hostIds)[number]

export type HostDefinition = {
	id: HostId
	label: string
	matches: (process: ProcessInfo) => boolean
}

const hostAliases: Record<string, HostId> = {
	'cline-vscode': 'cline',
	codeium: 'windsurf',
	cascade: 'windsurf',
	gemini: 'gemini-cli',
	'github-copilot-cli': 'copilot-cli',
	kilo: 'kilo-code',
	kilocode: 'kilo-code',
	kimi: 'kimi-code',
	kiro: 'kiro-cli',
	mastra: 'mastracode',
	'pi-agent': 'pi',
}

function isClaudeDesktop(process: ProcessInfo): boolean {
	if (haystackMatches(process, /Claude\.app|claude-desktop|Claude Helper/iu)) {
		return true
	}
	const raw = process.name.replace(/\.exe$/iu, '').trim()
	return raw === 'Claude' || raw.startsWith('Claude ')
}

function isHostId(value: string): value is HostId {
	return (hostIds as ReadonlyArray<string>).includes(value)
}

export function parseHostIds(raw: string): Array<HostId> {
	const ids = raw
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean)
	if (ids.length === 0) {
		throw new Error(
			`Provide at least one client id. Known: ${hostIds.join(', ')}`,
		)
	}
	const known: Array<HostId> = []
	for (const id of ids) {
		if (id === 'grok' || id === 'chatgpt' || id === 'claude.ai') {
			throw new Error(
				`"${id}" is a web client. For the local Grok Build CLI use grok-build. For web-based clients see https://kody.codes/onboarding`,
			)
		}
		const resolved = hostAliases[id] ?? id
		if (!isHostId(resolved)) {
			throw new Error(`Unknown client "${id}". Known: ${hostIds.join(', ')}`)
		}
		known.push(resolved)
	}
	return known
}

const jetbrainsNames = [
	'clion',
	'datagrip',
	'goland',
	'idea',
	'idea64',
	'intellij',
	'phpstorm',
	'pycharm',
	'pycharm64',
	'rider',
	'rubymine',
	'rustrover',
	'webstorm',
	'webstorm64',
]

export const hostCatalog: ReadonlyArray<HostDefinition> = [
	{
		id: 'cursor',
		label: 'Cursor',
		matches: (process) =>
			nameEquals(process, 'cursor') ||
			haystackMatches(process, /Cursor\.app/iu),
	},
	{
		id: 'vscode-insiders',
		label: 'VS Code Insiders',
		matches: (process) =>
			/insiders/iu.test(process.name) &&
			(/code/iu.test(process.name) || haystackMatches(process, /code/iu)),
	},
	{
		id: 'vscode',
		label: 'VS Code',
		matches: (process) => {
			if (haystackMatches(process, /insiders|cursor|windsurf|antigravity/iu))
				return false
			const base = process.name
				.replace(/\.exe$/iu, '')
				.trim()
				.toLowerCase()
			return (
				base === 'code' ||
				base === 'code - oss' ||
				base.startsWith('code helper') ||
				haystackMatches(process, /Visual Studio Code\.app/iu)
			)
		},
	},
	{
		id: 'claude-desktop',
		label: 'Claude Desktop',
		matches: isClaudeDesktop,
	},
	{
		id: 'claude-code',
		label: 'Claude Code',
		matches: (process) =>
			nameEquals(process, 'claude') && !isClaudeDesktop(process),
	},
	{
		id: 'codex',
		label: 'Codex',
		matches: (process) =>
			nameEquals(process, 'codex') || haystackMatches(process, /Codex\.app/iu),
	},
	{
		id: 'opencode',
		label: 'OpenCode',
		matches: (process) => nameEquals(process, 'opencode'),
	},
	{
		id: 'goose',
		label: 'Goose',
		matches: (process) =>
			nameEquals(process, 'goose', 'goosed') ||
			haystackMatches(process, /Goose\.app/iu),
	},
	{
		id: 'windsurf',
		label: 'Windsurf',
		matches: (process) =>
			nameEquals(process, 'windsurf') ||
			haystackMatches(process, /Windsurf\.app/iu),
	},
	{
		id: 'zed',
		label: 'Zed',
		matches: (process) =>
			nameEquals(process, 'zed') || haystackMatches(process, /Zed\.app/iu),
	},
	{
		id: 'copilot-cli',
		label: 'Copilot CLI',
		matches: (process) => nameEquals(process, 'copilot'),
	},
	{
		id: 'gemini-cli',
		label: 'Gemini CLI',
		matches: (process) => nameEquals(process, 'gemini'),
	},
	{
		id: 'qwen-code',
		label: 'Qwen Code',
		matches: (process) => nameEquals(process, 'qwen'),
	},
	{
		id: 'amazon-q',
		label: 'Amazon Q',
		matches: (process) =>
			haystackMatches(process, /amazon.?q/iu) ||
			(nameEquals(process, 'q') && haystackMatches(process, /amazon/iu)),
	},
	{
		id: 'antigravity',
		label: 'Antigravity',
		matches: (process) =>
			nameEquals(process, 'antigravity') ||
			haystackMatches(process, /Antigravity\.app/iu),
	},
	{
		id: 'cline',
		label: 'Cline',
		matches: (process) =>
			nameEquals(process, 'cline-vscode') ||
			haystackMatches(process, /cline-vscode/iu),
	},
	{
		id: 'cline-cli',
		label: 'Cline CLI',
		matches: (process) => nameEquals(process, 'cline'),
	},
	{
		id: 'grok-build',
		label: 'Grok Build',
		matches: (process) => nameEquals(process, 'grok'),
	},
	{
		id: 'mcporter',
		label: 'MCPorter',
		matches: (process) => nameEquals(process, 'mcporter'),
	},
	{
		id: 'kilo-code',
		label: 'Kilo Code',
		matches: (process) =>
			nameEquals(process, 'kilo') ||
			haystackMatches(process, /Kilo\.app|kilocode\.kilo-code|kilo-code/iu),
	},
	{
		id: 'kimi-code',
		label: 'Kimi Code',
		matches: (process) => nameEquals(process, 'kimi'),
	},
	{
		id: 'kiro-cli',
		label: 'Kiro CLI',
		matches: (process) =>
			nameEquals(process, 'kiro') || haystackMatches(process, /Kiro\.app/iu),
	},
	{
		id: 'mastracode',
		label: 'Mastra Code',
		matches: (process) => nameEquals(process, 'mastra', 'mastracode'),
	},
	{
		id: 'fx',
		label: 'fx',
		matches: (process) => nameEquals(process, 'fx'),
	},
	{
		id: 'pi',
		label: 'Pi',
		matches: (process) => nameEquals(process, 'pi'),
	},
	{
		id: 'visual-studio',
		label: 'Visual Studio',
		matches: (process) => nameEquals(process, 'devenv'),
	},
	{
		id: 'jetbrains',
		label: 'JetBrains IDE',
		matches: (process) =>
			nameEquals(process, ...jetbrainsNames) ||
			haystackMatches(
				process,
				/IntelliJ IDEA|PyCharm|WebStorm|GoLand|RustRover|PhpStorm|CLion|Rider|RubyMine|DataGrip/u,
			),
	},
]

export function hostById(id: HostId): HostDefinition {
	const host = hostCatalog.find((candidate) => candidate.id === id)
	if (!host) throw new Error(`Unknown host: ${id}`)
	return host
}

function applicationSupport(
	home: string,
	app: string,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform === 'darwin')
		return join(home, 'Library', 'Application Support', app)
	if (platform === 'win32') return join(home, 'AppData', 'Roaming', app)
	return join(home, '.config', app)
}

export function hostConfigPath(input: {
	id: LeftoverHostId
	home: string
	cwd: string
	project: boolean
	platform?: NodeJS.Platform
}): string | null {
	if (input.project) {
		switch (input.id) {
			case 'vscode-insiders':
				return join(input.cwd, '.vscode', 'mcp.json')
			case 'qwen-code':
				return join(input.cwd, '.qwen', 'settings.json')
			case 'amazon-q':
				return join(input.cwd, '.amazonq', 'mcp.json')
			case 'visual-studio':
				return null
			default: {
				const exhaustive: never = input.id
				return exhaustive
			}
		}
	}
	switch (input.id) {
		case 'vscode-insiders':
			return join(
				applicationSupport(input.home, 'Code - Insiders', input.platform),
				'User',
				'mcp.json',
			)
		case 'qwen-code':
			return join(input.home, '.qwen', 'settings.json')
		case 'amazon-q':
			return join(input.home, '.aws', 'amazonq', 'mcp.json')
		case 'visual-studio':
			return join(input.home, '.mcp.json')
		default: {
			const exhaustive: never = input.id
			return exhaustive
		}
	}
}

function encodeBase64Url(value: string): string {
	return Buffer.from(value)
		.toString('base64')
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/u, '')
}

export function buildCursorInstallUrl(mcpServerUrl: string): string {
	const config = encodeBase64Url(JSON.stringify({ url: mcpServerUrl }))
	return `cursor://anysphere.cursor-deeplink/mcp/install?name=kody&config=${config}`
}

export function buildVsCodeInstallUrl(
	mcpServerUrl: string,
	scheme: 'vscode' | 'vscode-insiders' = 'vscode',
): string {
	const config = encodeURIComponent(
		JSON.stringify({
			name: 'kody',
			type: 'http',
			url: mcpServerUrl,
		}),
	)
	return `${scheme}:mcp/install?${config}`
}

export function buildGooseInstallUrl(mcpServerUrl: string): string {
	const params = new URLSearchParams({
		url: mcpServerUrl,
		type: 'streamable_http',
		id: 'kody',
		name: 'Kody',
		description: 'Kody personal assistant',
	})
	return `goose://extension?${params.toString()}`
}
