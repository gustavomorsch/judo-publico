import type { ConteudoAceiteLinkDto, TermoDto } from '../../src/lib/documentos'

export const TERMO_LONGO_DOC4: TermoDto = {
  id: '019a0000-0000-7000-8000-000000008900', tipo: 'outro', obrigatorio: false,
  titulo: 'Regulamento de convivência e participação nas atividades pedagógicas, esportivas e culturais da Associação de Desenvolvimento Integral Maria Aparecida dos Santos Albuquerque de Oliveira, polo regional',
  exigeConfirmacao: false,
  versaoAtual: { id: '019a0000-0000-7000-8000-000000008901', versao: 12,
    texto: `${'A família deve conferir as informações de cada atividade antes de autorizar a participação.\n\n'.repeat(150)}https://escola.example/documentos/regulamento/atividades-esportivas-culturais/condicoes-de-participacao`,
    publicadaEm: '2026-12-24T00:30:00.000Z' },
}

export const LINK_DOC4: ConteudoAceiteLinkDto = {
  escola: 'Escola de Desenvolvimento Integral Maria Aparecida dos Santos Albuquerque de Oliveira',
  pessoal: { referenciaCriancaId: 'c1', pendentes: [{ termoVersaoId: 'pessoal', titulo: 'Receber mensagens da escola pelo WhatsApp',
    versao: 1, texto: 'Autorizo mensagens para mim, no meu contato pessoal.', obrigatorio: false }] },
  criancas: [{ id: 'c1', primeiroNome: 'Maria', pendentes: [
    { termoVersaoId: 'viagem', titulo: 'Viagem e eventos fora da escola', versao: 1, texto: 'Autorização sujeita à confirmação adicional.', obrigatorio: false, exigeConfirmacao: true },
    { termoVersaoId: TERMO_LONGO_DOC4.versaoAtual.id, titulo: TERMO_LONGO_DOC4.titulo,
      versao: 12, texto: TERMO_LONGO_DOC4.versaoAtual.texto, obrigatorio: false },
  ] }],
}
