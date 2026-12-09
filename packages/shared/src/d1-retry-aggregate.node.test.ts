import { expect, test } from 'vitest'
import {
	classifyRetryableD1Error,
	isBareRetryableD1LockAggregateError,
	isRetryableD1LockError,
	isRetryableD1StorageUnavailabilityError,
} from './d1-retry.ts'

const overloaded = () =>
	new Error(
		'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
	)
const accountThrottle = () =>
	new Error(
		'D1_ERROR: Your account is generating too much load on D1 DBs. Please back off and try again later.',
	)
const busy = () => new Error('D1_ERROR: database is locked: SQLITE_BUSY')
const realBug = () =>
	new Error('D1_ERROR: no such table: missing: SQLITE_ERROR')

test('an aggregate whose causes are all transient D1 blips is transient', () => {
	const aggregate = new AggregateError(
		[overloaded(), accountThrottle()],
		'retention prune tables failed',
	)
	expect(isRetryableD1LockError(aggregate)).toBe(true)
	expect(isRetryableD1StorageUnavailabilityError(aggregate)).toBe(true)
	expect(classifyRetryableD1Error(aggregate)).toBe('overloaded')
	expect(isBareRetryableD1LockAggregateError(aggregate)).toBe(true)
})

test('a mixed aggregate stays a real failure', () => {
	const aggregate = new AggregateError(
		[overloaded(), realBug()],
		'retention prune tables failed',
	)
	expect(isRetryableD1LockError(aggregate)).toBe(false)
	expect(isRetryableD1StorageUnavailabilityError(aggregate)).toBe(false)
	expect(classifyRetryableD1Error(aggregate)).toBeNull()
	expect(isBareRetryableD1LockAggregateError(aggregate)).toBe(false)
	expect(isRetryableD1LockError(new AggregateError([], 'nothing failed'))).toBe(
		false,
	)
})

test('nested aggregates and cause chains unwrap to their leaf causes', () => {
	const nested = new Error('lane failed', {
		cause: new AggregateError(
			[
				new Error('purge step failed', { cause: busy() }),
				new AggregateError([overloaded(), accountThrottle()], 'inner'),
			],
			'outer',
		),
	})
	expect(isRetryableD1LockError(nested)).toBe(true)
	expect(classifyRetryableD1Error(nested)).toBe('lock')

	const nestedMixed = new Error('lane failed', {
		cause: new AggregateError(
			[busy(), new AggregateError([overloaded(), realBug()], 'inner')],
			'outer',
		),
	})
	expect(isRetryableD1LockError(nestedMixed)).toBe(false)
	expect(classifyRetryableD1Error(nestedMixed)).toBeNull()
})

test('an aggregate is judged by its causes, not its own message or cause', () => {
	const busyMessage = busy().message
	const mixedWithD1Message = new AggregateError(
		[busy(), realBug()],
		busyMessage,
	)
	expect(isRetryableD1LockError(mixedWithD1Message)).toBe(false)
	expect(
		isRetryableD1LockError(
			new AggregateError([busy(), mixedWithD1Message], 'outer'),
		),
	).toBe(false)
	expect(
		isRetryableD1LockError(
			new AggregateError([realBug()], 'outer', { cause: busy() }),
		),
	).toBe(false)
	expect(
		isBareRetryableD1LockAggregateError(
			new AggregateError([busy(), mixedWithD1Message], 'outer'),
		),
	).toBe(false)
})

test('a blank wrapper does not hide a mixed aggregate behind its cause', () => {
	const mixed = new AggregateError([busy(), realBug()], busy().message)
	const outer = new AggregateError([new Error('', { cause: mixed })], 'outer')
	expect(isRetryableD1LockError(outer)).toBe(false)
	expect(isBareRetryableD1LockAggregateError(outer)).toBe(false)
	expect(
		isRetryableD1LockError(
			new AggregateError([new Error('', { cause: busy() })], 'outer'),
		),
	).toBe(true)
})

test('the same transient error repeated in an aggregate still counts', () => {
	const shared = overloaded()
	expect(
		isRetryableD1LockError(new AggregateError([shared, shared], 'twice')),
	).toBe(true)
})

test('bare aggregate check ignores wrappers that only nest a D1 cause', () => {
	const aggregate = new AggregateError(
		[
			overloaded(),
			new Error('rebuild could not recover', { cause: overloaded() }),
		],
		'retention prune tables failed',
	)
	expect(isBareRetryableD1LockAggregateError(aggregate)).toBe(false)
	expect(isBareRetryableD1LockAggregateError(overloaded())).toBe(false)
})
