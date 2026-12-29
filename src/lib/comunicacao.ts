// Tipos e funções puras dos modelos de mensagem (COM.1), compartilhados entre servidor, pacote e telas.
// A troca de variáveis é sempre texto simples, sem HTML e sem avaliação dinâmica.

import type { FuncaoTradutorTermos } from './dicionario.ts'

export const CATEGORIAS_META_MODELO = ['utilidade', 'marketing'] as const
export type CategoriaMetaModelo = (typeof CATEGORIAS_META_MODELO)[number]

export const ROTULOS_CATEGORIA_META: Readonly<Record<CategoriaMetaModelo, string>> = {
  utilidade: 'Utilidade',
  marketing: 'Marketing',
}

export const VARIAVEIS_MODELO_MENSAGEM = [
  'responsavel',
  'aluno',
  'valor',
  'vencimento',
  'link',
  'escola',
] as const
export type VariavelModeloMensagem = (typeof VARIAVEIS_MODELO_MENSAGEM)[number]

const CONJUNTO_VARIAVEIS_CONHECIDAS: ReadonlySet<string> = new Set(VARIAVEIS_MODELO_MENSAGEM)

export const LIMITE_TITULO_MODELO = 120
export const LIMITE_TEXTO_MODELO = 2_000
export const PADRAO_CHAVE_MODELO = /^[a-z][a-z0-9_]{1,59}$/

export interface DefinicaoModeloMensagemPacote {
  readonly chave: string
  readonly titulo: string
  readonly texto: string
  readonly categoriaMeta: CategoriaMetaModelo
  readonly variaveis: readonly VariavelModeloMensagem[]
  readonly obrigatorias?: readonly VariavelModeloMensagem[]
}

export interface VariavelModeloDto {
  chave: VariavelModeloMensagem
  rotulo: string
}

export interface ModeloMensagemDto {
  chave: string
  titulo: string
  texto: string
  textoPadrao: string
  previa: string
  categoriaMeta: CategoriaMetaModelo
  variaveis: VariavelModeloDto[]
  personalizado: boolean
  atualizadoEm: string | null
}

export type ValoresVariaveisModelo = Partial<Record<VariavelModeloMensagem, string>>

export interface EntradaVariaveisNeutras {
  contatoRelacionado?: string
  cliente?: string
  valor?: string
  vencimento?: string
  link?: string
  espaco?: string
}

// Mapeia termos neutros dos blocos para as chaves de variável aceitas nos textos dos modelos.
export function montarVariaveisModelo(entrada: EntradaVariaveisNeutras): ValoresVariaveisModelo {
  const valores: ValoresVariaveisModelo = {}
  if (entrada.contatoRelacionado !== undefined) valores.responsavel = entrada.contatoRelacionado
  if (entrada.cliente !== undefined) valores.aluno = entrada.cliente
  if (entrada.valor !== undefined) valores.valor = entrada.valor
  if (entrada.vencimento !== undefined) valores.vencimento = entrada.vencimento
  if (entrada.link !== undefined) valores.link = entrada.link
  if (entrada.espaco !== undefined) valores.escola = entrada.espaco
  return valores
}

// Completa variáveis ausentes (como o nome do espaço ou primeiro nome do destinatário) sem sobrescrever o que o chamador enviou.
export function mesclarVariaveisPadraoModelo(
  informadas: ValoresVariaveisModelo | undefined,
  padroes: EntradaVariaveisNeutras,
): ValoresVariaveisModelo {
  const base = montarVariaveisModelo(padroes)
  if (!informadas) return base
  const resultado: ValoresVariaveisModelo = { ...base }
  for (const chave of VARIAVEIS_MODELO_MENSAGEM) {
    const valor = informadas[chave]
    if (typeof valor === 'string') {
      resultado[chave] = valor
    }
  }
  return resultado
}

export function descreverVariavelModelo(
  variavel: VariavelModeloMensagem,
  t: FuncaoTradutorTermos,
): string {
  switch (variavel) {
    case 'responsavel':
      return t('contato_relacionado', { maiuscula: true })
    case 'aluno':
      return t('cliente', { maiuscula: true })
    case 'valor':
      return 'Valor'
    case 'vencimento':
      return 'Vencimento'
    case 'link':
      return 'Link'
    case 'escola':
      return t('espaco', { maiuscula: true })
  }
}

// Dados fixos e fictícios para a prévia (CA2). Nunca usa dados reais do espaço.
export function obterValoresExemploModelo(
  t: FuncaoTradutorTermos,
): Record<VariavelModeloMensagem, string> {
  return {
    responsavel: 'Carla',
    aluno: 'Ana',
    valor: 'R$ 150,00',
    vencimento: '10/12',
    link: 'https://app.example/l/exemplo',
    escola: `${t('espaco', { maiuscula: true })} Exemplo`,
  }
}

