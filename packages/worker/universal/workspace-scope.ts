/**
 * Labels that keep resource ownership, credential ownership, and compute
 * venue separate. "Local" is a compute venue; it never means personal org.
 */

export type WorkspaceScopeKind = 'personal' | 'team'

export type WorkspaceScope = {
	slug: string
	kind: WorkspaceScopeKind
	/** Display name when known; otherwise callers fall back to `@slug`. */
	displayName?: string | null
}

export function workspaceScopeKind(personal: boolean): WorkspaceScopeKind {
	return personal ? 'personal' : 'team'
}

function workspaceScopeHandle(slug: string) {
	return `@${slug}`
}

function workspaceScopeKindLabel(kind: WorkspaceScopeKind) {
	switch (kind) {
		case 'personal':
			return 'personal workspace'
		case 'team':
			return 'team workspace'
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}

/**
 * Short chip for create/connect flows: "Creating in @acme · team workspace".
 */
export function workspaceScopeActionLabel(
	action: 'Creating in' | 'Saving to' | 'Running as' | 'Connecting in',
	scope: Pick<WorkspaceScope, 'slug' | 'kind'>,
) {
	return `${action} ${workspaceScopeHandle(scope.slug)} · ${workspaceScopeKindLabel(scope.kind)}`
}

/**
 * Agent/CLI prose: owning workspace is not the same as compute venue.
 */
export function workspaceScopeAgentNote(
	scope: Pick<WorkspaceScope, 'slug' | 'kind'>,
) {
	return `This request acts in ${workspaceScopeHandle(scope.slug)} (${workspaceScopeKindLabel(scope.kind)}). Local execute is a compute venue; it does not mean personal workspace. Credentials created in the wrong workspace cannot be moved. Reconnect under the right workspace instead.`
}
