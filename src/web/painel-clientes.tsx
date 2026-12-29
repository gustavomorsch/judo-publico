import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { formatarDataHoraLocalBr } from '@/lib/automacoes'
import { formatarDataIsoBr, formatarMesAnoExtenso } from '@/lib/dinheiro'
import type { FuncaoTradutorTermos } from '@/lib/dicionario'
import { flexaoGenero } from '@/lib/implantacao'
import {
  formatarAvisoSemHistoricoMeta,
  formatarRealizadoContraMetaTexto,
  ROTULOS_SITUACAO_META,
  type SituacaoMeta,
} from '@/lib/metas'
import {
  formatarNumero,
  formatarOcupacao,
  formatarVariacao,
  type LinhaPainelClientesDto,
  type RespostaPainelClientesDto,
} from '@/lib/painel-clientes'
import { ROTULOS_MOTIVO_SAIDA } from '@/lib/vinculos'
import type { MotivoSaidaVinculo } from '@/pacotes/tipos'
import { SecaoCartoesIndicador } from './cartoes-indicador'
import type { EspacoUsuario } from './espacos-api'
import { useTermos } from './use-termos'

const ITENS_POR_VEZ = 50

type Selecao =
  | { tipo: 'entradas' }
  | { tipo: 'saidas'; motivo?: MotivoSaidaVinculo }
  | { tipo: 'risco'; em?: { nome: string; gruposIds: string[] } }

interface ItemLista {
  chave: string
  pessoaId: string
  nome: string
  detalhe: string
}

async function consultarPainelClientesApi(signal?: AbortSignal): Promise<RespostaPainelClientesDto> {
  let resposta: Response
  try {
    resposta = await fetch('/api/painel/clientes', {
      credentials: 'same-origin',
      signal,
      headers: { Accept: 'application/json' },
    })
  } catch (erro) {
    if (erro instanceof DOMException && erro.name === 'AbortError') throw erro
    throw new Error('Sem conexão com a internet. Tente novamente.')
  }
  if (!resposta.ok) {
    const corpo = (await resposta.json().catch(() => ({}))) as { error?: { message?: string } }
    throw new Error(corpo.error?.message ?? 'Não foi possível carregar o painel.')
  }
  return (await resposta.json()) as RespostaPainelClientesDto
}

const rotuloMotivo = (motivo: MotivoSaidaVinculo, t: FuncaoTradutorTermos) =>
  motivo === 'troca_de_grupo' ? `Troca de ${t('grupo')}` : ROTULOS_MOTIVO_SAIDA[motivo]

function montarLista(
  dados: RespostaPainelClientesDto,
  selecao: Selecao,
  t: FuncaoTradutorTermos,
): { titulo: string; vazio: string; itens: ItemLista[] } {
  const comGrupos = (texto: string, grupos: readonly { nome: string }[]) =>
    [texto, ...grupos.map((grupo) => grupo.nome)].join(' · ')

  if (selecao.tipo === 'entradas') {
    return {
      titulo: 'Entradas do mês',
      vazio: 'Ninguém entrou neste mês.',
      itens: dados.entradas.map((e) => ({
        chave: `${e.pessoaId}-${e.dia}`,
        pessoaId: e.pessoaId,
        nome: e.nome,
        detalhe: comGrupos(`${e.retorno ? 'Voltou' : 'Entrou'} em ${formatarDataIsoBr(e.dia)}`, e.grupos),
      })),
    }
  }
  if (selecao.tipo === 'saidas') {
    const { motivo } = selecao
    return {
      titulo: motivo ? `Saídas do mês: ${rotuloMotivo(motivo, t)}` : 'Saídas do mês',
      vazio: 'Ninguém saiu neste mês.',
      itens: dados.saidas
        .filter((s) => !motivo || s.motivo === motivo)
        .map((s) => ({
          chave: `${s.pessoaId}-${s.dia}`,
          pessoaId: s.pessoaId,
          nome: s.nome,
          detalhe: comGrupos(`Saiu em ${formatarDataIsoBr(s.dia)} · ${rotuloMotivo(s.motivo, t)}`, s.grupos),
        })),
    }
  }
  const { em } = selecao
  return {
    titulo: em ? `Em risco em ${em.nome}` : 'Em risco hoje',
    vazio: 'Ninguém com sinais de afastamento.',
    itens: (dados.risco?.pessoas ?? [])
      .filter((p) => !em || p.grupos.some((grupo) => em.gruposIds.includes(grupo.id)))
      .map((p) => ({
        chave: p.pessoaId,
        pessoaId: p.pessoaId,
        nome: p.nome,
        detalhe: comGrupos(`${p.sinais.join('. ')}.`, p.grupos),
      })),
  }
}

