# Conversas comerciais no /admin — design

Data: 2026-11-28
Status: aprovado no brainstorm, aguardando revisão do spec

## Objetivo

Os 3 sócios da MedScale passam a atender leads e prospects por um número de
WhatsApp interno, lendo e respondendo pelo `/admin`. O número não roda chatbot:
a Clara e todo o seu fluxo nunca tocam esse número.

## Decisões tomadas

| Tema | Decisão |
|------|---------|
| Público do número | Leads e prospects (comercial) |
| Quantidade de números | Um só, sem previsão de outros |
| Coexistência | **Não.** Número registrado só na Cloud API; não fica em nenhum app do WhatsApp |
| Iniciar conversa | Sim, por template; também para retomar após a janela de 24h |
| Controle de lead | Conversa + etapa do funil + anotações internas (sem responsável por lead) |
| Mídia | Receber e enviar (imagem, áudio, vídeo, documento; gravar áudio no painel) |
| Templates | Conjunto inicial criado na conexão **e** seletor com todos os aprovados do WABA |
| Avisos | Lista em tempo real + push no iPhone pelo app salvo na tela de início |
| Arquitetura | Módulo próprio, separado das tabelas e do fluxo das clínicas |

Consequência de não usar coexistência: o painel é a única forma de ler e
responder. Push, contador de não lidas e envio de mídia pelo painel são
essenciais, não acessórios.

## Fora do escopo

