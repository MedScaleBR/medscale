import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  prodoctorRequest,
  toProdoctorDate,
  fromProdoctorDate,
  prodoctorErrorText,
  ProdoctorAuthError,
  ProdoctorRateLimitError,
  ProdoctorUnavailableError,
  ProdoctorValidationError,
} from '@/lib/prodoctor/client'

const creds = { apiKey: 'chave-secreta-123', apiPassword: 'senha-secreta-456' }

function resposta(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
}

afterEach(() => vi.restoreAllMocks())

describe('prodoctorRequest', () => {
  it('envia cabeçalhos de auth e fuso', async () => {
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(resposta(200, { payload: {} }))
    await prodoctorRequest(creds, 'POST', '/api/v1/Agenda/Livres', { a: 1 })
    const [url, init] = spy.mock.calls[0]
    expect(String(url)).toBe('https://open-api.prodoctor.net/api/v1/Agenda/Livres')
    const h = (init as RequestInit).headers as Record<string, string>
    expect(h['X-APIKEY']).toBe(creds.apiKey)
    expect(h['X-APIPASSWORD']).toBe(creds.apiPassword)
    expect(h['X-APITIMEZONE']).toBe('-03:00')
    expect(h['X-APITIMEZONENAME']).toBe('America/Sao_Paulo')
    expect(h['Content-Type']).toBe('application/json')
    expect((init as RequestInit).method).toBe('POST')
    expect((init as RequestInit).body).toBe(JSON.stringify({ a: 1 }))
  })

  it('devolve payload em 200', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(resposta(200, { payload: { id: 7 } }))
    await expect(prodoctorRequest(creds, 'GET', '/x')).resolves.toEqual({ id: 7 })
  })

  it('401 vira ProdoctorAuthError', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(resposta(401, {}))
    await expect(prodoctorRequest(creds, 'GET', '/x')).rejects.toBeInstanceOf(ProdoctorAuthError)
  })

  it('429 vira ProdoctorRateLimitError sem repetir', async () => {
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(resposta(429, {}))
    await expect(prodoctorRequest(creds, 'GET', '/x')).rejects.toBeInstanceOf(ProdoctorRateLimitError)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('500 vira ProdoctorUnavailableError', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(resposta(500, 'erro'))
    await expect(prodoctorRequest(creds, 'GET', '/x')).rejects.toBeInstanceOf(ProdoctorUnavailableError)
  })

  it('fetch rejeitado vira ProdoctorUnavailableError', async () => {
    vi.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNRESET'))
    await expect(prodoctorRequest(creds, 'GET', '/x')).rejects.toBeInstanceOf(ProdoctorUnavailableError)
  })

  it('JSON inválido vira ProdoctorUnavailableError', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(resposta(200, '<html>'))
    await expect(prodoctorRequest(creds, 'GET', '/x')).rejects.toBeInstanceOf(ProdoctorUnavailableError)
  })

  it('400 vira ProdoctorValidationError', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      resposta(400, { payload: null, message: { model: [{ model: 'm', field: 'f', errors: ['Campo obrigatório'] }] } })
    )
    const err = await prodoctorRequest(creds, 'POST', '/x', {}).catch((e: unknown) => e as Error & { alerts?: unknown }) as Error & { alerts?: unknown }
    expect(err).toBeInstanceOf(ProdoctorValidationError)
    expect(err.message).toContain('Campo obrigatório')
  })

  it('envelope com erro em 200 vira ProdoctorValidationError', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      resposta(200, { payload: null, message: { system: { message: 'Horário ocupado' } } })
    )
    const err = await prodoctorRequest(creds, 'POST', '/x', {}).catch((e: unknown) => e as Error & { alerts?: unknown }) as Error & { alerts?: unknown }
    expect(err).toBeInstanceOf(ProdoctorValidationError)
    expect(err.message).toContain('Horário ocupado')
  })

  it('suprimirAlerta vira ProdoctorValidationError com alerts', async () => {
    const alerta = { titulo: 'Conflito', mensagem: 'Paciente já agendado', tipo: 2 }
    vi.spyOn(global, 'fetch').mockResolvedValue(
      resposta(200, { payload: {}, message: { suprimirAlerta: [alerta] } })
    )
    const err = await prodoctorRequest(creds, 'POST', '/x', {}).catch((e: unknown) => e as Error & { alerts?: unknown }) as Error & { alerts?: unknown }
    expect(err).toBeInstanceOf(ProdoctorValidationError)
    expect(err.alerts).toEqual([alerta])
  })

  it('erro não expõe a senha', async () => {
    vi.spyOn(global, 'fetch').mockRejectedValue(new Error(`falha com ${creds.apiPassword}`))
    const err = await prodoctorRequest(creds, 'GET', '/x').catch((e: unknown) => e as Error & { alerts?: unknown }) as Error & { alerts?: unknown }
    expect(String(err)).not.toContain(creds.apiPassword)
    expect(err.message).not.toContain(creds.apiPassword)
    expect(String(err)).not.toContain(creds.apiKey)
  })
})

