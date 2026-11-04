import nodemailer from 'nodemailer'
import type { MembershipRole } from '@/types/database'
import { buildInviteEmail } from '@/lib/email/templates/invite'

interface SendInviteEmailParams {
  to: string
  accountName: string
  token: string
  inviterName: string
  role?: MembershipRole
}

let cachedTransporter: ReturnType<typeof nodemailer.createTransport> | null = null

function getTransporter() {
  if (cachedTransporter) return cachedTransporter

  const host = process.env.SMTP_HOST
  const port = process.env.SMTP_PORT
  const user = process.env.SMTP_USER
  const pass = process.env.SMTP_PASS
  if (!host || !port || !user || !pass) return null

  cachedTransporter = nodemailer.createTransport({
    host,
    port: Number(port),
    secure: Number(port) === 465,
    auth: { user, pass },
  })
  return cachedTransporter
}

// Envia o e-mail de convite via SMTP (Nodemailer). Sem as variáveis SMTP_*
// configuradas, o convite continua sendo criado normalmente no banco (a tela
// de admin mostra o link para copiar/colar manualmente) — só o disparo do
// e-mail é pulado.
export async function sendInviteEmail({
  to,
  accountName,
  token,
  inviterName,
  role,
}: SendInviteEmailParams): Promise<{ sent: boolean; error?: string }> {
  const transporter = getTransporter()
  const from = process.env.SMTP_FROM

  if (!transporter || !from) {
    console.warn(`SMTP_* não configuradas — convite para ${to} não foi enviado por e-mail.`)
    return { sent: false, error: 'not_configured' }
  }

  const inviteUrl = `${process.env.NEXT_PUBLIC_APP_URL}/invite/${token}`
  const { subject, html, text } = buildInviteEmail({
    inviterName,
    accountName,
    inviteUrl,
    recipientEmail: to,
    role,
  })

  try {
    await transporter.sendMail({ from, to, subject, html, text })

    return { sent: true }
  } catch (err) {
    return { sent: false, error: String(err) }
  }
}

export interface MailAttachment {
  filename: string
  content: Buffer
  contentType: string
}

/** O SMTP está configurado? Sem ele, os avisos por e-mail são pulados em silêncio. */
export function isMailerConfigured(): boolean {
  return Boolean(getTransporter() && process.env.SMTP_FROM)
}

export interface SendMailResult {
  sent: boolean
  /** Mensagem crua do erro. Pode conter e-mail do destinatário: não logar. */
  error?: string
  /** Código do Nodemailer (EAUTH, ECONNECTION, ETIMEDOUT...). Seguro para log. */
  code?: string
  /** Código de resposta do servidor SMTP (ex.: 554). Seguro para log. */
  responseCode?: number
}

// Só aceita código no formato do Nodemailer, para nada pessoal vazar no log.
function errorCodes(err: unknown): Pick<SendMailResult, 'code' | 'responseCode'> {
  const e = (err ?? {}) as { code?: unknown; responseCode?: unknown }
  const code = typeof e.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(e.code) ? e.code : 'unknown'
  const responseCode = typeof e.responseCode === 'number' && Number.isInteger(e.responseCode) ? e.responseCode : undefined
  return responseCode === undefined ? { code } : { code, responseCode }
}

// Envio genérico (avisos internos). Nunca loga destinatário nem conteúdo.
export async function sendMail(params: {
  to: string[]
  subject: string
  html: string
  text: string
  attachments?: MailAttachment[]
}): Promise<SendMailResult> {
  const transporter = getTransporter()
  const from = process.env.SMTP_FROM
  if (!transporter || !from) return { sent: false, error: 'not_configured', code: 'not_configured' }
  try {
    await transporter.sendMail({ from, ...params })
    return { sent: true }
  } catch (err) {
    return { sent: false, error: String(err), ...errorCodes(err) }
  }
}
