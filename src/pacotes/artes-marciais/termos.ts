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
