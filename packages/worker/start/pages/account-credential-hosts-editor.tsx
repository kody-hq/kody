import { css } from '@tokenami/css'
import { credentialEditHostsAnchor } from '#universal/credential-host-link.ts'
import { fieldDescriptionCss } from '#universal/styles/style-primitives.ts'
import { Button } from '../components/button.tsx'

import { useState, type FormEvent } from 'react'
import { accountActionsCss } from './account-management-components.tsx'
import { saveCredentialHosts } from '#start/server/credential-hosts'
import { useCredentialMutation } from '../credential-mutation.ts'
import type { CredentialHostSettings } from '#universal/credentials-list.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Input } from '../components/input.tsx'
type CredentialHostsEditorProps = {
	credentialId: string
	credentialName: string
	settings: CredentialHostSettings
	orgSlug: string
}
const listCss = {
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
	'--gap': spacing.xs,
} as const

const [rowClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const [hostClass] = css.compose({
	'--font-family': 'monospace',
	'--font-size': 'var(--size_sm)',
	'--overflow-wrap': 'anywhere',
	'--color': 'var(--color_text)',
})()

const fixedNoteCss = {
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
} as const

const addFormCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
	'--align-items': 'center',
} as const

const errorCss = {
	'--margin': 0,
	'--color': colors.error,
	'--font-size': typography.fontSize.sm,
} as const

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
	const [saved, setSaved] = useState<{
		settings: CredentialHostSettings
		from: CredentialHostSettings
	} | null>(null)
	const settings =
		saved && saved.from === props.settings ? saved.settings : props.settings
	const mutation = useCredentialMutation(
		{ orgSlug: props.orgSlug },
		(hosts: Array<string>) => {
			const orgSlug = props.orgSlug
			if (!orgSlug) throw new Error('Organization not found.')
			return saveCredentialHosts({
				data: { orgSlug, credentialId: props.credentialId, hosts },
			})
		},
	)
	const saving = mutation.isPending
	function startEditing() {
		setEditing(true)
		setDraft([...settings.hosts])
		setTyped('')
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
			const result = await mutation.mutateAsync(
				pending ? [...draft, pending] : draft,
			)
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
				{...css({ '--display': 'grid', '--gap': spacing.xs })}
			>
				<div>
					<Button
						type="button"
						data-testid="credential-hosts-edit"
						variant="ghost"
						size="sm"
						onClick={startEditing}
					>
						Edit sites
					</Button>
				</div>
				{status ? (
					<p role="status" {...css(fieldDescriptionCss)}>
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
			{...css({
				'--display': 'grid',
				'--gap': spacing.sm,
				'--flex-basis': '100%',
				'--min-width': '0',
			})}
		>
			<p {...css(fieldDescriptionCss)}>
				Only add sites you trust. Kody can send this credential to each site you
				allow. Enter the exact address, like api.example.com, without https://
				or anything after the first slash.
			</p>
			<ul aria-label={`Allowed sites for ${credentialName}`} {...css(listCss)}>
				{settings.fixedHosts.map((host) => (
					<li key={`fixed:${host}`} className={rowClass}>
						<span className={hostClass}>{host}</span>
						<span {...css(fixedNoteCss)}>Always allowed</span>
					</li>
				))}
				{draft.map((host) => (
					<li key={host} className={rowClass}>
						<span className={hostClass}>{host}</span>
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
			<form {...css(addFormCss)} onSubmit={addTyped}>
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
			{error ? (
				<p role="alert" {...css(errorCss)}>
					{error}
				</p>
			) : null}
			<div {...css(accountActionsCss)}>
				<Button
					type="button"
					data-testid="credential-hosts-save"
					disabled={saving}
					variant="primary"
					onClick={() => void save()}
				>
					{saving ? 'Saving…' : 'Save sites'}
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
