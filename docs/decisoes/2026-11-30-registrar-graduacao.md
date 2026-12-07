# NIV.2: registrar graduação

## Plano e decisões

- API e serviço no bloco niveis, tela lazy de registro por grupo e seção independente na ficha. Reaproveitar catálogo, progressões, eventos e serviços públicos dos blocos pessoas e agenda.
- Matrícula ativa é exigida no registro em lote por grupo; o registro individual parte da ficha. Próximo nível é o ativo seguinte da mesma escala; sem progressão, o primeiro ativo. Sem próximo nível, escolher explicitamente outra opção.
- A titularidade será modelada em EQP.2. Até lá, dono e Rahz gravam e desfazem; equipe consulta. Não ampliar a RLS para qualquer membro da equipe. A parte do card referente ao professor titular fica pendente de EQP.2.
- Lote de até 50 pessoas em uma transação, sem duplicatas. Cada item informa a progressão atual esperada; trava por pessoa e comparação no servidor impedem gravação dupla e alteração concorrente silenciosa.
- Desfazer somente a última progressão, concedida e registrada no dia atual do espaço. A correção acrescenta progressão no nível anterior, com origem correcao e referência única ao registro corrigido. Sem nível anterior, não há como voltar: ação indisponível. Correções não são desfeitas nesta etapa.
- Histórico paginado, 20 registros por página. Datas calculadas no fuso do espaço, sem depender do relógio/fuso do navegador. Nomes quebram linhas e cores do catálogo são representadas por tokens do tema.

## Matriz de verificação

1. Registrar seis pessoas com próximo nível individual: teste de banco e fluxo de navegador.
2. Ficha com atual, meses completos e histórico: banco, componente e navegador.
3. Um evento por progressão na mesma transação: banco, com rollback do lote inválido.
4. Desfazer preserva original e registra correção no mesmo dia: banco, componente e navegador, incluindo repetição e virada do dia no fuso.
5. Permissões, isolamento entre espaços e conflito de estado: HTTP e banco real; quatro usuários do motor de isolamento existente.
6. Estados vazio, carregando, erro e sucesso; pior caso de nomes longos, cor ausente e uma pessoa: componente e Playwright em celular.

## Regressão de layout no Linux

O primeiro CI identificou 4 px de transbordamento em 320 px com fonte a 200%. A reprodução local com Arial confirmou que o h1 tinha 158 px disponíveis e a palavra sem quebra ocupava 243 px. O título passa a permitir quebra de palavra, sem esconder conteúdo ou rolagem. O mesmo teste mantém todos os tamanhos e passa a exercitar tanto a fonte padrão do ambiente quanto Arial, com diagnóstico de elementos que transbordam. A asserção de zero rolagem horizontal foi preservada.

## Retrabalho após revisão independente, P2

Desfazer preserva o momento e a data da correção no histórico, mas a correção não reinicia o período no nível restaurado. O nível vigente desconsidera as linhas de correção e as progressões por elas desfeitas, selecionando a graduação anterior ainda válida com sua data original. A mesma regra vale para a ficha, seleção do próximo lote e filtros/projeção da lista de pessoas. Não há migration nem reescrita de histórico.

O controle de concorrência continua usando o ID do último registro físico, inclusive correções. Esse ID é separado da progressão vigente: reutilizar um formulário anterior à correção permanece um conflito; uma seleção nova após desfazer usa o ID da correção para permitir o próximo registro. A regressão foi vista falhando contra PGlite (01/08/2026 e 3 meses viravam 30/11/2026 e 0 meses) antes da correção; banco e E2E agora conferem data e meses, além do nível e histórico auditável.
