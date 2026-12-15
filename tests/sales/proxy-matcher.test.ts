import { describe, it, expect } from 'vitest'
import { config } from '@/proxy'

// O matcher do Next ancora o padrão do início ao fim do path.
const re = new RegExp(`^${config.matcher[0]}$`)

describe('matcher do proxy', () => {
  it('não intercepta manifest, ícones e service worker', () => {
    for (const p of ['/admin.webmanifest', '/admin-icon-192.png', '/admin-icon-512.png', '/sw.js']) {
      expect(re.test(p), p).toBe(false)
    }
  })
  it('não intercepta o vídeo e a capa da landing', () => {
    for (const p of ['/medscale-88s.mp4', '/capa-video.jpg']) {
      expect(re.test(p), p).toBe(false)
    }
  })
  it('continua interceptando as páginas do admin', () => {
    expect(re.test('/admin/conversas')).toBe(true)
  })
})
