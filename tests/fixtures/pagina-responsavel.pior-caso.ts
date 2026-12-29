import type { ConteudoPaginaResponsavelDto, CriancaPaginaResponsavelDto } from '../../src/lib/pagina-responsavel.ts'
import { TIPOS_PREFERENCIA_ENVIO } from '../../src/lib/preferencias-envio.ts'

const BASE: ConteudoPaginaResponsavelDto = {
  escola: 'Associação de Educação e Esportes Caminhos do Bairro e Convivência das Famílias',
  marca: { logo: null, corPrincipal: null }, whatsapp: null, pacoteId: 'artes-marciais', dicionario: {},
  hoje: '2026-12-29', semanaInicio: '2026-12-28', semanaFim: '2027-01-03', proximosFim: '2027-01-04',
  criancas: [], preferencias: TIPOS_PREFERENCIA_ENVIO.map((tipo) => ({ tipo, recebe: true, canal: null, alteradoEm: null })),
}
const CRIANCA: CriancaPaginaResponsavelDto = {
  id: 'crianca-1', primeiroNome: 'Maria-Aparecida',
  grupos: [{ id: 'grupo-1', nome: 'Formação esportiva e desenvolvimento de habilidades para o convívio no contraturno da escola do bairro, turno vespertino',
    local: 'Centro de Convivência Comunitária Maria Aparecida dos Santos Albuquerque de Oliveira, unidade de educação e esportes para crianças e jovens do bairro Jardim das Palmeiras, sala de atividades do térreo',
    horarios: [{ dia: '2026-12-30', horaInicio: '16:00:00', duracaoMin: 60 }] }],
  compromissos: [{ id: 'aula-1', dia: '2026-12-30', grupo: 'Iniciação esportiva da tarde', local: 'Centro de Convivência Comunitária', horaInicio: null, motivoCancelamento: 'chuva' }],
  nivel: { nome: 'Cinza', concedidaEm: '2026-11-29', meses: 1 },
  frequencia: { presencas: 7, realizadas: 8, percentual: 88 },
}
export const PAGINA_RESPONSAVEL_CENARIOS: Record<'vazio' | 'um' | 'pior' | 'muitos', ConteudoPaginaResponsavelDto> = {
  vazio: { ...BASE, criancas: [] },
  um: { ...BASE, criancas: [CRIANCA] },
  pior: { ...BASE, criancas: [CRIANCA, { ...CRIANCA, id: 'crianca-2', primeiroNome: 'Lu', nivel: null, frequencia: { presencas: 0, realizadas: 0, percentual: null } }, { ...CRIANCA, id: 'crianca-3', primeiroNome: 'Íris' }] },
  muitos: { ...BASE, criancas: Array.from({ length: 12 }, (_, indice) => ({ ...CRIANCA, id: `crianca-${indice}`, primeiroNome: indice % 2 ? 'Valentina' : 'Alexandre' })) },
}