function ListaPessoas({ titulo, vazio, itens, aoFechar }: {
  titulo: string
  vazio: string
  itens: ItemLista[]
  aoFechar: () => void
}) {
  const [limite, setLimite] = useState(ITENS_POR_VEZ)
  const refTitulo = useRef<HTMLHeadingElement>(null)
  // A lista abre longe do número tocado na tabela: o foco leva a tela e o leitor até ela.
  useEffect(() => refTitulo.current?.focus(), [])
  const restantes = itens.length - limite

  return (
    <section id="painel-clientes-lista" aria-labelledby="painel-clientes-lista-titulo" className="min-w-0">
      <Card>
        <CardContent className="flex min-w-0 flex-col gap-3 py-4">
          <h2
            id="painel-clientes-lista-titulo"
            ref={refTitulo}
            tabIndex={-1}
            className="scroll-mt-4 text-lg font-semibold outline-none wrap-anywhere"
          >
            {titulo} ({formatarNumero(itens.length)})
          </h2>
          {itens.length === 0 ? (
            <p className="text-sm text-muted-foreground">{vazio}</p>
          ) : (
            <ul aria-labelledby="painel-clientes-lista-titulo" className="flex min-w-0 flex-col divide-y divide-border">
              {itens.slice(0, limite).map((item) => (
                <li key={item.chave} className="min-w-0 py-2">
                  <Link
                    to="/clientes/$id"
                    params={{ id: item.pessoaId }}
                    className="inline-flex min-h-11 max-w-full items-center font-medium text-primary underline underline-offset-4 wrap-anywhere"
                  >
                    {item.nome}
                  </Link>
                  <p className="text-sm text-muted-foreground wrap-anywhere">{item.detalhe}</p>
                </li>
              ))}
            </ul>
          )}
          <div className="flex min-w-0 flex-wrap gap-2">
            {restantes > 0 ? (
              <Button variant="outline" onClick={() => setLimite(limite + ITENS_POR_VEZ)}>
                Mostrar mais ({formatarNumero(restantes)})
              </Button>
            ) : null}
            <Button variant="ghost" onClick={aoFechar}>
              Fechar lista
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}

const CLASSE_NUMERO =
  'flex min-h-14 w-full min-w-0 items-center rounded-lg border border-border bg-card px-3 py-3 text-left text-base font-semibold text-primary underline underline-offset-4 wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const CLASSE_NUMERO_TABELA =
  'inline-flex min-h-11 min-w-11 items-center text-left text-primary underline underline-offset-4 wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

function classeBadgeSituacaoMeta(situacao: SituacaoMeta): string {
  if (situacao === 'atingida' || situacao === 'no_ritmo') {
    return 'border-success/30 bg-success/10 text-success'
  }
  if (situacao === 'abaixo_do_ritmo') {
    return 'border-warning/40 bg-warning/15 text-warning'
  }
  if (situacao === 'prazo_vencido') {
    return 'border-destructive/30 bg-destructive/10 text-destructive'
  }
  return 'border-border bg-muted text-muted-foreground'
}

export default function TelaPainelClientes({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)
  const [selecao, setSelecao] = useState<Selecao | null>(null)
  const refOrigem = useRef<HTMLElement | null>(null)
  const consulta = useQuery({
    queryKey: ['painel-clientes', espaco.id],
    queryFn: ({ signal }) => consultarPainelClientesApi(signal),
    retry: false,
  })

  const clientes = t('cliente', { plural: true })
  const titulo = `Painel de ${clientes}`

  if (consulta.isPending) {
    return (
      <section aria-busy="true" aria-label={`Carregando ${titulo.toLowerCase()}`} className="flex min-w-0 flex-col gap-4">
        <div className="h-8 w-52 max-w-full animate-pulse rounded bg-muted" />
        <div className="grid grid-cols-2 gap-3">
          {[1, 2, 3, 4].map((n) => <div key={n} className="h-14 animate-pulse rounded-lg bg-muted" />)}
        </div>
        <div className="h-44 w-full animate-pulse rounded-lg bg-muted" />
      </section>
    )
  }

  if (consulta.isError) {
    return (
      <Card className="min-w-0">
        <CardContent role="alert" className="flex min-w-0 flex-col gap-4 pt-6">
          <h1 className="text-xl font-semibold">Não foi possível carregar o painel</h1>
          <p className="text-sm text-destructive wrap-anywhere">{consulta.error.message}</p>
          <div>
            <Button onClick={() => void consulta.refetch()}>Tentar de novo</Button>
          </div>
        </CardContent>
      </Card>
    )
  }

  const dados = consulta.data
  const { risco } = dados
  const riscoCalculado = risco !== null && risco.calculadoEm !== null

  function abrir(proxima: Selecao) {
    refOrigem.current = document.activeElement as HTMLElement | null
    setSelecao(proxima)
  }
  function fechar() {
    setSelecao(null)
    refOrigem.current?.focus()
  }

  const cabecalho = (
    <header className="flex min-w-0 flex-col gap-1">
      <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{titulo}</h1>
      <p className="text-sm text-muted-foreground">
        {formatarMesAnoExtenso(dados.mes)}, até {formatarDataIsoBr(dados.hoje)}
      </p>
    </header>
  )

  if (dados.ativos === 0 && dados.entradas.length === 0 && dados.saidas.length === 0) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        {cabecalho}
        <Card className="min-w-0">
          <CardContent className="flex min-w-0 flex-col gap-4 pt-6">
            <h2 className="text-lg font-semibold">Ainda não há {clientes} com {t('vinculo')} {flexaoGenero(t, 'vinculo', 'ativo', 'ativa')}</h2>
            <p className="text-sm text-muted-foreground">
              Os números aparecem aqui depois {flexaoGenero(t, 'vinculo', 'do primeiro', 'da primeira')} {t('vinculo')}.
            </p>
            <Link
              to="/clientes/novo"
              className="inline-flex min-h-11 items-center self-start text-sm font-medium text-primary underline underline-offset-4"
            >
              Cadastrar {t('cliente')}
            </Link>
          </CardContent>
        </Card>
        <SecaoCartoesIndicador espaco={espaco} painel="clientes" />
      </div>
    )
  }

  const numeros: { chave: string; conteudo: ReactNode }[] = [
    {
      chave: 'ativos',
      conteudo: (
        <Link to="/clientes" search={{ situacao: 'ativos' } as never} className={CLASSE_NUMERO}>
          Ativos: {formatarNumero(dados.ativos)} ({formatarVariacao(dados.variacaoNoMes)} no mês)
        </Link>
      ),
    },
    {
      chave: 'entradas',
      conteudo: (
        <button type="button" className={CLASSE_NUMERO} onClick={() => abrir({ tipo: 'entradas' })}>
          Entradas: {formatarNumero(dados.entradas.length)}
        </button>
      ),
    },
    {
      chave: 'saidas',
      conteudo: (
        <button type="button" className={CLASSE_NUMERO} onClick={() => abrir({ tipo: 'saidas' })}>
          Saídas: {formatarNumero(dados.saidas.length)}
        </button>
      ),
    },
    ...(risco
      ? [{
          chave: 'risco',
          conteudo: riscoCalculado ? (
            <button type="button" className={CLASSE_NUMERO} onClick={() => abrir({ tipo: 'risco' })}>
              Em risco: {formatarNumero(risco.pessoas.length)}
            </button>
          ) : (
            <p className="flex min-h-14 items-center rounded-lg border border-border bg-card px-3 py-3 text-base text-muted-foreground">
              Em risco: ainda não calculado
            </p>
          ),
        }]
      : []),
  ]

  const lista = selecao && montarLista(dados, selecao, t)

  function celulas(linha: LinhaPainelClientesDto, filtro: { grupo: string } | null, gruposIds: string[]) {
    const { ocupacao, emRisco } = linha
    return (
      <>
        <td className={`${filtro ? 'py-1' : 'py-3.5'} pr-2 align-top wrap-anywhere`}>
          {/* O total do local não abre lista: o filtro de local de /clientes usa o local gravado no vínculo, não o do grupo. */}
          {filtro ? (
            <Link
              to="/clientes"
              search={{ ...filtro, situacao: 'ativos' } as never}
              aria-label={`Ocupação de ${linha.nome}: ${formatarOcupacao(ocupacao)}`}
              className={CLASSE_NUMERO_TABELA}
            >
              {formatarOcupacao(ocupacao)}
            </Link>
          ) : (
            formatarOcupacao(ocupacao)
          )}
          {ocupacao.vagas && ocupacao.gruposSemCapacidade > 0 ? (
            <p className="text-xs text-muted-foreground wrap-anywhere">
              Fora da conta, sem limite de vagas: {ocupacao.gruposSemCapacidade}{' '}
              {t('grupo', { plural: ocupacao.gruposSemCapacidade > 1 })}
            </p>
          ) : null}
        </td>
        {dados.frequenciaDisponivel ? (
          <td className="py-3.5 pr-2 align-top wrap-anywhere">
            {linha.frequenciaPercentual === null ? `Sem ${t('compromisso')} no mês` : `${linha.frequenciaPercentual}%`}
          </td>
        ) : null}
        {risco ? (
          <td className={`${emRisco ? 'py-1' : 'py-3.5'} align-top wrap-anywhere`}>
            {emRisco === null ? (
              'Não calculado'
            ) : emRisco === 0 ? (
              '0'
            ) : (
              <button
                type="button"
                aria-label={`Em risco em ${linha.nome}: ${emRisco}`}
                className={CLASSE_NUMERO_TABELA}
                onClick={() => abrir({ tipo: 'risco', em: { nome: linha.nome, gruposIds } })}
              >
                {formatarNumero(emRisco)}
              </button>
            )}
          </td>
        ) : null}
      </>
    )
  }
  const colunas = 1 + Number(dados.frequenciaDisponivel) + Number(risco !== null)

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {cabecalho}

      <section aria-label="Resumo do mês" className="flex min-w-0 flex-col gap-3">
        <div data-testid="resumo-painel-clientes" className="grid min-w-0 grid-cols-2 gap-3">
          {numeros.map(({ chave, conteudo }, i) => (
            <div key={chave} className="flex min-w-0">
              {i > 0 ? <span className="sr-only"> · </span> : null}
              {conteudo}
            </div>
          ))}
        </div>
        {risco?.desatualizado ? (
          <p role="status" className="rounded-md border border-warning p-3 text-sm wrap-anywhere">
            O cálculo de risco está desatualizado: o último foi em{' '}
            {formatarDataHoraLocalBr(risco.calculadoEm!, dados.fuso)}. A lista pode ter mudado desde então.
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {riscoCalculado && !risco.desatualizado
            ? `Risco calculado em ${formatarDataHoraLocalBr(risco.calculadoEm!, dados.fuso)}. `
            : ''}
          {risco && !riscoCalculado ? 'O risco é calculado uma vez por dia, de manhã. ' : ''}
          Troca de {t('grupo')} não conta como entrada nem saída. Quem voltou conta como entrada.
        </p>
      </section>

      {selecao && lista ? <ListaPessoas key={JSON.stringify(selecao)} {...lista} aoFechar={fechar} /> : null}

      <SecaoCartoesIndicador espaco={espaco} painel="clientes" />

      {dados.metas.length > 0 ? (
        <section aria-labelledby="titulo-metas-painel-clientes" className="flex min-w-0 flex-col gap-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h2 id="titulo-metas-painel-clientes" className="text-lg font-semibold">
              Metas
            </h2>
            <Link
              to="/metas"
              className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4"
            >
              Gerenciar metas
            </Link>
          </div>
          <ul
            aria-labelledby="titulo-metas-painel-clientes"
            className="flex min-w-0 flex-col gap-2"
          >
            {dados.metas.map((meta) => (
              <li key={meta.metaId} className="min-w-0">
                <Card className="min-w-0">
                  <CardContent className="flex min-w-0 flex-col gap-1.5 py-3">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold wrap-anywhere">{meta.indicadorNome}</span>
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${classeBadgeSituacaoMeta(meta.situacao)}`}
                      >
                        {ROTULOS_SITUACAO_META[meta.situacao]}
                      </span>
                    </div>
                    <p className="text-sm text-foreground wrap-anywhere">
                      {formatarRealizadoContraMetaTexto(meta)} · prazo {formatarDataIsoBr(meta.fim)}
                    </p>
                    {meta.semHistoricoNoPrazo ? (
                      <p role="note" className="text-xs text-muted-foreground wrap-anywhere">
                        {formatarAvisoSemHistoricoMeta(meta.fim)}
                      </p>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="titulo-saidas-motivo" className="flex min-w-0 flex-col gap-3">
        <h2 id="titulo-saidas-motivo" className="text-lg font-semibold">Saídas do mês por motivo</h2>
        {dados.saidasPorMotivo.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ninguém saiu neste mês.</p>
        ) : (
          <ul aria-labelledby="titulo-saidas-motivo" className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border bg-card px-3">
            {dados.saidasPorMotivo.map(({ motivo, total }) => (
              <li key={motivo} className="min-w-0">
                <button
                  type="button"
                  className={`${CLASSE_NUMERO_TABELA} w-full`}
                  onClick={() => abrir({ tipo: 'saidas', motivo })}
                >
                  {rotuloMotivo(motivo, t)}: {formatarNumero(total)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {dados.locais ? (
        <section aria-labelledby="titulo-por-grupo" className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="titulo-por-grupo" className="text-lg font-semibold wrap-anywhere">
              Por {t('grupo')} e por {t('local')}
            </h2>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Quem participa de mais de um horário aparece em cada {t('grupo')}, mas conta uma vez em Ativos e em Em risco.
            </p>
          </div>
          {dados.locais.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Ainda não há {t('grupo', { plural: true })} para mostrar.
            </p>
          ) : (
            dados.locais.map((local) => (
              <Card key={local.id} className="min-w-0">
                <CardContent className="min-w-0 py-4">
                  <table className="w-full table-fixed text-left text-sm">
                    <caption className="pb-2 text-left text-base font-semibold wrap-anywhere">{local.nome}</caption>
                    <thead className="text-xs text-muted-foreground">
                      <tr>
                        <th scope="col" className="pr-2 pb-1 align-bottom font-medium wrap-anywhere">Ocupação</th>
                        {dados.frequenciaDisponivel ? (
                          <th scope="col" className="pr-2 pb-1 align-bottom font-medium wrap-anywhere">Frequência média</th>
                        ) : null}
                        {risco ? <th scope="col" className="pb-1 align-bottom font-medium wrap-anywhere">Em risco</th> : null}
                      </tr>
                    </thead>
                    {local.gruposDoLocal.map((grupo) => (
                      <tbody key={grupo.id} className="border-t border-border">
                        <tr>
                          <th scope="rowgroup" colSpan={colunas} className="pt-2 font-medium wrap-anywhere">{grupo.nome}</th>
                        </tr>
                        <tr>{celulas(grupo, { grupo: grupo.id }, [grupo.id])}</tr>
                      </tbody>
                    ))}
                    {local.gruposDoLocal.length > 1 ? (
                      <tbody className="border-t-2 border-border">
                        <tr>
                          <th scope="rowgroup" colSpan={colunas} className="pt-2 font-semibold wrap-anywhere">Total {flexaoGenero(t, 'local', 'do', 'da')} {t('local')}</th>
                        </tr>
                        <tr>{celulas(local, null, local.gruposDoLocal.map((g) => g.id))}</tr>
                      </tbody>
                    ) : null}
                  </table>
                </CardContent>
              </Card>
            ))
          )}
        </section>
      ) : null}
    </div>
  )
}
