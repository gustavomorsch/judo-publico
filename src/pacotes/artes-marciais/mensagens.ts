import type { DefinicaoModeloMensagemPacote } from '../../lib/comunicacao.ts'

// Textos padrão das mensagens no pacote artes-marciais (COM.1).
// O espaço salva no banco apenas os modelos que o dono alterar; restaurar padrão volta para estes textos.
export const MODELOS_MENSAGEM_ARTES_MARCIAIS: readonly DefinicaoModeloMensagemPacote[] = [
  {
    chave: 'lembrete_antes',
    titulo: 'Lembrete antes do vencimento',
    categoriaMeta: 'utilidade',
    variaveis: ['responsavel', 'aluno', 'valor', 'vencimento', 'link', 'escola'],
    texto:
      'Oi, {{responsavel}}! Passando para lembrar que a mensalidade de {{aluno}} ({{valor}}) vence dia {{vencimento}}. Qualquer dúvida, fale com a {{escola}}.',
  },
  {
    chave: 'lembrete_depois',
    titulo: 'Lembrete após o vencimento',
    categoriaMeta: 'utilidade',
    variaveis: ['responsavel', 'aluno', 'valor', 'vencimento', 'link', 'escola'],
    texto:
      'Oi, {{responsavel}}! A mensalidade de {{aluno}} ({{valor}}), com vencimento em {{vencimento}}, ainda está em aberto. Se já pagou, pode desconsiderar. {{escola}}.',
  },
  {
    chave: 'consentimento',
    titulo: 'Pedido de consentimento',
    categoriaMeta: 'utilidade',
    variaveis: ['responsavel', 'aluno', 'link', 'escola'],
    obrigatorias: ['link'],
    texto: 'Olá, {{responsavel}}! Para a matrícula de {{aluno}}, precisamos do seu aceite: {{link}}',
  },
  {
    chave: 'boas_vindas',
    titulo: 'Boas-vindas',
    categoriaMeta: 'utilidade',
    variaveis: ['responsavel', 'aluno', 'escola'],
    texto:
      'Olá, {{responsavel}}! Que alegria receber {{aluno}} na {{escola}}. Qualquer dúvida sobre os horários, é só chamar por aqui.',
  },
  {
    chave: 'reativacao',
    titulo: 'Convite para retornar',
    categoriaMeta: 'marketing',
    variaveis: ['responsavel', 'aluno', 'escola'],
    texto:
      'Oi, {{responsavel}}! Sentimos falta de {{aluno}} aqui na {{escola}}. Quando quiser voltar a treinar com a gente, é só avisar.',
  },
  {
    chave: 'cuidado',
    titulo: 'Mensagem de cuidado',
    // Categoria provisória, a confirmar no COM.5.
    categoriaMeta: 'utilidade',
    variaveis: ['responsavel', 'aluno', 'escola'],
    texto: 'Oi, {{responsavel}}! Senti falta de {{aluno}} nas últimas aulas. Está tudo bem?',
  },
  {
    chave: 'pesquisa_saida',
    titulo: 'Pesquisa de saída',
    categoriaMeta: 'utilidade',
    variaveis: ['responsavel', 'aluno', 'link', 'escola'],
    obrigatorias: ['link'],
    texto:
      'Oi, {{responsavel}}! Notamos que {{aluno}} encerrou as atividades na {{escola}}. Se puder nos contar o motivo em um toque, isso nos ajuda muito a melhorar: {{link}}',
  },
  {
    chave: 'campanha_avaliacao',
    titulo: 'Campanha de avaliações',
    categoriaMeta: 'marketing',
    variaveis: ['responsavel', 'link', 'escola'],
    obrigatorias: ['link'],
    texto:
      'Oi, {{responsavel}}! Como foi a experiência com a {{escola}}? Se puder deixar uma avaliação rápida, ajuda muito outras famílias a nos conhecerem: {{link}}',
  },
] as const
