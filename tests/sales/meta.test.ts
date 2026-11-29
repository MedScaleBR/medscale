import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MetaApiError } from '@/lib/meta/graph'
import {
  sendSalesText,
  sendSalesTemplate,
  sendSalesMedia,
  uploadSalesMedia,
  listApprovedTemplates,
  clearTemplateCache,
} from '@/lib/sales/meta'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json })
const base = { phoneNumberId: 'pn1', token: 'tok', to: '5571999990000' }

beforeEach(() => {
  fetchMock.mockReset()
  clearTemplateCache()
})

describe('envio', () => {
  it('texto manda JSON e devolve o id da Meta e o wa_id do contato', async () => {
    fetchMock.mockResolvedValue(ok({ contacts: [{ input: base.to, wa_id: '557199990000' }], messages: [{ id: 'wamid.1' }] }))
    await expect(sendSalesText({ ...base, body: 'oi' })).resolves.toEqual({ id: 'wamid.1', waId: '557199990000' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/pn1/messages')
    expect(JSON.parse(init.body)).toMatchObject({ to: base.to, type: 'text', text: { body: 'oi' } })
    expect(init.headers.Authorization).toBe('Bearer tok')
  })

  it('sem contacts na resposta, waId é null', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'wamid.1' }] }))
    await expect(sendSalesText({ ...base, body: 'oi' })).resolves.toEqual({ id: 'wamid.1', waId: null })
  })

  it('template leva as variáveis do corpo', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'wamid.2' }] }))
    await sendSalesTemplate({ ...base, name: 'medscale_retomar_conversa', language: 'pt_BR', variables: ['Ana'] })
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.template).toEqual({
      name: 'medscale_retomar_conversa',
      language: { code: 'pt_BR' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'Ana' }] }],
    })
  })

  it('template sem variável não manda components', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'wamid.3' }] }))
    await sendSalesTemplate({ ...base, name: 'x', language: 'pt_BR', variables: [] })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).template.components).toBeUndefined()
  })

  it('documento leva nome do arquivo e legenda; áudio não leva legenda', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'w' }] }))
    await sendSalesMedia({ ...base, kind: 'document', mediaId: 'm1', caption: 'Proposta', filename: 'proposta.pdf' })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).document).toEqual({ id: 'm1', caption: 'Proposta', filename: 'proposta.pdf' })
    await sendSalesMedia({ ...base, kind: 'audio', mediaId: 'm2', caption: 'ignorada', filename: null })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).audio).toEqual({ id: 'm2' })
  })

  it('upload de mídia usa multipart e devolve o id', async () => {
    fetchMock.mockResolvedValue(ok({ id: 'media-9' }))
    const id = await uploadSalesMedia({ phoneNumberId: 'pn1', token: 'tok', bytes: new ArrayBuffer(3), mime: 'image/png', filename: 'a.png' })
    expect(id).toBe('media-9')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/pn1/media')
    expect(init.body).toBeInstanceOf(FormData)
    expect((init.body as FormData).get('messaging_product')).toBe('whatsapp')
  })

  it('erro da Meta vira MetaApiError com o código', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: { message: 'expirou', code: 190 } }) })
    const err = await sendSalesText({ ...base, body: 'oi' }).catch((e) => e)
    expect(err).toBeInstanceOf(MetaApiError)
    expect(err.isTokenExpired).toBe(true)
  })
})

describe('listApprovedTemplates', () => {
  it('pede só aprovados, converte e guarda em cache', async () => {
    fetchMock.mockResolvedValue(
      ok({ data: [{ name: 't', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Oi {{1}}' }] }] })
    )
    const first = await listApprovedTemplates('waba', 'tok')
    const second = await listApprovedTemplates('waba', 'tok')
    expect(first).toEqual(second)
    expect(first[0]).toMatchObject({ name: 't', variableCount: 1, supported: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain('status=APPROVED')
  })
})
