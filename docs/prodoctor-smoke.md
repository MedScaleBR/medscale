# ProDoctor: smoke test e implantação

Alguns comportamentos da API não estão claros no swagger. Este teste, feito uma vez por contrato real, confirma cada um antes de ligar a integração para uma clínica.

## O que o teste precisa confirmar

1. **Agenda/Detalhar**: o que volta para um horário livre e para um "agendamento vazio". E se Agenda/Alterar com `agendamentoOrigem` preenche o vazio.
2. **Horário já ocupado**: qual a resposta ao tentar marcar de novo o mesmo horário.
3. **Telefone**: se Pacientes/Inserir exige `tipoTelefone` (hoje mandamos `telefone1` sem ele).
4. **Desmarcar repetido**: o que Agenda/Desmarcar responde quando o horário já está livre.
5. **Convênio sem carteirinha**: se um convênio sem carteirinha bloqueia o Inserir.

Anote o que vier de cada um. Se algo for diferente do esperado, não ligue a clínica; ajuste o código primeiro.

## Passo a passo (teste acompanhado)

1. Combine com a clínica um horário **fora do expediente** e avise a recepção que haverá um paciente de teste.
2. Peça a chave e a senha da API e os códigos de local, médico e convênio. O modo somente leitura (passo 3) lista todos eles.
3. Rode só a leitura (nada é criado):

```
PRODOCTOR_API_KEY=... PRODOCTOR_API_PASSWORD=... PRODOCTOR_LOCAL=1 PRODOCTOR_USUARIO=1 PRODOCTOR_CONVENIO=1 npx tsx scripts/prodoctor-smoke.ts
```

   Troque os `1` pelos códigos reais. Confira se locais, médicos, convênios e horários livres batem com a agenda.
4. Com a recepção olhando a agenda no ProDoctor, rode de novo com `PRODOCTOR_CONFIRM=sim`. Para escolher o horário, use `PRODOCTOR_SLOT="AAAA-MM-DD HH:mm"` (tem que estar na lista de livres; senão o script para). Sem isso usa o primeiro livre. O script imprime, em ordem:
   1. **Marcar** (via `bookOnProdoctor`, com todas as checagens): `{ok:true,...}` ou o motivo da recusa. Cria o paciente "TESTE MEDSCALE <data-hora>".
   2. **Detalhar no horário ocupado**: o payload cru de como fica um horário preenchido.
   3. **Inserir direto no mesmo horário** (sem pré-checagem): a resposta crua do ProDoctor para horário já ocupado (ponto 2 da lista). Se ele aceitar, o script mostra um aviso grande e desmarca o duplicado na hora.
   4. **Desmarcar** (caminho normal).
   5. **Detalhar no horário liberado**: o payload cru de um horário livre (ponto 1).
   6. **Desmarcar de novo, direto**: a resposta crua do ProDoctor para desmarcar horário já livre (ponto 4).

   Cada chamada crua imprime `OK payload: ...` ou `ERRO classe=... status=... mensagem=... alertas=[...]`.
5. Confira na tela do ProDoctor que a consulta apareceu e depois sumiu.
6. **Apague o paciente de teste** no ProDoctor. O script repete esse lembrete no final, com o código do paciente, mesmo se algo falhar no meio.
7. Preencha a lista acima com o que foi observado.

### O que só aparece em certos casos

- **tipoTelefone (ponto 3)**: o telefone vai sem `tipoTelefone`. Só dá para saber se isso basta se o Inserir/cadastro do paciente **falhar** no passo 1; se passar, não é exigido.
- **Carteirinha (ponto 5)**: o paciente de teste não tem carteirinha. Para testar, rode com `PRODOCTOR_CONVENIO` de um convênio que exige carteirinha. Se o passo 1 recusar, o bloqueio existe; se marcar, não existe. Rode uma vez com particular e outra com esse convênio.
- **"Agendamento vazio" + Alterar (ponto 1)**: o script não consegue criar um vazio. Para testar, peça à clínica que, **antes**, crie na agenda do ProDoctor um agendamento vazio (sem paciente) em um horário fora do expediente. Esse horário deve aparecer como livre; rode com `PRODOCTOR_SLOT` apontando para ele. O passo 1 deve marcar via Alterar (`agendamentoOrigem`); o passo 2 mostra o resultado.

O script usa um banco de mentira em memória: nada é gravado no MedScale. A senha nunca é impressa. Não cole a senha em chat nem em commit.

