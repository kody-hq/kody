/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { Button } from '../components/button.tsx'
import { Field } from '../components/field.tsx'
import { Input } from '../components/input.tsx'
import { useCredentialMutation } from '../credential-mutation.ts'
import { renameCredential } from '#start/server/credential-rename'
import { spacing } from '#universal/styles/tokens.ts'
import { accountDisclosureCss } from './account-management-components.tsx'

/**
 * Renames an OAuth connection or MCP server in place. The id stays, so
 * grants, package credential mappings, and id picks keep working.
 */
export function CredentialRenameEditor(props: {
	credentialId: string
	orgSlug: string
	name: string
	kind: 'oauth' | 'mcp'
}) {
	const [error, setError] = useState<string | null>(null)
	const [note, setNote] = useState<string | null>(null)
	const mutation = useCredentialMutation(
		{ orgSlug: props.orgSlug },
		(name: string) =>
			renameCredential({
				data: {
					credentialId: props.credentialId,
					orgSlug: props.orgSlug,
					name,
				},
			}),
	)
	return (
		<details css={accountDisclosureCss}>
			<summary>Rename</summary>
			<form
				css={{ display: 'grid', gap: spacing.sm, justifyItems: 'start' }}
				onSubmit={async (event) => {
					event.preventDefault()
					setError(null)
					setNote(null)
					const name = String(
						new FormData(event.currentTarget).get('name') ?? '',
					)
					try {
						const result = await mutation.mutateAsync(name)
						setNote(`Renamed to ${result.name}. ${result.note}`)
					} catch (error) {
						setError(
							error instanceof Error ? error.message : 'Unable to rename.',
						)
					}
				}}
			>
				<Field
					label="New name"
					description={
						props.kind === 'mcp'
							? 'Lowercase letters, numbers, and dashes. Must be free in this org.'
							: 'Lowercase letters, numbers, dots, underscores, and hyphens. Must be free in this org.'
					}
				>
					<Input
						name="name"
						defaultValue={props.name}
						required
						maxLength={100}
						autoComplete="off"
						data-testid="credential-rename-input"
					/>
				</Field>
				<Button type="submit" disabled={mutation.isPending}>
					Save name
				</Button>
				{error ? <p role="alert">{error}</p> : null}
				{note ? <p role="status">{note}</p> : null}
			</form>
		</details>
	)
}
