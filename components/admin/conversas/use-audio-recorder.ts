'use client'

import { useRef, useState } from 'react'

// A Meta não aceita WebM. Só oferecemos gravar quando o navegador grava num
// formato aceito (Safari/iPhone: audio/mp4).
const ACCEPTED = ['audio/mp4', 'audio/ogg;codecs=opus', 'audio/aac', 'audio/mpeg']

export function pickRecordingMime(): string | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return null
  return ACCEPTED.find((m) => MediaRecorder.isTypeSupported(m)) ?? null
}

export function useAudioRecorder() {
  const [recording, setRecording] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  const mime = pickRecordingMime()

  const start = async () => {
    if (!mime) return
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const r = new MediaRecorder(stream, { mimeType: mime })
    chunks.current = []
    r.ondataavailable = (e) => {
      if (e.data.size) chunks.current.push(e.data)
    }
    r.start()
    recorder.current = r
    setRecording(true)
  }

  const stop = () =>
    new Promise<File | null>((resolve) => {
      const r = recorder.current
      if (!r) return resolve(null)
      r.onstop = () => {
        r.stream.getTracks().forEach((t) => t.stop())
        setRecording(false)
        const type = (mime ?? 'audio/mp4').split(';')[0]
        const ext = type === 'audio/mp4' ? 'm4a' : type.split('/')[1]
        resolve(new File(chunks.current, `audio-${Date.now()}.${ext}`, { type }))
      }
      r.stop()
    })

  const cancel = () => {
    const r = recorder.current
    if (!r) return
    r.onstop = () => r.stream.getTracks().forEach((t) => t.stop())
    r.stop()
    setRecording(false)
  }

  return { supported: Boolean(mime), recording, start, stop, cancel }
}