export type ResultadoValidacaoTextoModelo =
  | { ok: true; variaveisEncontradas: VariavelModeloMensagem[] }
  | { ok: false; mensagem: string }

const PADRAO_IDENTIFICADOR_VARIAVEL = /^[a-z][a-z0-9_]*$/

// Valida variáveis no texto contra a lista permitida do modelo, exige obrigatórias e recusa chaves malformadas.
export function validarTextoModelo(
  texto: string,
  variaveisPermitidas: readonly VariavelModeloMensagem[],
  variaveisObrigatorias: readonly VariavelModeloMensagem[] = [],
): ResultadoValidacaoTextoModelo {
  const permitidas = new Set<string>(variaveisPermitidas)
  const encontradas: VariavelModeloMensagem[] = []

  let i = 0
  while (i < texto.length) {
    if (texto[i] === '{' && texto[i + 1] === '{') {
      const fim = texto.indexOf('}}', i + 2)
      if (fim === -1) {
        return { ok: false, mensagem: 'Variável malformada: feche as chaves com }}.' }
      }
      if (texto[fim + 2] === '}') {
        return { ok: false, mensagem: 'Variável malformada: use o formato {{variavel}}.' }
      }
      const conteudo = texto.slice(i + 2, fim)
      if (conteudo.includes('{') || conteudo.includes('}')) {
        return { ok: false, mensagem: 'Variável malformada: use o formato {{variavel}}.' }
      }
      if (!PADRAO_IDENTIFICADOR_VARIAVEL.test(conteudo)) {
        return {
          ok: false,
          mensagem: 'Variável malformada: use o formato {{variavel}} sem espaços.',
        }
      }
      if (!CONJUNTO_VARIAVEIS_CONHECIDAS.has(conteudo)) {
        return { ok: false, mensagem: `Variável desconhecida: ${conteudo}` }
      }
      if (!permitidas.has(conteudo)) {
        return { ok: false, mensagem: `Variável não permitida neste modelo: ${conteudo}` }
      }
      encontradas.push(conteudo as VariavelModeloMensagem)
      i = fim + 2
      continue
    }

    if (texto[i] === '}' && texto[i + 1] === '}') {
      return { ok: false, mensagem: 'Variável malformada: abra as chaves com {{.' }
    }

    i += 1
  }

  const encontradasSet = new Set<VariavelModeloMensagem>(encontradas)
  for (const obrigatoria of variaveisObrigatorias) {
    if (!encontradasSet.has(obrigatoria)) {
      return { ok: false, mensagem: `Este modelo precisa da variável {{${obrigatoria}}}.` }
    }
  }

  return { ok: true, variaveisEncontradas: encontradas }
}

const PADRAO_PLACEHOLDER = /\{\{([a-z][a-z0-9_]*)\}\}/g
// Só remove a linha inteira quando há no máximo um rótulo curto sem variáveis ou pontuação de frase antes de ":".
const PADRAO_LINHA_LINK_SOZINHO =
  /^[ \t]*(?:[^{}.\n!?,]{0,40}:[ \t]*)?\{\{link\}\}[ \t]*\.?[ \t]*(?:\r?\n)?/gm
const PADRAO_CLAUSULA_LINK_APOS_PONTUACAO =
  /([.!?])[ \t]+[^{}.\n!?,]{1,40}:[ \t]*\{\{link\}\}[ \t]*\.?/g
const PADRAO_DOIS_PONTOS_LINK_FIM = /:[ \t]*\{\{link\}\}(?=[ \t]*(?:\r?\n|$))/g
const PADRAO_LINK_ENTRE_PARENTESES = /\([ \t]*\{\{link\}\}[ \t]*\)/g
const PADRAO_LINK_INLINE = /\{\{link\}\}/g

function normalizarEspacosSemLink(texto: string): string {
  return texto
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,!?;:])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Substituição em passagem única e texto simples, sem reinterpretar valores preenchidos.
export function renderizarTextoModelo(
  texto: string,
  valores: ValoresVariaveisModelo,
): string {
  return texto.replace(PADRAO_PLACEHOLDER, (_match, chave: string) => {
    if (!Object.hasOwn(valores, chave)) return ''
    const valor = valores[chave as VariavelModeloMensagem]
    return typeof valor === 'string' ? valor : ''
  })
}

