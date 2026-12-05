import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const nodeTestGlobs = ['**/*.node.test.ts', '**/*.node.test.tsx']

export function unitTestFiles(
	root: string,
	globs: ReadonlyArray<string>,
	exclude: ReadonlyArray<string>,
) {
	return globSync([...globs, ...globs.map((pattern) => `**/.*/${pattern}`)], {
		cwd: root,
		exclude,
	}).map((file) => file.replaceAll('\\', '/'))
}

const processMethods =
	'chdir|exit|kill|on|once|addListener|prependListener|prependOnceListener|removeListener|removeAllListeners|off|send|disconnect|setuid|setgid|seteuid|setegid|setgroups|initgroups|umask|abort|dlopen|execve'
const processApi = new RegExp(
	`\\bprocess\\s*(?:\\??\\.\\s*(?:${processMethods})\\b|\\??\\.?\\s*\\[\\s*['"](?:${processMethods})['"])|\\{[^{}]*\\b(?:${processMethods})\\b[^{}]*\\}\\s*=\\s*process\\b`,
)

export function needsNodeFork(source: string) {
	return (
		processApi.test(source) ||
		/['"](?:node:)?(?:child_process|process)['"]|\bSIG(?:INT|TERM|KILL|USR[12]|HUP)\b/.test(
			source,
		)
	)
}

export function nodeForkTestFiles(
	root: string,
	exclude: ReadonlyArray<string>,
) {
	return unitTestFiles(root, nodeTestGlobs, exclude).filter((file) => {
		try {
			return needsNodeFork(readFileSync(resolve(root, file), 'utf8'))
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
			throw error
		}
	})
}
