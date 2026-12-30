import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import { createCommunityPackageRawHandler } from '#app/handlers/package-files-raw.ts'
import {
	getPackageRawHref,
	getPackageTreeHref,
} from '#universal/package-files.ts'
import { buildPublishedSourceSnapshotKvKey } from '#worker/package-runtime/published-runtime-artifacts.ts'
import type * as artifacts from '#worker/repo/artifacts.ts'
import {
	getRequestContext,
	runWithRequestContext,
} from '#worker/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { loadPackageFiles } from './package-files.ts'

const state = vi.hoisted(() => ({
	env: {} as unknown,
	request: {} as Request,
	liveHead: vi.fn<() => Promise<{ branch: string; commit: string }>>(),
}))

vi.mock('@tanstack/react-start', async () => {
	const { createTestServerFn } =
		await import('#worker/test-support/start-server-function.ts')
	return { createServerFn: createTestServerFn }
})
vi.mock('@tanstack/react-router', () => ({
	redirect: (options: unknown) => ({ redirect: options }),
	notFound: () => ({ notFound: true }),
}))
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => state.request,
	setResponseHeader: vi.fn(),
	setResponseStatus: vi.fn(),
}))
vi.mock('../../src/app/env.ts', () => ({ getEnv: () => state.env }))
vi.mock('./document-head.ts', () => ({ loadDocumentHead: () => null }))
vi.mock('#worker/repo/artifacts.ts', async (importOriginal) => ({
	...(await importOriginal<typeof artifacts>()),
	resolveArtifactSourceHead: state.liveHead,
}))

const now = '2026-01-01T00:00:00.000Z'
const cookieSecret = 'LOCAL_TEST_COOKIE_SECRET_32_CHARS_MINIMUM'
const teamId = 'org-acme'
const oldCommit = 'a'.repeat(40)
const newCommit = 'b'.repeat(40)
const people = ['owner', 'reader', 'member', 'stranger'] as const
type Person = (typeof people)[number]
const emailOf = (person: Person) => `${person}@example.com`
const idOf = (person: Person) => testStableUserIdFromEmail(emailOf(person))

/** `@acme/notes` (team) and `@owner/notes` (personal), both private. */
async function createFixture() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const run = (sql: string, ...values: Array<string>) =>
		sqlite.prepare(sql).run(...values)
	const addOrg = (id: string, slug: string) => {
		run(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?)`,
			id,
			slug,
			slug,
			now,
			now,
		)
		run(
			`INSERT INTO handles (handle, org_id, created_at) VALUES (?, ?, ?)`,
			slug,
			id,
			now,
		)
	}
	const addMember = (orgId: string, person: Person, role: string) =>
		run(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, ?, ?)`,
			orgId,
			idOf(person),
			role,
			now,
		)
	addOrg(teamId, 'acme')
	for (const person of people) {
		run(
			`INSERT INTO users (username, email, password_hash, stable_user_id, email_verified_at)
			 VALUES (?, ?, 'unused', ?, ?)`,
			person,
			emailOf(person),
			idOf(person),
			now,
		)
		addOrg(idOf(person), person)
		addMember(idOf(person), person, 'owner')
	}
	addMember(teamId, 'owner', 'owner')
	addMember(teamId, 'reader', 'member')
	addMember(teamId, 'member', 'member')

	const { kv } = createMemoryKvNamespace()
	const publish = async (sourceId: string, commit: string, readme: string) => {
		run(
			`UPDATE entity_sources SET published_commit = ? WHERE id = ?`,
			commit,
			sourceId,
		)
		await kv.put(
			buildPublishedSourceSnapshotKvKey({ sourceId, publishedCommit: commit }),
			JSON.stringify({
				version: 1,
				sourceId,
				publishedCommit: commit,
				files: {
					'README.md': readme,
					'skills/note/SKILL.md': '# Note skill\n',
				},
				createdAt: now,
			}),
		)
	}
	for (const [ownerId, slug] of [
		[teamId, 'acme'],
		[idOf('owner'), 'owner'],
	] as const) {
		run(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, is_private)
			 VALUES (?, ?, ?, 'notes', 'Notes', ?, 1)`,
			`pkg-${slug}`,
			ownerId,
			`@${slug}/notes`,
			`src-${slug}`,
		)
		run(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, manifest_path, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, 'package.json', ?, ?)`,
			`src-${slug}`,
			ownerId,
			`pkg-${slug}`,
			`repo-${slug}`,
			now,
			now,
		)
		await publish(`src-${slug}`, oldCommit, '# Old\n')
	}
	run(
		`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at)
		 VALUES ('grant-read', ?, 'package', 'pkg-acme', 'user', ?, 'use', ?, ?, ?)`,
		teamId,
		idOf('reader'),
		idOf('owner'),
		now,
		now,
	)
	run(
		`INSERT INTO grant_permissions (grant_id, permission) VALUES ('grant-read', 'package:read')`,
	)

	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		BUNDLE_ARTIFACTS_KV: kv,
		APP_BASE_URL: 'https://kody.test',
		COOKIE_SECRET: cookieSecret,
	} as unknown as Env
	setAuthSessionSecret(cookieSecret)
	state.env = env
	state.liveHead.mockReset()
	state.liveHead.mockResolvedValue({ branch: 'main', commit: oldCommit })
	return { env, kv, publish }
}

