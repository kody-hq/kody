import { deferWork, runWithDeferredWork } from '#worker/deferred-work.ts'
import { recordWrappedDatabase } from '#worker/wrapped-database.ts'
import { flushPackageAppAdmissionInvalidations } from './package-app-admission-invalidation.ts'

const admissionTables =
	'handles|orgs|saved_packages|entity_sources|package_slug_redirects|package_kody_id_redirects|package_owner_redirects|package_capability_approvals'
const admissionWrite = new RegExp(
	String.raw`\b(?:update(?:\s+or\s+\w+)?|(?:insert(?:\s+or\s+\w+)?|replace)\s+into|delete\s+from)\s+(?:main\s*\.\s*)?["\x60\[]?(?:${admissionTables})\b`,
	'i',
)
const wrappers = new WeakMap<D1Database, WeakMap<KVNamespace, D1Database>>()
const installedWrappers = new WeakSet<D1Database>()
const installedEnvs = new WeakSet<Env>()

export function withPackageAppAdmissionWrites(
	env: Env,
	waitUntil?: (promise: Promise<unknown>) => void,
): Env {
	const { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } = env
	if (
		!db ||
		typeof db.prepare !== 'function' ||
		!kv ||
		typeof kv.delete !== 'function' ||
		installedWrappers.has(db)
	)
		return env
	let byKv = wrappers.get(db)
	if (!waitUntil) {
		const wrapped = byKv?.get(kv)
		if (wrapped) return withWrappedDatabase(env, wrapped)
	}
	const originals = new WeakMap<
		D1PreparedStatement,
		{ statement: D1PreparedStatement; purge: boolean }
	>()

	function afterCommit() {
		runWithDeferredWork(waitUntil, () =>
			deferWork('package-app-admission-flush-failed', () =>
				flushPackageAppAdmissionInvalidations({ db, kv }),
			),
		)
	}

	function wrapStatement(
		statement: D1PreparedStatement,
		purge: boolean,
	): D1PreparedStatement {
		if (!purge) return statement
		const execute =
			(method: 'all' | 'first' | 'raw' | 'run') =>
			async (...args: Array<unknown>) => {
				const result = await (
					statement[method] as (...args: Array<unknown>) => Promise<unknown>
				)(...args)
				afterCommit()
				return result
			}
		const wrapped = {
			bind: (...args: Array<unknown>) =>
				wrapStatement(statement.bind(...args), purge),
			all: execute('all'),
			first: execute('first'),
			raw: execute('raw'),
			run: execute('run'),
		} as D1PreparedStatement
		originals.set(wrapped, { statement, purge })
		return wrapped
	}

	function queries(database: D1Database | D1DatabaseSession) {
		return {
			prepare: (sql: string) =>
				wrapStatement(database.prepare(sql), admissionWrite.test(sql)),
			async batch<T>(statements: Array<D1PreparedStatement>) {
				const prepared = statements.map((statement) => originals.get(statement))
				const result = await database.batch<T>(
					statements.map(
						(statement, index) => prepared[index]?.statement ?? statement,
					),
				)
				if (prepared.some((entry) => entry?.purge)) afterCommit()
				return result
			},
		}
	}

	const wrapped: D1Database = {
		...queries(db),
		dump: () => db.dump(),
		async exec(sql: string) {
			const result = await db.exec(sql)
			if (admissionWrite.test(sql)) afterCommit()
			return result
		},
		withSession(constraintOrBookmark) {
			const session = db.withSession(constraintOrBookmark)
			return {
				...queries(session),
				getBookmark: () => session.getBookmark(),
			}
		},
	}
	installedWrappers.add(wrapped)
	recordWrappedDatabase(wrapped, db)
	if (!waitUntil) {
		if (!byKv) wrappers.set(db, (byKv = new WeakMap()))
		byKv.set(kv, wrapped)
	}
	return withWrappedDatabase(env, wrapped)
}

function withWrappedDatabase(env: Env, db: D1Database): Env {
	const descriptors = Object.getOwnPropertyDescriptors(env)
	for (const descriptor of Object.values(descriptors)) {
		descriptor.configurable = true
	}
	const bindings = Object.create(Object.getPrototypeOf(env), {
		...descriptors,
		APP_DB: { value: db, writable: true, enumerable: true, configurable: true },
	}) as Env
	return new Proxy(bindings, {
		get(target, property) {
			return property === 'APP_DB' ? target.APP_DB : Reflect.get(env, property)
		},
		set(target, property, value) {
			return property === 'APP_DB'
				? Reflect.set(target, property, value)
				: Reflect.set(env, property, value)
		},
	})
}

export function installPackageAppAdmissionWrites(env: Env): Env {
	if (installedEnvs.has(env)) return env
	const wrapped = withPackageAppAdmissionWrites(env)
	if (wrapped === env) return env
	if (!Reflect.set(env, 'APP_DB', wrapped.APP_DB)) return wrapped
	installedEnvs.add(env)
	return env
}
