# Lembrete de retorno

O médico registra "retorno em 3 meses". Perto da data, a Clara avisa o paciente pelo WhatsApp e oferece marcar.

## Decisões

- **Registro** na tela Retornos (`/retornos`, módulo `return_reminders`), independente de `patients` e `appointments`: paciente que só existe no ProDoctor entra pelo código de lá. Sem campo de motivo.
- **Aceite** perguntado na consulta e gravado com autor e data. Sem aceite, o retorno fica só na lista da equipe.
- **Quando**: 15 dias antes (10 no retorno de até 45 dias); segunda e última tentativa 7 dias depois, sem resposta. Dias úteis, 10h às 16h de São Paulo, só com a agenda aberta para a data.
- **Não envia** com consulta marcada (MedScale ou ProDoctor), conversa pausada, pedido para não receber, cadastro do ProDoctor inativo ou que não aceita mensagens. ProDoctor sem resposta = não envia e tenta na rodada seguinte.
- **Template `return_reminder` em MARKETING**: a Meta trata chamada para ação a quem já é cliente como marketing, mesmo a pedido.
- **Nunca duas vezes**: `claim_return_reminder_send` reserva a tentativa no banco antes do envio. Resultado incerto fica `reserved` ("Verificar" na tela) e nunca é reenviado; só recusa da Meta (4xx) permite nova tentativa, no dia seguinte. Mínimo de 7 dias entre avisos ao mesmo paciente.
- **Resposta** segue o fluxo normal da Clara, que recebe o contexto do aviso na parte variável do prompt.

## Fora desta etapa

Importar os RetornosProgramados do ProDoctor.

## Implantação

1. Aplicar `supabase/migration_lembrete_retorno.sql`.
2. Criar o template com `npm run whatsapp:templates` e esperar a aprovação da Meta.
3. Deploy.
4. Agendar o job `return-reminders` de `supabase/cron.sql`.
5. Ligar o módulo "Lembrete de retorno" da clínica no /admin.

Antes do passo 5, confirmar com a chave da clínica, só leitura: permissão para Pacientes/Detalhar e Agenda/Buscar, e se consulta desmarcada some de Agenda/Buscar.
