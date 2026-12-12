export function downloadBlob(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob)
	const link = document.createElement('a')
	link.href = url
	link.download = name
	link.style.display = 'none'
	document.body.append(link)
	link.click()
	globalThis.setTimeout(() => {
		link.remove()
		URL.revokeObjectURL(url)
	}, 1000)
}
