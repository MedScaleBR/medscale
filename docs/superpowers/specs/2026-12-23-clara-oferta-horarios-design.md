# Clara: oferta progressiva de horários

Data: 2026-12-23
Status: aguardando aprovação

## Por quê

Um cliente testou a Clara e pediu que ela ofereça horários como uma secretária
experiente. Nas palavras dele: evitar a exposição excessiva da agenda, preservar
o posicionamento do médico, facilitar a decisão do paciente e otimizar a
ocupação. Ele também deixou claro que a intenção **não** é criar falsa percepção
de indisponibilidade.

## Como é hoje

- O fluxo (`lib/bot/prompt-builder.ts`) manda perguntar "qual dia e horário
  prefere" antes de oferecer. Se o horário pedido não existe, sugere até 3.
- `formatSlotsByDay` mostra só os 6 primeiros horários de cada dia, e o contexto
  (`lib/llm/agent-context.ts`) carrega só 4 dias com vaga. A Clara não enxerga o
  fim do dia nem datas mais distantes, e pode dizer que não há vaga havendo.
- Ela recebe só horários livres; não sabe quais ficam ao lado de uma consulta.
- A consulta é gravada antes de a mensagem sair, e a mensagem é trocada se a
  gravação falhar. Mas, se a Clara escrever "agendado" sem emitir
  `AGENDAMENTO_CONFIRMADO`, a mensagem sai sem nada registrado.

## Abordagens consideradas

- **A. Só instruções, com a agenda completa.** Mais rápida, mas o modelo faria a
  conta de primeiro, segundo, turno e adjacente, sem garantia por teste.
- **B. O sistema calcula a oferta e a Clara conversa. ESCOLHIDA.** A seleção do
  horário fica previsível e testável; a conversa segue natural.
- **C. O sistema controla cada etapa, com ferramenta de consulta.** Mais
  garantia de ordem, mas refaz parte do atendimento, é mais lenta e cara e
  engessa a conversa. Dá para evoluir para ela reaproveitando o cálculo da B.

## Decisões do usuário

- Vale para **todas as clínicas**, sem opção de ligar/desligar. Sem migration e
  sem tela nova.
- Abordagem B.

## Comportamento

A rotina começa depois do que já vem antes hoje: escolha da unidade (quando há
mais de uma) e convênio primeiro (quando a clínica configurou assim).

| Situação | O que a Clara faz |
|---|---|
| Quer consulta, sem preferência | Oferece a 1ª oferta da data mais próxima |
| Recusa, sem dizer preferência | Oferece a 2ª oferta da mesma data |
| Quer outro horário ou mais tarde no mesmo dia | Pergunta início, meio ou fim do turno e oferece o primeiro horário daquele período |
| Recusa a 2ª oferta, sem dizer preferência | Pergunta se prefere outro período do dia ou outra data |
| Não quer aquela data, sem indicar outra | Vai para a próxima data com vaga e recomeça pela 1ª oferta |
| Já diz data, turno, período ou hora | Oferece direto, sem passar pelas etapas nem repetir a pergunta |
| O horário pedido está ocupado | Oferece o mais próximo do pedido (no máximo 2) e, com o módulo ativo, a lista de espera |
| O período pedido está sem vaga | Diz isso e oferece o horário mais próximo no mesmo turno |
| Pede outras opções ou a lista completa | Informa de verdade, resumido por turno |

Regras gerais:

- Um horário por mensagem; dois quando ajudar a decidir (ex.: "9h ou 9h30").
- Nunca dizer nem insinuar que a agenda está cheia ou que é a última vaga.
- Não repetir uma oferta que o paciente já recusou.
- Dizer dia da semana, data e hora, como no exemplo do cliente.
- Dados cadastrais só depois que o paciente aceitar um horário. Exceções que
  continuam: convênio primeiro e unidades com agenda externa.
- Mensagens curtas, uma pergunta por vez. Não repetir o que já foi dito nem se
  apresentar de novo depois da primeira mensagem.

Exemplo:

```
Paciente: Oi, queria marcar uma consulta
Clara:    Oi! Sou a Clara, da equipe da clínica. Posso agendar para sexta-feira,
          dia 8 de janeiro, às 8h. Fica bom para você?
Paciente: Cedo demais
Clara:    Prefere o meio ou o fim da manhã, ou à tarde?
Paciente: Fim da tarde
Clara:    Tenho às 17h na mesma sexta. Posso reservar?
```

## Cálculo da oferta

Módulo novo e puro (sem banco), por exemplo `lib/scheduling/slot-offer.ts`.
Entrada: horários livres por dia e, quando conhecidos, quais são adjacentes a uma
consulta. Saída por dia: 1ª oferta, 2ª oferta e horários por período.

