import { sql } from 'drizzle-orm'
import type { GanchoAoCriarEspaco } from '../../ganchos/tipos.ts'
import { criarAvaliadorPasso, type PassoImplantacao } from '../../implantacao/tipos.ts'
import { flexaoGenero } from '../../lib/implantacao.ts'
import type { Pacote } from '../../pacotes/tipos.ts'
import { gerarId } from '../nucleo/index.ts'
import { termos, termoVersoes, type NovaTermoVersao, type NovoTermo } from './esquema.ts'
import { esquemaConfiguracaoDocumentosPacote, type ConfiguracaoDocumentosPacote } from './validacao.ts'

// Lê e confere configuracao.documentos do pacote. Pacote sem termos devolve null; configuração malformada é erro.
export function lerConfiguracaoDocumentosPacote(pacote: Pick<Pacote, 'configuracao'>): ConfiguracaoDocumentosPacote | null {
  const bruto = pacote.configuracao.documentos
  if (bruto === undefined) return null
  const validado = esquemaConfiguracaoDocumentosPacote.safeParse(bruto)
  if (!validado.success) throw new Error('Configuração de documentos do pacote inválida.')
  return validado.data
}

// Termos do pacote para um espaço, cada um com a versão 1. O seed usa a mesma função.
export function montarTermosDoPacote(
  espacoId: string,
  configuracao: ConfiguracaoDocumentosPacote,
  criarId: (chave: string) => string = () => gerarId(),
): { termos: NovoTermo[]; versoes: NovaTermoVersao[] } {
  const linhasTermos: NovoTermo[] = []
  const versoes: NovaTermoVersao[] = []
  configuracao.termos.forEach((termo, indice) => {
    const termoId = criarId(`termo:${indice}`)
    linhasTermos.push({ id: termoId, espacoId, tipo: termo.tipo, titulo: termo.titulo, obrigatorio: termo.obrigatorio, exigeConfirmacao: termo.exigeConfirmacao ?? false })
    versoes.push({ id: criarId(`versao:${indice}`), espacoId, termoId, versao: 1, texto: termo.texto })
  })
  return { termos: linhasTermos, versoes }
}

// Grava os termos do pacote no espaço recém-criado, na mesma transação e sob RLS (operador rahz no espaço novo).
export const aoCriarEspacoDocumentos: GanchoAoCriarEspaco = async (tx, pacote) => {
  const configuracao = lerConfiguracaoDocumentosPacote(pacote)
  if (!configuracao || configuracao.termos.length === 0) return
  const atual = await tx.execute<{ espaco_id: string | null }>(
    sql`select nullif(pg_catalog.current_setting('app.espaco_id', true), '') as espaco_id`,
  )
  const espacoId = atual.rows[0]?.espaco_id
  if (!espacoId) throw new Error('Espaço ativo ausente ao gravar os termos do pacote.')
  const linhas = montarTermosDoPacote(espacoId, configuracao)
  await tx.insert(termos).values(linhas.termos)
  await tx.insert(termoVersoes).values(linhas.versoes)
}

// Concluído quando existe ao menos 1 vínculo ativo hoje e 1 termo obrigatório publicado,
// e nenhum cliente ativo hoje está sem aceite na versão vigente dos termos obrigatórios.
// Escola sem clientes ativos nunca aparece como concluída.
const condicaoEnviarConsentimentos: PassoImplantacao['condicaoSql'] = ({ espacoId, hojeLocalSql }) => sql`
  exists (
    select 1
    from public.vinculos v
    where v.espaco_id = ${espacoId}::uuid
      and v.inicio_em <= ${hojeLocalSql}
      and (v.fim_em is null or v.fim_em > ${hojeLocalSql})
  )
  and exists (
    select 1
    from public.termos t
    inner join public.termo_versoes tv
      on tv.espaco_id = t.espaco_id
     and tv.termo_id = t.id
    where t.espaco_id = ${espacoId}::uuid
      and t.obrigatorio
  )
  and not exists (
    select 1
    from public.vinculos v
    inner join public.termos t
      on t.espaco_id = v.espaco_id
     and t.obrigatorio
    inner join lateral (
      select tv.id
      from public.termo_versoes tv
      where tv.espaco_id = t.espaco_id
        and tv.termo_id = t.id
      order by tv.versao desc
      limit 1
    ) tv on true
    where v.espaco_id = ${espacoId}::uuid
      and v.inicio_em <= ${hojeLocalSql}
      and (v.fim_em is null or v.fim_em > ${hojeLocalSql})
      and not exists (
        select 1
        from public.aceites a
        where a.espaco_id = v.espaco_id
          and a.termo_versao_id = tv.id
          and a.em_nome_de = v.pessoa_id
      )
  )
`

export const PASSOS_IMPLANTACAO_DOCUMENTOS: readonly PassoImplantacao[] = [
  {
    id: 'documentos.enviar_consentimentos',
    bloco: 'documentos',
    ordem: 35,
    texto: () => 'Enviar consentimentos',
    motivo: (t) =>
      `Sem o aceite ${flexaoGenero(t, 'contato_relacionado', 'dos', 'das')} ${t('contato_relacionado', { plural: true })}, ${t('espaco', { artigo: true })} fica sem registro de consentimento para os dados ${flexaoGenero(t, 'cliente', 'dos', 'das')} ${t('cliente', { plural: true })}`,
    link: '/termos/pendentes',
    condicaoSql: condicaoEnviarConsentimentos,
    concluido: criarAvaliadorPasso(condicaoEnviarConsentimentos),
  },
]
