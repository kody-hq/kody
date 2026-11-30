import { spawnSync } from 'node:child_process'
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

function scanFixture(fixture: string, scoped = true) {
	const root = mkdtempSync(join(tmpdir(), 'kody-effect-check-'))
	try {
		mkdirSync(join(root, 'tools'))
		symlinkSync(
			join(import.meta.dirname, '../node_modules'),
			join(root, 'node_modules'),
			'junction',
		)
		copyFileSync(
			join(import.meta.dirname, 'check-effect.ts'),
			join(root, 'tools/check-effect.ts'),
		)
		copyFileSync(
			join(import.meta.dirname, 'node-runtime.ts'),
			join(root, 'tools/node-runtime.ts'),
		)
		writeFileSync(
			join(root, 'tools/effect-scope.json'),
			JSON.stringify({ include: [], exclude: [] }),
		)
		writeFileSync(
			join(root, 'tsconfig-tools-typecheck.json'),
			JSON.stringify({
				compilerOptions: {
					module: 'NodeNext',
					strict: true,
					target: 'ES2023',
				},
			}),
		)
		writeFileSync(join(root, 'tools/fixture.mts'), fixture)
		writeFileSync(
			join(root, 'tools/excluded.mts'),
			`import * as Effect from 'effect/Effect'
Effect.void
`,
		)
		return spawnSync(
			process.execPath,
			[
				'tools/check-effect.ts',
				'--patterns-only',
				...(scoped ? ['--scope', 'tools/fixture.mts'] : []),
			],
			{ cwd: root, encoding: 'utf8' },
		)
	} finally {
		rmSync(root, { force: true, recursive: true })
	}
}

test('default safety scan includes TypeScript files from tools', () => {
	const result = scanFixture(
		`import * as Effect from 'effect/Effect'
Effect.void
`,
		false,
	)
	expect(result.status).toBe(1)
	expect(result.stderr).toContain('tools/fixture.mts')
})

test('scoped safety scans tools and accepts Effect/void APIs without missing skipped work', () => {
	const result = scanFixture(`import * as Effect from 'effect/Effect'
declare const withEffectOrVoid: (value: Effect.Effect<void> | void) => void
declare const withVoidCallback: (callback: () => void) => void
withEffectOrVoid(Effect.void)
const registered = Effect.callback<void>(() => Effect.void)
withVoidCallback(() => Effect.void)
void Promise.all([Effect.void])
`)
	expect(result.status).toBe(1)
	expect(result.stdout).toContain('Effect safety violations: 2')
	expect(result.stderr).toContain('Effect returned from Promise/void callback')
	expect(result.stderr).toContain('Effect passed to Promise combinator')
	expect(result.stderr).not.toContain('excluded.mts')
})

test('rejects truthiness checks on Effects, not on their yielded values', () => {
	const result = scanFixture(`import * as Effect from 'effect/Effect'
declare const value: Effect.Effect<boolean>
declare const optional: Effect.Effect<boolean> | undefined
if (value) {}
while (value) { break }
const ternary = value ? 1 : 0
const not = !value
const and = value && true
const or = value || false
const coalesce = optional ?? false
const valid = Effect.gen(function* () {
  const ready = yield* value
  return ready ? true : false
})
const validFallback = false || value
`)
	expect(result.status).toBe(1)
	expect(result.stdout).toContain('Effect safety violations: 7')
	expect(result.stdout).toContain('Safety Effect used as a boolean: 7')
})

test('rejects request-bound Effect state at module scope and in module caches', () => {
	const result = scanFixture(`import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Ref from 'effect/Ref'
import * as SynchronizedRef from 'effect/SynchronizedRef'
const cached = Effect.cached(Effect.succeed(1))
const cachedWithTtl = Effect.cachedWithTTL(Effect.succeed(1), '1 second')
const deferred = Deferred.makeUnsafe<number>()
const ref = Ref.makeUnsafe(0)
const synchronizedRef = SynchronizedRef.makeUnsafe(0)
const effects = new Map<string, Effect.Effect<number>>()
const deferreds = new Map<string, Deferred.Deferred<number>>()
const isolated = isolateCollection(new Map<string, Ref.Ref<number>>())
const unknownValues = new Map<string, unknown>()
function isolateCollection<A>(value: A): A { return value }
const store = Effect.gen(function* () {
  const pending = yield* Effect.cached(Effect.succeed(1))
  effects.set('cached', pending)
  unknownValues.set('cached', pending)
})
const requestLocal = () => {
  const local = Effect.cached(Effect.succeed(1))
  return local
}
`)
	expect(result.status).toBe(1)
	expect(result.stdout).toContain('Safety module-scope Effect state: 9')
	expect(result.stderr).toContain('module-scope Effect state')
	expect(result.stderr).toContain('tools/fixture.mts')
})

test('rejects cached Effects assigned to isolate-scope cache properties', () => {
	const result = scanFixture(`import * as Effect from 'effect/Effect'
const caches = new WeakMap<object, { loading?: Effect.Effect<void> }>()
function update(key: object) {
  const cache = caches.get(key) ?? {}
  const loading = Effect.cached(Effect.void)
  cache.loading = loading as unknown as Effect.Effect<void>
  caches.set(key, cache)
}
`)
	expect(result.status).toBe(1)
	expect(result.stdout).toContain('Safety module-scope Effect state: 1')
	expect(result.stderr).toContain('module-scope Effect state')
})

test('rejects Effects in the success value of a returned Effect or as failure data', () => {
	const result = scanFixture(`import * as Effect from 'effect/Effect'
import { fail as reject, gen as generate } from 'effect/Effect'
declare const inner: Effect.Effect<number>
const nested = () => Effect.succeed(inner)
function makeNested() { return Effect.succeed(inner) }
const inGen = generate(function* () { return inner })
const inFn = Effect.fn('fixture')(function* () { return inner })
const inUntraced = Effect.fnUntraced(function* () { return inner })
const failure = Effect.fail(inner)
const aliasedFailure = reject(inner)
const validReturn = () => inner
const validGen = Effect.gen(function* () { return yield* inner })
const collectExit = () => Effect.exit(inner)
const returnExit = Effect.gen(function* () { return yield* Effect.exit(inner) })
const validFailure = Effect.fail(new Error())
const local = { fail: (value: unknown) => value }
const validArgument = local.fail(inner)
function* plainGenerator() { return inner }
`)
	expect(result.status).toBe(1)
	expect(result.stdout).toContain('Effect safety violations: 7')
	expect(result.stdout).toContain('Safety nested Effect returned: 5')
	expect(result.stdout).toContain('Safety Effect passed to Effect.fail: 2')
})