- **1ª oferta:** primeiro horário livre do dia.
- **2ª oferta:** o primeiro horário livre, **no mesmo turno da 1ª**, encostado
  em um horário ocupado. Se não houver, o segundo horário livre do dia.
  Ex.: livre desde as 8h com consulta às 10h → 1ª 8h, 2ª 9h30.
  O limite ao turno evita pular de 8h para 16h.
- **Ocupado**, para a adjacência: consulta na MedScale ou evento com hora no
  Google. Bloqueios, almoço e eventos de dia inteiro não contam.
- **ProDoctor:** a API só devolve os livres, e a cópia da agenda é opcional. A 2ª
  oferta é o segundo horário livre.
- **Períodos** (horário de início):

| | Início | Meio | Fim |
|---|---|---|---|
| Manhã | até 9h29 | 9h30 a 10h59 | 11h a 11h59 |
| Tarde | 12h a 14h29 | 14h30 a 16h29 | 16h30 a 17h59 |

A partir das 18h é "noite", sem subdivisão.

## O que a Clara recebe

- Todas as datas com vaga dentro da janela atual (`botSlotsLookaheadDays`, 35
  dias, respeitando a agenda aberta), na MedScale e no ProDoctor.
- As 4 primeiras datas detalhadas por período; as demais com 1ª e 2ª oferta e
  os horários por turno. Sequências regulares viram faixas ("08:00 a 11:30, de 30
  em 30 min") para conter o tamanho. Nenhum horário livre é omitido.
- Até que dia os horários foram carregados. Data depois disso, com a agenda
  aberta: a Clara não diz que está sem vaga; explica até onde consegue ver e
  oferece a data mais próxima ou a equipe.
- Horários vão na parte variável do prompt; as regras da rotina, na parte fixa,
  para não perder o cache.

## Trava do "agendado"

Em `planEffects`: se o texto afirma que uma consulta foi marcada, não há efeito
de agendamento ou de pedido à clínica parceira e a frase não se refere a uma
consulta futura já existente do paciente, a mensagem é trocada por:

> Ainda não registrei sua consulta no sistema. Posso confirmar o horário que combinamos?

Com o "sim", a Clara emite o marcador e a consulta é gravada. Perguntas ("posso
agendar?"), ofertas e respostas sobre consulta existente não podem acionar a
trava. O simulador mostra quando ela atuou.

`BOOKING_FAILED_MESSAGE`, que fala em "os que te passei", passa a ser:

> Poxa, esse horário acabou de ser ocupado. Quer que eu veja o próximo disponível?

## Problema encontrado: consultas com mais de 30 minutos

A Clara marca sempre com 30 minutos, e `isSlotAvailable` exige que o horário caiba
nessa duração. Numa unidade com duração de 45 ou 60 minutos, pela leitura do
código, toda marcação da Clara é recusada como "horário indisponível". Com duração
de 20, a consulta ocupa mais do que devia. O ProDoctor não passa por essa conferência.

Proposta: corrigir junto, usando a duração configurada para aquele horário na
conferência, na gravação e no evento do Google. A mesma duração fixa existe no
aviso da lista de espera (`app/api/cron/waitlist/route.ts`) e entra na correção.
O primeiro passo é um teste que reproduza o erro.

## Fora de escopo

- Oferecer horário para hoje (a Clara continua começando por amanhã).
- Unidades com agenda externa: ela não tem os horários de lá.
- Horários enviados pelo aviso da lista de espera.
- Aumentar a janela de 35 dias.

## Testes e verificação

- Cálculo da oferta: dia vazio, um só horário, adjacente antes e depois, sem
  adjacente no turno, só tarde, limites dos períodos, horários irregulares.
- Prompt: nenhum horário omitido, várias unidades, ProDoctor, cache preservado.
  O teste que espera "e mais 2" e os snapshots mudam de propósito.
- Trava: afirmações sem registro, e os casos que não podem acioná-la.
- Duração: 20, 30, 45 e 60 minutos.
- Conversas reais com o modelo, uma para cada linha da tabela, antes do merge.
  Gasta tokens e roda à mão. Repetir também o red-team.
- Conferir antes do deploy se alguma instrução de unidade em produção contradiz a
  rotina (ex.: "ofereça três horários").

## Decisões minhas, para conferir

1. Regra da 2ª oferta (adjacente no mesmo turno). Vale validar com o cliente.
2. Limites dos períodos.
3. Depois da 2ª recusa sem preferência, perguntar em vez de oferecer um terceiro.
4. ProDoctor sem adjacência.
5. Texto das duas mensagens fixas.
6. Corrigir a duração das consultas junto.

## Entrega

Branch nova a partir de `dev`. Sem migration.
