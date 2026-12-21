const message =
	'packageSecrets.get() is deprecated. Declare a need in kody.credentials and use credential(key) from kody:runtime instead.'

export function createPackageSecretGetWarning() {
	let warned = false
	return () => {
		if (warned) return
		warned = true
		try {
			console.warn(message)
		} catch {}
	}
}

export const packageSecretGetWarningSource = `(() => {
	let warned = false;
	return () => {
		if (warned) return;
		warned = true;
		try {
			console.warn(${JSON.stringify(message)});
		} catch {}
	};
})()`
