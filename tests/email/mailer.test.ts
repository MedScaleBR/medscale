import { describe, it, expect, beforeEach, vi } from 'vitest'

const transportSend = vi.hoisted(() => vi.fn())
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: transportSend }) } }))

import { sendMail } from '@/lib/email/mailer'

const params = { to: ['a@b.com'], subject: 's', html: 'h', text: 't' }

describe('sendMail', () => {
  beforeEach(() => {
    transportSend.mockReset()
    process.env.SMTP_HOST = 'smtp.test'
    process.env.SMTP_PORT = '465'
    process.env.SMTP_USER = 'u'
    process.env.SMTP_PASS = 'p'
    process.env.SMTP_FROM = 'MedScale <no-reply@test>'
  })

  it('devolve o código do erro do SMTP e a resposta numérica', async () => {
    transportSend.mockRejectedValueOnce(
      Object.assign(new Error('Invalid login: 554 5.7.8 Access Restricted'), { code: 'EAUTH', responseCode: 554 })
    )
    const result = await sendMail(params)
    expect(result).toMatchObject({ sent: false, code: 'EAUTH', responseCode: 554 })
  })

  it('sem código no erro, usa "unknown"', async () => {
    transportSend.mockRejectedValueOnce(new Error('boom a@b.com'))
    const result = await sendMail(params)
    expect(result.code).toBe('unknown')
    expect(result.responseCode).toBeUndefined()
  })

  it('descarta código fora do formato esperado (pode carregar dado pessoal)', async () => {
    transportSend.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'falhou para a@b.com', responseCode: '5xx' }))
    const result = await sendMail(params)
    expect(result.code).toBe('unknown')
    expect(result.responseCode).toBeUndefined()
  })

  it('envio ok não traz código', async () => {
    transportSend.mockResolvedValueOnce({})
    expect(await sendMail(params)).toEqual({ sent: true })
  })
})
