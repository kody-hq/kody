import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, test, vi } from 'vitest'
import { StorageRunnerAdmission } from './storage-runner-admission.ts'

test('reuses a warm permit and fails closed on denial or authority failure', async () => {
	const now = vi.spyOn(Date, 'now').mockReturnValue(1)
	try {
		const acquire = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true)
		const gate = new StorageRunnerAdmission(acquire)
		const work = vi.fn(async () => 'value')
		expect(await gate.run(work)).toBe('value')
		expect(await gate.run(work)).toBe('value')
		expect(acquire).toHaveBeenCalledTimes(1)
		now.mockReturnValue(30_001)
		acquire
			.mockResolvedValueOnce(false)
			.mockRejectedValueOnce(new Error('offline'))
		await expect(gate.run(work)).rejects.toThrow('storage_maintenance')
		await expect(gate.run(work)).rejects.toThrow('storage_maintenance')
		expect(work).toHaveBeenCalledTimes(2)
	} finally {
		now.mockRestore()
	}
})

test('drain waits for admitted work and rejects a grant returned after the fence', async () => {
	const work = Promise.withResolvers<void>()
	const grant = Promise.withResolvers<boolean>()
	const started = Promise.withResolvers<void>()
	const acquire = vi
		.fn<() => Promise<boolean>>()
		.mockResolvedValueOnce(true)
		.mockReturnValueOnce(grant.promise)
	const gate = new StorageRunnerAdmission(acquire)
	const active = gate.run(() => {
		started.resolve()
		return work.promise
	})
	await started.promise
	const drained = vi.fn()
	const barrier = gate.drain().then(drained)
	const late = gate.run(async () => 'not admitted')
	const rejected = expect(late).rejects.toThrow('storage_maintenance')
	const secondBarrier = gate.drain()
	grant.resolve(true)
	await rejected
	expect(drained).not.toHaveBeenCalled()
	work.resolve()
	await Promise.all([active, barrier, secondBarrier])
	expect(drained).toHaveBeenCalledTimes(1)
})

test('every StorageRunner application RPC enters the same admission gate', () => {
	const source = ts.createSourceFile(
		'storage-runner-object.ts',
		readFileSync(
			new URL('./storage-runner-object.ts', import.meta.url),
			'utf8',
		),
		ts.ScriptTarget.Latest,
		true,
	)
	const runner = source.statements.find(
		(node): node is ts.ClassDeclaration =>
			ts.isClassDeclaration(node) && node.name?.text === 'StorageRunnerBase',
	)
	expect(runner).toBeDefined()
	const notGated = runner?.members.flatMap((member) => {
		const name = member.name
		if (!name || (!ts.isIdentifier(name) && !ts.isStringLiteral(name)))
			return []
		const statement = ts.isMethodDeclaration(member)
			? member.body?.statements[0]
			: undefined
		return statement &&
			ts.isReturnStatement(statement) &&
			statement.expression &&
			ts.isCallExpression(statement.expression) &&
			statement.expression.expression.getText(source) === 'this.#withAdmission'
			? []
			: [name.text]
	})
	expect(notGated).toEqual(['admissionVersion', 'drainForMaintenance'])
})