## Checklist de implantação

- [ ] Smoke test feito e os 5 pontos acima confirmados.
- [ ] Aplicar `supabase/migration_prodoctor.sql` no dev e no prod **antes** do deploy.
- [ ] `TOKEN_ENCRYPTION_KEY` já existe no Vercel (confirmar).
- [ ] Pedir à clínica que a chave da API mantenha as permissões **Acessar, Incluir e Alterar** na Agenda.
- [ ] Lembrar a clínica de que o limite de 120 requisições por minuto é **compartilhado** com as outras integrações dela.
- [ ] O "Expediente presencial" da unidade deixa de valer com o ProDoctor ligado (dias e horários vêm do ProDoctor); só a "agenda aberta até" continua valendo.
- [ ] Ligar a integração só depois de tudo acima.
- [ ] Ligar fora do horário de atendimento e esperar 5 minutos antes de anunciar à clínica: as outras instâncias do servidor guardam a configuração da Clara por até 5 minutos.

## Teleconsulta

A documentação da API aceita `tipoAgendamento.teleconsulta` e `email` em `Agenda/Inserir` e `Agenda/Alterar`. Antes de ligar "Atende teleconsulta" numa unidade:

- [ ] Aplicar `supabase/migration_prodoctor_teleconsulta.sql`.
- [ ] Só leitura: rodar `scripts/prodoctor-agenda-smoke.ts` com `PRODOCTOR_DETALHAR` no horário de uma teleconsulta que já existe e anotar as flags de `tipoAgendamento` (vem `consulta` junto com `teleconsulta`?). _____
- [ ] Marcar uma teleconsulta de teste pela Clara, com um e-mail da equipe, e conferir na tela do ProDoctor que ela aparece como teleconsulta.
- [ ] Conferir que o link chegou nesse e-mail. Enviamos `naoEnviarMsgConfirmacao: false` só na teleconsulta, para não silenciar esse envio. _____
- [ ] Conferir se o ProDoctor manda também outra mensagem ao paciente (SMS ou WhatsApp). _____

## Agenda do dia (consultas marcadas no ProDoctor na /agenda)

Só leitura. Faça junto com a clínica, num dia em que ela consiga marcar, desmarcar e remarcar consultas de teste.

```
PRODOCTOR_API_KEY=… PRODOCTOR_API_PASSWORD=… PRODOCTOR_LOCAL=… PRODOCTOR_USUARIO=… \
PRODOCTOR_DIA=AAAA-MM-DD PRODOCTOR_DETALHAR=HH:mm npx tsx scripts/prodoctor-agenda-smoke.ts
```

O script imprime a estrutura de `Agenda/Listar` (campos, tipos, flags de estado, origem) com nomes, telefones, e-mails e textos mascarados. `PRODOCTOR_DETALHAR` chama `Agenda/Detalhar` num horário do mesmo dia.

O que o swagger já diz (lido em 16/12/2026): cada item tem `hora`, `paciente` (`codigo` inteiro, `nome`), `livre`, `bloqueado`, `descricaoPaciente`, `estadoAgendaConsulta` (`confirmado`, `compareceu`, `atendido`, `faltou`…), `tipoAgendamento`, `origem` (0 ProDoctor, 1 agendamento online, 2 API aberta, 3 lista de espera, 4 confirmação), além de telefones, e-mail, convênio, procedimento e complemento. **Não há** status de desmarcado, duração nem id próprio do agendamento.

Respostas (preencher com a clínica):

1. Campos além de `hora` e `paciente` que vêm de fato: _____
2. Consulta desmarcada some, vem sem paciente ou vem com algum flag? E uma falta (`faltou`)? _____
3. Agendamento marcado só com nome, sem cadastro: `paciente` vem com `codigo`, sem `codigo`, nulo com `descricaoPaciente`? _____
4. Dia sem expediente: lista vazia, `diaAgendaConsulta` nulo ou erro? _____
5. `Agenda/Detalhar` num horário desmarcado devolve o quê? _____
6. Ao remarcar, o horário antigo some e o novo aparece com o mesmo `paciente.codigo`? _____

**Enquanto a 2 ou a 5 estiver em branco, a atualização automática dos espelhos (cancelar/remarcar) fica desligada.** A /agenda só mostra as consultas importadas.

Também confirmar antes de ligar: a chave tem permissão **Acessar Agenda**, e o contrato com a clínica cobre guardar nome e código de pacientes que nunca falaram com a MedScale.