async function requestAs(person: Person | null, path: string) {
	const cookie = person
		? await createAuthCookie(
				{
					stableUserId: idOf(person),
					email: emailOf(person),
					rememberMe: false,
				},
				true,
			)
		: null
	return new Request(new URL(path, 'https://kody.test'), {
		headers: cookie ? { Cookie: cookie } : {},
	})
}

async function openFiles(
	person: Person | null,
	relativePath: string,
	{ username = 'acme', search = '' } = {},
) {
	const location =
		getPackageTreeHref({
			username,
			kodyId: 'notes',
			ref: 'main',
			relativePath,
		}) + search
	const request = await requestAs(person, location)
	state.request = request
	const result = await runWithRequestContext(request, () =>
		loadPackageFiles({
			data: {
				resource: {
					kind: 'package-tree',
					username,
					kodyId: 'notes',
					ref: 'main',
					relativePath,
				},
				location,
			},
		}),
	).catch((error: unknown) => error)
	const pageLoads = getRequestContext(request)?.serverTiming.filter(
		(entry) => entry.name === 'package-page',
	).length
	return { result, pageLoads }
}

async function openRaw(env: Env, person: Person | null, relativePath: string) {
	const request = await requestAs(
		person,
		getPackageRawHref({
			username: 'acme',
			kodyId: 'notes',
			ref: 'main',
			relativePath,
		}),
	)
	const response = await runWithRequestContext(request, () =>
		createCommunityPackageRawHandler(env)({
			request,
			params: { username: 'acme', kodyId: 'notes', ref: 'main', relativePath },
		}),
	)
	return { status: response.status, body: await response.text() }
}

test('a private package files request loads the package page and its live HEAD once', async () => {
	await createFixture()
	for (const [relativePath, options, data] of [
		['', {}, { kind: 'directory' }],
		['README.md', {}, { content: '# Old\n' }],
		[
			'skills/note/SKILL.md',
			{ username: 'owner', search: '?org=owner' },
			{ skillRead: { orgSlug: 'owner' } },
		],
	] as const) {
		state.liveHead.mockClear()
		const { result, pageLoads } = await openFiles(
			'owner',
			relativePath,
			options,
		)
		expect(result).toMatchObject({
			kind: 'page',
			data: { ...data, viewerCanManage: true, openMergeRequestCount: 0 },
		})
		expect({ relativePath, pageLoads }).toEqual({ relativePath, pageLoads: 1 })
		expect(state.liveHead).toHaveBeenCalledOnce()
	}
})

test('private package files and raw files open only for people who can read the package', async () => {
	const { env } = await createFixture()
	const opened = (viewerCanManage: boolean) => ({
		kind: 'page',
		data: { content: '# Old\n', viewerCanManage },
	})
	for (const [person, files, rawStatus] of [
		['owner', opened(true), 200],
		['reader', opened(false), 200],
		['member', { kind: 'no_access', data: null }, 404],
		['stranger', { kind: 'no_access', data: null }, 404],
		[null, { notFound: true }, 404],
	] as const) {
		const { result, pageLoads } = await openFiles(person, 'README.md')
		expect(result, `files as ${person}`).toMatchObject(files)
		expect(pageLoads).toBe(1)
		expect(
			(await openRaw(env, person, 'README.md')).status,
			`raw as ${person}`,
		).toBe(rawStatus)
	}
})

test('files and raw files show a new publish when its push event was missed', async () => {
	const { env, kv, publish } = await createFixture()
	// Fill the HEAD cache, then move HEAD without the event that corrects it.
	await openFiles('owner', 'README.md')
	await publish('src-acme', newCommit, '# New\n')
	state.liveHead.mockResolvedValue({ branch: 'main', commit: newCommit })
	// The cache write is still in flight when the files are read.
	vi.spyOn(kv, 'put').mockReturnValue(new Promise(() => {}))

	expect(await openRaw(env, 'owner', 'README.md')).toEqual({
		status: 200,
		body: '# New\n',
	})
	expect((await openFiles('owner', 'README.md')).result).toMatchObject({
		data: { content: '# New\n', viewedCommit: newCommit },
	})
})
