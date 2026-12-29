/** @jsxImportSource @emotion/react */
import { credentialEditHostsAnchor } from '#universal/credential-host-link.ts'
import { fieldDescriptionCss } from '#universal/styles/style-primitives.ts'
import { Button } from '../components/button.tsx'
import { css } from '@emotion/react'
import { useState, type FormEvent } from 'react'
import { accountActionsCss } from './account-management-components.tsx'
import { saveCredentialHosts } from '#start/server/credential-hosts'
import { useCredentialMutation } from '../credential-mutation.ts'
import type { CredentialHostSettings } from '#universal/credentials-list.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Input } from '../components/input.tsx'
import {
	noTemporaryChange,
	temporaryChangeExpiresAt,
	type TemporaryGrantView,
} from '#universal/temporary-change.ts'
import {
	ReservedMessage,
	TemporaryChangeField,
	TemporaryGrantsNote,
} from './temporary-change-field.tsx'
type CredentialHostsEditorProps = {
	credentialId: string
	credentialName: string
	settings: CredentialHostSettings
	orgSlug: string
	/** Keys can take a host that expires. */
	allowExpiration?: boolean
	temporaryGrants?: ReadonlyArray<TemporaryGrantView>
}
const listCss = css({
	margin: 0,
	padding: 0,
	listStyle: 'none',
	display: 'grid',
	gap: spacing.xs,
})

const rowCss = css({
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	gap: spacing.sm,
})

const hostCss = css({
	fontFamily: 'monospace',
	fontSize: typography.fontSize.sm,
	overflowWrap: 'anywhere',
	color: colors.text,
})

const fixedNoteCss = css({
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
})

const addFormCss = css({
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
	alignItems: 'center',
})

/** Lowercases and drops `https://` and a trailing slash; the server validates. */
function normalizeTypedHost(raw: string) {
	return raw
		.trim()
		.toLowerCase()
		.replace(/^https:\/\//, '')
		.replace(/\/$/, '')
}

export function CredentialHostsEditor(props: CredentialHostsEditorProps) {
	const { credentialName } = props
	const [editing, setEditing] = useState(false)
	const [draft, setDraft] = useState<Array<string>>([])
	const [typed, setTyped] = useState('')
	const [error, setError] = useState<string | null>(null)
	const [status, setStatus] = useState<string | null>(null)
	const [expiration, setExpiration] = useState(noTemporaryChange)
	const [saved, setSaved] = useState<{
		settings: CredentialHostSettings
		from: CredentialHostSettings
	} | null>(null)
	const settings =
		saved && saved.from === props.settings ? saved.settings : props.settings
	const mutation = useCredentialMutation(
		{ orgSlug: props.orgSlug },
		(next: { hosts: Array<string>; expiresAt: string | null }) => {
			const orgSlug = props.orgSlug
			if (!orgSlug) throw new Error('Organization not found.')
			return saveCredentialHosts({
				data: { orgSlug, credentialId: props.credentialId, ...next },
			})
		},
	)
	const saving = mutation.isPending
	function startEditing() {
		setEditing(true)
		setDraft([...settings.hosts])
		setTyped('')
		setExpiration(noTemporaryChange)
		setError(null)
		setStatus(null)
	}
	function cancel() {
		setEditing(false)
		setError(null)
	}
	function addTyped(event: FormEvent) {
		event.preventDefault()
		const raw = typed.trim()
		if (!raw) return
		if (raw.toLowerCase().startsWith('http://')) {
			setError(
				'Kody sends credentials only over HTTPS. Enter the host without http://.',
			)
			return
		}
		const host = normalizeTypedHost(raw)
		if (draft.includes(host) || settings.fixedHosts.includes(host)) {
			setError(`${host} is already allowed.`)
			return
		}
		setDraft([...draft, host])
		setTyped('')
		setError(null)
	}
	function remove(host: string) {
		setDraft(draft.filter((entry) => entry !== host))
		setError(null)
	}
	async function save() {
		if (saving) return
		setError(null)
		const pending = normalizeTypedHost(typed)
		try {
			const result = await mutation.mutateAsync({
				hosts: pending ? [...draft, pending] : draft,
				expiresAt: props.allowExpiration
					? temporaryChangeExpiresAt(expiration)
					: null,
			})
			setSaved({
				settings: { hosts: result.hosts, fixedHosts: result.fixedHosts },
				from: props.settings,
			})
			setTyped('')
			setEditing(false)
			setStatus(result.changed ? 'Sites saved.' : 'No changes to save.')
		} catch (caught) {
			setError(
				caught instanceof Error ? caught.message : 'Could not save the hosts.',
			)
		}
	}
	if (!editing) {
		return (
			<div
				id={credentialEditHostsAnchor}
				css={css({ display: 'grid', gap: spacing.xs })}
			>
				<div>
					<Button
						type="button"
						data-testid="credential-hosts-edit"
						variant="secondary"
						size="xs"
						onClick={startEditing}
					>
						Edit sites
					</Button>
				</div>
				<TemporaryGrantsNote grants={props.temporaryGrants} dimension="host" />
				{status ? (
					<p role="status" css={css(fieldDescriptionCss)}>
						{status}
					</p>
				) : null}
			</div>
		)
	}
	return (
		<div
			id={credentialEditHostsAnchor}
			data-testid="credential-hosts-editor"
			css={css({
				display: 'grid',
				gap: spacing.sm,
				flexBasis: '100%',
				minWidth: 0,
			})}
		>
			<p css={css(fieldDescriptionCss)}>
				Only add sites you trust. Kody can send this credential to each site you
				allow. Enter the exact address, like api.example.com, without https://
				or anything after the first slash.
			</p>
			<ul aria-label={`Allowed sites for ${credentialName}`} css={listCss}>
				{settings.fixedHosts.map((host) => (
					<li key={`fixed:${host}`} css={rowCss}>
						<span css={hostCss}>{host}</span>
						<span css={fixedNoteCss}>Always allowed</span>
					</li>
				))}
				{draft.map((host) => (
					<li key={host} css={rowCss}>
						<span css={hostCss}>{host}</span>
						<Button
							type="button"
							aria-label={`Remove ${host}`}
							variant="secondary"
							onClick={() => remove(host)}
						>
							Remove
						</Button>
					</li>
				))}
			</ul>
			<form css={addFormCss} onSubmit={addTyped}>
				<Input
					type="text"
					name="host"
					data-testid="credential-hosts-input"
					aria-label="Site to allow"
					placeholder="api.example.com"
					autoComplete="off"
					spellCheck={false}
					value={typed}
					onChange={(event) => setTyped(event.currentTarget.value)}
				/>
				<Button type="submit" variant="secondary">
					Add site
				</Button>
			</form>
			{props.allowExpiration ? (
				<TemporaryChangeField
					draft={expiration}
					onChange={setExpiration}
					disabled={saving}
					subject="sites"
				/>
			) : null}
			<ReservedMessage error={error} />
			<div css={css(accountActionsCss)}>
				<Button
					type="button"
					data-testid="credential-hosts-save"
					disabled={saving}
					variant="primary"
					onClick={() => void save()}
					pending={saving}
					pendingLabel="Saving…"
				>
					Save sites
				</Button>
				<Button
					type="button"
					disabled={saving}
					variant="secondary"
					onClick={cancel}
				>
					Cancel
				</Button>
			</div>
		</div>
	)
}