- Importar histórico antigo de conversas.
- Envio em massa / campanhas.
- Responsável (dono) por lead.
- Criar ou editar templates no painel.
- Templates com cabeçalho de mídia ou botões com variável (aparecem como "ainda
  não suportado").
- Mais de um número.

## 1. Dados

Migration nova `supabase/migration_sales_conversas.sql`, refletida em
`supabase/schema.sql` e `types/database.ts`. RLS em todas as tabelas: leitura e
escrita só para `public.is_medscale_admin()`. O webhook grava com o service role.

### `sales_whatsapp_connection`

Uma linha só (restrição `singleton boolean primary key default true check (singleton)`).

- `waba_id text not null`
- `phone_number_id text not null unique`
- `display_phone_number text`
- `verified_name text`
- `meta_token text not null` — criptografado com `encryptToken`
- `whatsapp_pin text` — PIN do registro, criptografado
- `templates_seeded_at timestamptz`
- `connected_at timestamptz not null default now()`
- `connected_by uuid references auth.users(id)`

### `sales_leads`

- `id uuid pk`
- `phone text not null unique` — E.164 sem `+` (formato do `wa_id`)
- `profile_name text` — nome do perfil do WhatsApp, atualizado a cada mensagem
- `display_name text` — editado pelos sócios; tem prioridade na exibição
- `stage text not null default 'novo'` check em
  `novo | em_conversa | demo_marcada | fechou | perdido`
- `notes text` — anotações internas
- `last_message_at timestamptz`
- `last_inbound_at timestamptz` — base da janela de 24h
- `last_message_preview text`
- `unread_count int not null default 0`
- `created_at timestamptz not null default now()`

Índice em `last_message_at desc`.

### `sales_messages`

- `id uuid pk`
- `lead_id uuid not null references sales_leads on delete cascade`
- `direction text not null` check `in | out`
- `type text not null` check `text | image | audio | video | document | template | outro`
- `body text` — texto, legenda ou texto final do template
- `media_path text` — caminho no bucket `sales-media`
- `media_mime text`
- `media_filename text`
- `template_name text`
- `whatsapp_id text unique` — evita duplicar quando a Meta reenvia
- `status text not null default 'enviando'` check
  `recebida | enviando | enviada | entregue | lida | falhou`
- `error text`
- `sent_by uuid references auth.users(id)` — sócio que enviou
- `created_at timestamptz not null default now()`

Índice em `(lead_id, created_at)`.

### Storage

Bucket privado `sales-media`. Policies só para `is_medscale_admin()`. A tela usa
URL assinada de curta duração. Caminho: `<lead_id>/<message_id>.<ext>`.

### Realtime

`sales_leads` e `sales_messages` entram na publicação `supabase_realtime`. A RLS
limita quem recebe os eventos.

## 2. Webhook

Em `app/api/whatsapp/webhook/route.ts`, logo depois de validar a assinatura (o
número interno é conectado pelo App único da MedScale, então vale
`META_APP_SECRET`):

1. Se o `phone_number_id` do evento for o da `sales_whatsapp_connection`, chama
   `handleSalesWebhook(value)` de `lib/sales/webhook.ts` e retorna 200. Nada da
   Clara roda antes nem depois.
2. A busca do número interno usa cache em memória curto (~60 s), invalidado ao
   conectar e ao desconectar, para não custar uma consulta a cada mensagem das
   clínicas.
3. A checagem fica antes da busca em `bot_config`.

`handleSalesWebhook`:

- **`messages`**: faz upsert do lead pelo `from` (atualiza `profile_name` pelo
  `contacts[0].profile.name`), grava a mensagem com `direction = in` e
  `status = recebida` (ignora `whatsapp_id` repetido), atualiza `last_inbound_at`,
  `last_message_at`, `last_message_preview` e incrementa `unread_count`. Se o
  lead estiver em `novo` e já houver mensagem de saída, passa para
  `em_conversa`. A mídia é baixada em `after()` pelo id da Meta e salva no
  bucket. Se falhar, a mensagem fica com `error = 'mídia indisponível'`. Depois
  dispara `sendSalesPush`.
- **`statuses`**: atualiza `status` (e `error`, em falha) pelo `whatsapp_id`. Um
  status nunca regride (ex.: `lida` não volta para `entregue`).
- Outros campos: ignorados.

Erros internos vão para o Sentry (`area: 'sales'`) e a resposta à Meta é sempre 200.

### Separação garantida

- O endpoint de conexão de vendas recusa um `phone_number_id` que já esteja em
  `bot_config`.
- `app/api/whatsapp/embedded-signup/route.ts` (fluxo da Clara) recusa o
  `phone_number_id` da conexão de vendas.
- Teste de webhook que falha se qualquer código da Clara for chamado para o
  número interno.

## 3. Conexão do número

Tela `/admin/conversas` sem conexão: cartão explicando o requisito (o número
não pode estar ativo em nenhum WhatsApp, nem pessoal nem Business; se estiver,
apagar a conta nele antes) e o botão "Conectar número".

O botão reaproveita o SDK da Meta e o `WhatsAppConnectButton` no fluxo padrão,
sem coexistência. A Meta verifica o número por SMS ou ligação na própria janela.

`POST /api/admin/sales/whatsapp/connect` (exige `is_medscale_admin`):

1. `exchangeEmbeddedSignupCode` → `subscribeAppToWaba` →
   `registerPhoneNumber` (com `generatePin`) → `fetchPhoneNumberInfo`.
2. Recusa número já presente em `bot_config`.
3. Só grava a conexão se todos os passos derem certo.
4. Cria os templates iniciais (abaixo) sem bloquear a conexão. Falha vai para o
   Sentry e `templates_seeded_at` fica nulo. Um botão "Recriar templates"
   aparece enquanto ele estiver nulo.

`DELETE /api/admin/sales/whatsapp/connect`: apaga só a conexão e mantém leads e
mensagens. Confirmação feita na própria tela.

Token inválido ou revogado (erro 190 da Meta ao enviar): banner "Reconecte o
número" no topo da tela.

## 4. Templates

### Conjunto inicial

Criado na conexão por `ensureSalesTemplates(wabaId, token)` em
`lib/sales/templates.ts`, seguindo o padrão de `lib/meta/whatsapp-templates.ts`
(cria só os que não existem; idioma `pt_BR`).

1. `medscale_primeiro_contato` — MARKETING
   "Olá, {{1}}! Aqui é o {{2}}, da MedScale. Ajudamos clínicas a automatizar o
   atendimento no WhatsApp e a organizar agenda e financeiro. Posso te mostrar
   em 15 minutos como funciona?"
2. `medscale_retomar_conversa` — MARKETING
   "Oi, {{1}}! Passando para retomar nossa conversa sobre a MedScale. Ficou
   alguma dúvida que eu possa responder?"
3. `medscale_confirmar_demo` — UTILITY
   "Olá, {{1}}! Confirmando nossa demonstração da MedScale em {{2}} às {{3}}.
   Se surgir algum imprevisto, é só responder esta mensagem."

Cada um com exemplos das variáveis, exigidos pela Meta.

### Seletor

`GET /api/admin/sales/templates` lista os templates `APPROVED` do WABA (cache
curto). A tela mostra um campo para cada `{{n}}` do corpo e a prévia do texto
final. O `{{1}}` vem preenchido com o nome do lead. Templates com cabeçalho de
mídia ou botões com variável aparecem desabilitados com "ainda não suportado".

## 5. Envio

`POST /api/admin/sales/messages` (exige `is_medscale_admin`), com corpo em um
destes formatos:

- `{ leadId, type: 'text', body }`
- `{ leadId, type: 'template', templateName, language, variables[] }`
- multipart com arquivo para `image | audio | video | document` (+ legenda opcional)

Regras:

- **Janela de 24h**: texto e mídia só se `now - last_inbound_at < 24h`,
  checado no servidor. Fora da janela, só template.
- **Limites da Meta**, checados antes do envio: imagem 5 MB (jpeg/png), áudio
  16 MB (aac, mp4, mpeg, amr, ogg/opus), vídeo 16 MB (mp4, 3gp), documento
  100 MB.
- **Mídia**: o arquivo sobe para o bucket, depois para a Meta (`/media`) e então
  é enviado pelo id.
- A mensagem é gravada como `enviando`. O retorno da Meta grava o
  `whatsapp_id` e muda para `enviada`. Em erro, muda para `falhou` com a
  mensagem da Meta. A tela oferece "tentar de novo".
- Atualiza `last_message_at` e `last_message_preview` do lead.

**Áudio gravado no navegador (risco)**: a Meta não aceita WebM. O Safari do
iPhone grava em MP4/AAC, que é aceito. A implementação deve detectar o formato
com `MediaRecorder.isTypeSupported` e preferir `audio/mp4` e depois
`audio/ogg;codecs=opus`. Se o navegador não oferecer nenhum formato aceito, o
botão de gravar fica oculto naquele navegador (anexar arquivo de áudio continua
disponível). Conversão no servidor fica fora do escopo.

**Nova conversa**: o botão "Nova conversa" abre um campo de telefone
(normalizado para +55 quando vier sem DDI) e a escolha obrigatória de template.
Cria o lead em `novo`, ou reaproveita um lead que já exista com aquele telefone.

## 6. Telas — `/admin/conversas`

- Item "Conversas" no `AdminNav` com contador da soma de `unread_count`,
  somado a `getNavCounts`.
- Duas colunas no computador. No celular, lista e conversa ficam em telas
  separadas.
- **Lista**:
  - Mostra nome (`display_name`, ou `profile_name`, ou telefone formatado),
    prévia da última mensagem, hora, selo de não lidas e chip da etapa.
  - Filtro por etapa e busca por nome ou pelos 8 dígitos finais do telefone.
  - Ordem: não lidas primeiro, depois `last_message_at` desc.
  - Botão "Nova conversa".
- **Conversa**:
  - Balões no estilo do `/bot`, com imagem, player de áudio, vídeo e cartão de
    documento (URL assinada).
  - Status das enviadas: ✓ enviada, ✓✓ entregue, lida e falhou com o motivo.
  - Abrir a conversa zera `unread_count`.
  - Campo de resposta com janela aberta: texto, anexo e gravar áudio, mais o
    tempo restante da janela.
  - Campo de resposta com janela fechada: aviso e seletor de template.
- **Painel do lead** (aba no celular): nome editável, telefone, seletor de etapa
  e anotações com salvamento automático e a nota "o lead não vê isto".
- **Cabeçalho**: número conectado e "Desconectar".
- **Tempo real**: assinatura do Supabase Realtime em `sales_leads` e
  `sales_messages`, atualizando lista e conversa sem recarregar.

## 7. Push e app na tela de início

- Manifest só do admin: `app/(admin)/admin/manifest.webmanifest` (ou rota
  equivalente), ligado pelo `metadata.manifest` do layout do admin. Nome
  "MedScale Admin", `start_url: /admin/conversas`, `scope: /admin`,
  `display: standalone`, ícones existentes. Não afeta as páginas das clínicas.
  Conferir na doc do Next 16 (`node_modules/next/dist/docs/`) como declarar o
  manifest por segmento.
- Reaproveita `public/sw.js`, garantindo que o clique na notificação abra o
  `url` do payload.
- Botão "Ativar notificações" na tela de Conversas, que reaproveita
  `lib/push/client.ts` e `/api/push/subscribe`. No iPhone fora do modo
  standalone, mostra a instrução "Safari → Compartilhar → Adicionar à Tela de
  Início" no lugar do botão (iOS 16.4+).
- `sendSalesPush(payload)` em `lib/sales/push.ts`: busca os usuários com
  `is_medscale_admin` e manda para os aparelhos deles em `push_subscriptions`.
  Nunca usa `memberships`, então nunca alcança usuários de clínicas. O payload
  leva título com o nome do lead, corpo com o texto ou `[áudio]`, `[imagem]`
  etc., e `url` `/admin/conversas?lead=<id>`. Remove a inscrição que responder
  404/410. Erros nunca derrubam o webhook.

## 8. Testes (Vitest)

- `tests/sales/webhook.test.ts`:
  - número interno vai para `handleSalesWebhook` e nenhuma função da Clara é
    chamada (espiões);
  - grava a mensagem de entrada e atualiza o lead;
  - não duplica um `whatsapp_id` repetido;
  - atualiza status sem regredir;
  - número de clínica segue o fluxo normal.
- `tests/sales/connect-route.test.ts`:
  - recusa quem não é admin;
  - recusa número que já está em `bot_config`;
  - não grava nada se um passo da Meta falhar;
  - grava a conexão e tenta criar os templates.
- `tests/sales/messages-route.test.ts`:
  - recusa texto e mídia fora da janela de 24h;
  - aceita template fora da janela;
  - monta as variáveis do template;
  - recusa arquivo acima do limite;
  - marca `falhou` em erro da Meta.
- `tests/sales/push.test.ts`: só envia para admins da MedScale; remove a
  inscrição expirada.
- `tests/sales/templates.test.ts`: o formato dos templates iniciais aceito pela
  Meta; só cria os que faltam.
- Teste do fluxo da Clara: `embedded-signup` recusa o número interno.

## Ordem de deploy

1. Aplicar a migration (tabelas, RLS, bucket, realtime) no dev e no prod antes
   do deploy.
2. Deploy.
3. Conectar o número pelo `/admin/conversas` e conferir que os templates foram
   criados.
4. Cada sócio instala o app na tela de início do iPhone e ativa as
   notificações.
5. Teste real: mensagem de um celular para o número, resposta pelo painel,
   template para um número novo.

## Ajustes do plano (2026-11-28)

1. Push: tabela própria `sales_push_subscriptions` (user_id, endpoint único) e rota `/api/admin/sales/push`, porque `push_subscriptions` exige workspace_id e a rota atual exige sessão de workspace; isola o push comercial do das clínicas.
2. Upload de mídia: o navegador sobe o arquivo direto no bucket por URL assinada de upload (limite ~4,5 MB de corpo das funções Vercel); a rota de envio recebe só o caminho.
3. Contador do menu: conta leads com `unread_count > 0` ("conversas não lidas").
4. Retry de template: `sales_messages` ganha `template_language` e `template_variables jsonb`.
5. Gravação atômica: entrada e status passam por funções SQL (`sales_record_inbound`, `sales_apply_status`).
