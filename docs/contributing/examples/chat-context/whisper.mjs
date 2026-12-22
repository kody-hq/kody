// Reference speech adapter for local tests. Supply the model explicitly.
// Requires ffmpeg, ffprobe and whisper-cli from whisper.cpp on PATH.
// Runs on the machine hosting speech recognition, never in a Kody Worker.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function recognizeLocally({ bytes, layout }, model) {
	if (!model || !bytes.length || bytes.length > 3 * 1024 * 1024)
		throw new Error('Supply a local model and a short recording.')
	const input = [
		'-v',
		'error',
		'-protocol_whitelist',
		'pipe',
		'-format_whitelist',
		'wav,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2',
		'-i',
		'pipe:0',
	]
	const options = {
		input: bytes,
		timeout: 10000,
		maxBuffer: 16384,
		stdio: ['pipe', 'pipe', 'pipe'],
	}
	const channels = Number(
		execFileSync(
			'ffprobe',
			[
				...input,
				'-count_packets',
				'-select_streams',
				'a:0',
				'-show_entries',
				'stream=channels',
				'-of',
				'csv=p=0',
			],
			options,
		)
			.toString()
			.trim(),
	)
	if (!Number.isInteger(channels) || channels < 1)
		throw new Error('Expected a decodable audio track.')
	const separate = layout === 'tab-mic' && channels === 2
	const work = mkdtempSync(join(tmpdir(), 'kody-speech-'))
	try {
		const file = join(work, 'input.wav')
		const base = join(work, 'result')
		// Cap decoded audio as well as uploaded bytes. Never silently truncate a call.
		execFileSync(
			'ffmpeg',
			[
				...input,
				'-map',
				'0:a:0',
				'-vn',
				'-t',
				'61',
				'-ac',
				separate ? '2' : '1',
				'-ar',
				'16000',
				'-c:a',
				'pcm_s16le',
				file,
			],
			options,
		)
		const duration = Number(
			execFileSync(
				'ffprobe',
				[
					'-v',
					'error',
					'-show_entries',
					'format=duration',
					'-of',
					'csv=p=0',
					file,
				],
				{ timeout: 3000, encoding: 'utf8' },
			),
		)
		if (!duration || duration > 60)
			throw new Error('This local adapter accepts up to 60 seconds.')
		execFileSync(
			'whisper-cli',
			[
				'-ng',
				'-m',
				model,
				'-oj',
				'-p',
				'1',
				'-t',
				'4',
				'-of',
				base,
				...(separate ? ['-di'] : []),
				'-f',
				file,
			],
			{
				timeout: 20000,
				stdio: ['ignore', 'pipe', 'pipe'],
				maxBuffer: 512 * 1024,
			},
		)
		const { transcription } = JSON.parse(readFileSync(base + '.json', 'utf8'))
		return transcription
			.filter((line) => line.text.trim())
			.map(({ offsets, text, speaker }) => ({
				start_ms: offsets.from,
				end_ms: offsets.to,
				text: text.trim(),
				...(separate &&
					(speaker === '0' || speaker === '1') && { channel: Number(speaker) }),
			}))
	} finally {
		rmSync(work, { recursive: true, force: true })
	}
}
