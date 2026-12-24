// Texto base do consentimento (DOC.1). Pendência F-8: revisar com alguém de direito antes da produção.
export const TEXTO_CONSENTIMENTO_DADOS_CRIANCA = [
  'Como responsável pela criança, autorizo a escola a guardar e usar os dados dela informados no cadastro (nome, data de nascimento, turma, presenças e graduações) e os meus dados de contato, para organizar as aulas, registrar a frequência e falar comigo sobre a rotina da criança.',
  'Os dados ficam no sistema da escola, acessíveis só a quem trabalha nela, e não são vendidos nem repassados a terceiros para outros fins.',
  'Posso pedir a qualquer momento para ver, corrigir ou apagar esses dados, e posso retirar este consentimento falando com a escola. A retirada não afeta o que já foi feito com base nele.',
  'Este consentimento segue a Lei Geral de Proteção de Dados (Lei 13.709/2018), que pede a autorização de um dos pais ou do responsável legal para os dados de crianças.',
].join('\n\n')

// Modelos de mensagem do pacote para envio do link de aceite (DOC.3). Os termos de nicho vêm do dicionário ({vinculo}/{vinculos}).
export const MENSAGEM_ENVIO_LINK_ACEITE_ARTES_MARCIAIS = {
  um: 'Olá, {responsavel}! Para {vinculo} de {crianca}, precisamos do seu aceite: {link}',
  varios: 'Olá, {responsavel}! Para {vinculos} de {criancas}, precisamos do seu aceite: {link}',
} as const

// DOC.4, base provisória. Pendência F-8: revisão jurídica de todos estes textos antes da produção.
export const DEMAIS_TERMOS_ARTES_MARCIAIS = [
  {
    tipo: 'mensagens',
    titulo: 'Receber mensagens da escola pelo WhatsApp',
    obrigatorio: false,
    texto: 'Eu, responsável que recebeu este link, autorizo a escola a enviar mensagens para mim pelo WhatsApp sobre avisos, pagamentos, atividades e a rotina da escola. Esta autorização é pessoal, para o meu contato, e não é dada em nome da criança. Posso pedir à escola para parar de receber mensagens a qualquer momento. Não sou obrigado a aceitar para manter o consentimento de dados da criança.',
  },
  {
    tipo: 'uso_imagem',
    titulo: 'Uso de imagem',
    obrigatorio: false,
    texto: 'Como responsável pela criança identificada nesta página, autorizo a escola a usar fotos e vídeos dela nas comunicações da escola sobre suas atividades. Posso retirar esta autorização falando com a escola. Esta autorização é opcional e separada do consentimento para os dados da criança.',
  },
  {
    tipo: 'viagem',
    titulo: 'Viagem e eventos fora da escola',
    obrigatorio: false,
    exigeConfirmacao: true,
    texto: 'Como responsável pela criança identificada nesta página, declaro que devo receber e conferir as informações da viagem ou do evento fora da escola antes de autorizar a participação. O aceite exige confirmação adicional pelo contato cadastrado. Este texto é uma base provisória e deve ser revisado e complementado pela escola antes de qualquer autorização.',
  },
] as const