describe('prodoctorRequest: casos extras', () => {
  const rejeita = (r: Response) => {
    vi.spyOn(global, 'fetch').mockResolvedValue(r)
    return prodoctorRequest<unknown>(creds, 'POST', '/x', {}).catch((e: unknown) => e as Error) as Promise<Error>
  }

  it('403 vira ProdoctorAuthError', async () => {
    expect(await rejeita(resposta(403, {}))).toBeInstanceOf(ProdoctorAuthError)
  })

  it('400 com corpo ilegível vira ProdoctorValidationError', async () => {
    expect(await rejeita(resposta(400, '<html>'))).toBeInstanceOf(ProdoctorValidationError)
  })

  it('404 vira ProdoctorValidationError', async () => {
    const err = await rejeita(resposta(404, {}))
    expect(err).toBeInstanceOf(ProdoctorValidationError)
    expect((err as ProdoctorValidationError).status).toBe(404)
  })

  it('system só com título falha usando o título', async () => {
    const err = await rejeita(resposta(200, { payload: null, message: { system: { title: 'Atenção', message: '' } } }))
    expect(err).toBeInstanceOf(ProdoctorValidationError)
    expect(err.message).toContain('Atenção')
  })

  it('model sem errors falha usando o campo', async () => {
    const err = await rejeita(resposta(200, { payload: null, message: { model: [{ model: 'm', field: 'cpf', errors: [] }] } }))
    expect(err).toBeInstanceOf(ProdoctorValidationError)
    expect(err.message).toContain('cpf')
  })

  it('model vazio de texto falha com frase genérica', async () => {
    const err = await rejeita(resposta(200, { payload: null, message: { model: [{}] } }))
    expect(err).toBeInstanceOf(ProdoctorValidationError)
    expect(err.message).toBe('O ProDoctor recusou a operação.')
  })

  it('message vazio não é falha', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(resposta(200, { payload: 5, message: { model: [], system: null, suprimirAlerta: [] } }))
    await expect(prodoctorRequest(creds, 'GET', '/x')).resolves.toBe(5)
  })

  it('PRODOCTOR_BASE_URL sobrescreve a base e ignora barra final', async () => {
    vi.stubEnv('PRODOCTOR_BASE_URL', 'https://teste.local/')
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(resposta(200, { payload: 1 }))
    await prodoctorRequest(creds, 'GET', '/api/x')
    expect(String(spy.mock.calls[0][0])).toBe('https://teste.local/api/x')
    vi.unstubAllEnvs()
  })

  it('passa um signal (timeout) ao fetch', async () => {
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(resposta(200, { payload: 1 }))
    await prodoctorRequest(creds, 'GET', '/x')
    expect((spy.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal)
  })
})

describe('datas', () => {
  it('converte ISO para BR e de volta', () => {
    expect(toProdoctorDate('2026-12-09')).toBe('09/12/2026')
    expect(fromProdoctorDate('09/12/2026')).toBe('2026-12-09')
    expect(fromProdoctorDate('2026-12-09T00:00:00')).toBe('2026-12-09')
  })
})

describe('prodoctorErrorText', () => {
  it('traduz cada tipo de erro', () => {
    expect(prodoctorErrorText(new ProdoctorAuthError('x', 401))).toBe('Chave ou senha do ProDoctor recusadas (ou contrato inativo).')
    expect(prodoctorErrorText(new ProdoctorRateLimitError('x', 429))).toBe('Limite de requisições do ProDoctor atingido.')
    expect(prodoctorErrorText(new ProdoctorUnavailableError('x', 500))).toBe('ProDoctor fora do ar ou sem resposta.')
    expect(prodoctorErrorText(new ProdoctorValidationError('Horário ocupado', 200, []))).toBe('Horário ocupado')
    expect(prodoctorErrorText(new Error('boom'))).toBe('Erro inesperado ao falar com o ProDoctor.')
  })
})
