import { expect, test } from 'vitest'
import {
	workspaceScopeActionLabel,
	workspaceScopeAgentNote,
	workspaceScopeKind,
} from './workspace-scope.ts'

test('workspace scope labels keep personal/team and create-flow verbs clear', () => {
	expect(workspaceScopeKind(true)).toBe('personal')
	expect(workspaceScopeKind(false)).toBe('team')
	expect(
		workspaceScopeActionLabel('Creating in', {
			slug: 'jane',
			kind: 'personal',
		}),
	).toBe('Creating in @jane · personal workspace')
	expect(
		workspaceScopeActionLabel('Saving to', { slug: 'acme', kind: 'team' }),
	).toBe('Saving to @acme · team workspace')
	expect(workspaceScopeAgentNote({ slug: 'acme', kind: 'team' })).toContain(
		'Local execute is a compute venue',
	)
	expect(workspaceScopeAgentNote({ slug: 'acme', kind: 'team' })).toContain(
		'cannot be moved',
	)
})
