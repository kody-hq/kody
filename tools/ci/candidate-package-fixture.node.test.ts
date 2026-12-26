import * as childProcess from 'node:child_process'
import { expect, test, vi } from 'vitest'
import { validateRequiredPackageDocs } from '../../packages/worker/src/repo/required-package-docs.ts'
import * as rehearsal from '../preview-rehearsal/kody-session.ts'
import {
	candidatePackageFiles,
	seedCandidateProbe,
} from './candidate-package-fixture.ts'

vi.mock('node:child_process', async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	execFileSync: vi.fn(),
}))

const probe = {
	origin: 'https://probe.example.com',
	api: 'https://api.example.com',
	config: 'test.json',
	broken: false,
}

test('a failed rehearsal seed reports the step without the command arguments', async () => {
	vi.mocked(childProcess.execFileSync).mockImplementationOnce(() => {
		throw new Error('Command failed: --password private-fixture-value')
	})
	await expect(seedCandidateProbe(probe)).rejects.toThrow(
		/^Deployment probe setup failed while creating the test accounts\.$/,
	)
})

test('a failed package save identifies the step without exposing the response', async () => {
	const close = vi.fn().mockResolvedValue(undefined)
	using _open = vi.spyOn(rehearsal, 'openRehearsalSession').mockResolvedValue({
		email: 'test@example.com',
		cookieHeader: '',
		accessToken: '',
		request: vi.fn(),
		execute: vi.fn(),
		api: vi
			.fn()
			.mockResolvedValueOnce({ packages: [] })
			.mockResolvedValueOnce({ package_id: 'dependency' })
			.mockRejectedValueOnce(new Error('private fixture response')),
		close,
	})
	await expect(seedCandidateProbe(probe)).rejects.toThrow(
		/^Deployment probe setup failed while saving the importer\.$/,
	)
	expect(close).toHaveBeenCalledOnce()
})

test('candidate fixtures satisfy the saved-package publishing docs check', () => {
	const files = candidatePackageFiles('test', 'export default () => true')
	expect(
		validateRequiredPackageDocs(
			Object.fromEntries(files.map(({ path, content }) => [path, content])),
		),
	).toMatchObject({ ok: true })
})

test('candidate importer declares its saved-package dependency', () => {
	const manifest = candidatePackageFiles('probe-importer', '').find(
		({ path }) => path === 'package.json',
	)!
	expect(JSON.parse(manifest.content)).toMatchObject({
		kody: { dependencies: { '@deploy-probe/probe-dependency': '*' } },
	})
})
