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
4. Com a recepção olhando a agenda no ProDoctor, rode de novo com `PRODOCTOR_CONFIRM=sim`. O script:
   - cria o paciente "TESTE MEDSCALE <data-hora>";
   - marca no primeiro horário livre;
   - tenta marcar o mesmo horário (esperado: `slot_taken` ou erro);
   - desmarca;
   - desmarca de novo e mostra a resposta.
5. Confira na tela do ProDoctor que a consulta apareceu e depois sumiu.
6. **Apague o paciente de teste** no ProDoctor.
7. Preencha a lista acima com o que foi observado.

O script usa um banco de mentira em memória: nada é gravado no MedScale. A senha nunca é impressa. Não cole a senha em chat nem em commit.

## Checklist de implantação

- [ ] Smoke test feito e os 5 pontos acima confirmados.
- [ ] Aplicar `supabase/migration_prodoctor.sql` no dev e no prod **antes** do deploy.
- [ ] `TOKEN_ENCRYPTION_KEY` já existe no Vercel (confirmar).
- [ ] Pedir à clínica que a chave da API mantenha as permissões **Acessar, Incluir e Alterar** na Agenda.
- [ ] Lembrar a clínica de que o limite de 120 requisições por minuto é **compartilhado** com as outras integrações dela.
- [ ] Unidades ProDoctor com regras antigas de "Expediente presencial" ainda recebem "dias de atendimento" no prompt da Clara: revisar e limpar essas regras ao ligar o ProDoctor.
- [ ] Ligar a integração só depois de tudo acima.
