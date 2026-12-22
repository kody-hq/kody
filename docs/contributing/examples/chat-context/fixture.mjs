// Optional macOS fixture. No real meeting, microphone or speech API.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const folder = mkdtempSync(join(tmpdir(), 'kody-voices-'))
const tab = join(folder, 'tab.aiff')
const mic = join(folder, 'mic.aiff')
const stereo = resolve('call.wav')
const mono = resolve('mixed.wav')
try {
	execFileSync('say', [
		'-v',
		'Samantha',
		'-o',
		tab,
		"Let's keep the pier dark so the lanterns stand out.",
	])
	execFileSync('say', [
		'-v',
		'Daniel',
		'-o',
		mic,
		"I'll make the lighthouse brighter for the next play test.",
	])
	execFileSync('ffmpeg', [
		'-v',
		'error',
		'-n',
		'-i',
		tab,
		'-i',
		mic,
		'-filter_complex',
		'[0:a]aformat=channel_layouts=mono,adelay=300,apad[left];[1:a]aformat=channel_layouts=mono,adelay=5000,apad[right];[left][right]join=inputs=2:channel_layout=stereo',
		'-ar',
		'16000',
		'-t',
		'10',
		'-c:a',
		'pcm_s16le',
		stereo,
	])
	execFileSync('ffmpeg', ['-v', 'error', '-n', '-i', stereo, '-ac', '1', mono])
	console.log(stereo, mono)
} finally {
	rmSync(folder, { recursive: true, force: true })
}