// Renderiza modelos onde {{link}} é opcional (ex.: lembrete_antes e lembrete_depois):
// - com link preenchido: substitui {{link}} onde o modelo colocou; se o modelo não menciona {{link}},
//   anexa ao final ("Link para pagamento: <url>") sem alterar modelos salvos no banco;
// - sem link: remove linha exclusiva ou placeholder {{link}} sem deixar texto quebrado nem espaço solto.
export function renderizarTextoModeloComLinkOpcional(
  textoModelo: string,
  valores: ValoresVariaveisModelo,
  opcoes?: { anexarLinkSeAusente?: boolean },
): string {
  const linkLimpo = valores.link?.trim() ?? ''
  const modeloUsaLink = textoModelo.includes('{{link}}')

  if (linkLimpo) {
    const renderizado = renderizarTextoModelo(textoModelo, {
      ...valores,
      link: linkLimpo,
    }).trim()
    if (!modeloUsaLink && opcoes?.anexarLinkSeAusente !== false) {
      return `${renderizado}\nLink para pagamento: ${linkLimpo}`
    }
    return renderizado
  }

  let textoSemLink = textoModelo
  if (modeloUsaLink) {
    const semBlocoLink = normalizarEspacosSemLink(
      textoModelo
        .replace(PADRAO_LINHA_LINK_SOZINHO, '')
        .replace(PADRAO_CLAUSULA_LINK_APOS_PONTUACAO, '$1')
        .replace(PADRAO_DOIS_PONTOS_LINK_FIM, '')
        .replace(PADRAO_LINK_ENTRE_PARENTESES, '')
        .replace(PADRAO_LINK_INLINE, ''),
    )

    // Se a remoção de linha/cláusula apagar todo o texto, cai na remoção apenas do marcador {{link}}.
    textoSemLink =
      semBlocoLink.length > 0
        ? semBlocoLink
        : normalizarEspacosSemLink(
            textoModelo
              .replace(PADRAO_DOIS_PONTOS_LINK_FIM, '')
              .replace(PADRAO_LINK_ENTRE_PARENTESES, '')
              .replace(PADRAO_LINK_INLINE, ''),
          )
  }

  return renderizarTextoModelo(textoSemLink, {
    ...valores,
    link: '',
  }).trim()
}

export function gerarPreviaModeloMensagem(texto: string, t: FuncaoTradutorTermos): string {
  return renderizarTextoModelo(texto, obterValoresExemploModelo(t))
}

// Tipos e constantes do envio assistido pelo WhatsApp do dono (COM.2) e do envio pela API oficial (COM.4).
export const CANAIS_MENSAGEM = ['whatsapp_assistido', 'api'] as const
export type CanalMensagem = (typeof CANAIS_MENSAGEM)[number]

// O canal assistido usa só preparada, enviada e descartada. O canal api usa as demais e também enviada.
export const SITUACOES_MENSAGEM = [
  'preparada',
  'enviada',
  'descartada',
  'na_fila',
  'enviando',
  'entregue',
  'lida',
  'falhou',
  'sem_confirmacao',
] as const
export type SituacaoMensagem = (typeof SITUACOES_MENSAGEM)[number]

export const ROTULOS_SITUACAO_MENSAGEM: Readonly<Record<SituacaoMensagem, string>> = {
  preparada: 'A enviar',
  enviada: 'Enviada',
  descartada: 'Descartada',
  na_fila: 'Na fila',
  enviando: 'Enviando',
  entregue: 'Entregue',
  lida: 'Lida',
  falhou: 'Falhou',
  sem_confirmacao: 'Sem confirmação',
}

// Ocupa modelo_chave quando a mensagem da API é texto livre, que só sai com a janela de 24 horas aberta.
export const MODELO_TEXTO_LIVRE = 'texto_livre'

export const LIMITE_TEXTO_MENSAGEM = 4_000
export const LIMITE_CHAVE_IDEMPOTENCIA_MENSAGEM = 200
export const PADRAO_ORIGEM_BLOCO_MENSAGEM = /^[a-z][a-z0-9_]{1,39}$/
export const JANELA_DESFAZER_ENVIO_MS = 10_000
export const TOLERANCIA_REDE_DESFAZER_MS = 5_000

export interface MensagemDto {
  id: string
  pessoaId: string
  destinatarioNome: string
  telefone: string
  modeloChave: string
  textoFinal: string
  origemBloco: string
  origemId: string | null
  canal: CanalMensagem
  situacao: SituacaoMensagem
  preparadaEm: string
  enviadaEm: string | null
  falhaCodigo: string | null
  linkWhatsApp: string
  motivoRegra?: string | null
  agendadaPara?: string | null
  pessoaSaiu?: boolean
}

export interface RespostaListaMensagensDto {
  mensagens: MensagemDto[]
  contagens: {
    preparadas: number
    enviadas: number
  }
  fuso: string
}

export function formatarTelefoneExibicao(telefone: string): string {
  const digitos = telefone.replace(/\D/g, '')
  if (digitos.startsWith('55') && digitos.length === 13) {
    return `(${digitos.slice(2, 4)}) ${digitos.slice(4, 9)}-${digitos.slice(9)}`
  }
  if (digitos.startsWith('55') && digitos.length === 12) {
    return `(${digitos.slice(2, 4)}) ${digitos.slice(4, 8)}-${digitos.slice(8)}`
  }
  return telefone
}
