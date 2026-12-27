import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  calcularIdadeEmAnos,
  ordenarGruposPorIdade,
  type CadastroRapidoDto,
  type ResponsavelPorTelefoneDto,
} from '@/lib/cadastro-rapido'
import {
  formatarMoedaCentavos,
  type PagadorOpcaoFichaDto,
} from '@/lib/dinheiro'
import { formatarFaixaEtaria, formatarHorarioGrupo, type GrupoListadoDto } from '@/lib/grupos'
import { mesmoPrimeiroNome, type InteressadoDto } from '@/lib/interessados'
import { formatarDiaCurtoIso, type DetalheVisitantePresencaDto } from '@/lib/presencas'
import { ROTULOS_TIPO_RELACAO } from '@/lib/relacoes'
import { obterCamposExtrasPessoaPacote, obterPacote, obterTiposRelacaoPacote } from '@/pacotes'
import type { TipoRelacao } from '@/pacotes/tipos'
import { CamposExtrasInputs, montarPayloadCamposExtras } from './campos-extras-inputs'
import type { EspacoUsuario } from './espacos-api'
import { FormularioAssinatura, type ResultadoFormularioAssinatura } from './ficha-plano'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

interface ErroRespostaApi {
  error?: { message?: string; details?: Record<string, string[]> }
}

async function lerMensagemErro(resposta: Response, padrao: string): Promise<string> {
  try {
    const corpo = (await resposta.json()) as ErroRespostaApi
    const detalhe = corpo.error?.details ? Object.values(corpo.error.details).flat()[0] : undefined
    return corpo.error?.message || detalhe || padrao
  } catch {
    return padrao
  }
}

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function buscarVisitantePresencaApi(
  presencaId: string,
  signal?: AbortSignal,
): Promise<DetalheVisitantePresencaDto> {
  const resposta = await fetch(`/api/presencas/visitantes/${encodeURIComponent(presencaId)}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os dados do visitante.'))
  }
  return (await resposta.json()) as DetalheVisitantePresencaDto
}

async function buscarInteressadoApi(id: string, signal?: AbortSignal): Promise<InteressadoDto> {
  const resposta = await fetch(`/api/interessados/${encodeURIComponent(id)}`, { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar os dados do interessado.'))
  return (await resposta.json()) as InteressadoDto
}

// Usa um cadastro que já existe em vez de criar outro (VND.1).
async function usarCadastroApi(id: string, pessoaId: string): Promise<void> {
  const resposta = await fetch(`/api/interessados/${encodeURIComponent(id)}/usar-cadastro`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pessoaId }),
  })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível usar este cadastro.'))
}

async function listarGruposApi(signal?: AbortSignal): Promise<GrupoListadoDto[]> {
  const resposta = await fetch('/api/grupos', { credentials: 'same-origin', signal })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível carregar a lista.'))
  return ((await resposta.json()) as { grupos?: GrupoListadoDto[] }).grupos ?? []
}

async function buscarTelefoneApi(telefone: string, signal?: AbortSignal): Promise<ResponsavelPorTelefoneDto[]> {
  const resposta = await fetch(`/api/pessoas/responsavel-por-telefone?telefone=${encodeURIComponent(telefone)}`, {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) throw new Error(await lerMensagemErro(resposta, 'Não foi possível consultar o telefone.'))
  return ((await resposta.json()) as { responsaveis?: ResponsavelPorTelefoneDto[] }).responsaveis ?? []
}

// Dia local do aparelho, no formato da data de nascimento, só para ordenar os grupos pela idade.
function hojeLocal(): string {
  const agora = new Date()
  const mes = String(agora.getMonth() + 1).padStart(2, '0')
  const dia = String(agora.getDate()).padStart(2, '0')
  return `${agora.getFullYear()}-${mes}-${dia}`
}

function contarDigitos(texto: string): number {
  return texto.replace(/\D/g, '').length
}

function juntarNomes(nomes: string[]): string {
  if (nomes.length <= 1) return nomes.join('')
  return `${nomes.slice(0, -1).join(', ')} e ${nomes.at(-1)}`
}

const CLASSE_SELECT =
  'flex h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

interface EstadoFormulario {
  nome: string
  dataNascimento: string
  grupoId: string
  telefone: string
  responsavelExistenteId: string | null
  responsavelNome: string
  tipo: TipoRelacao | ''
  veioDe: string
  camposExtras: Record<string, string>
}

const FORMULARIO_VAZIO: EstadoFormulario = {
  nome: '',
  dataNascimento: '',
  grupoId: '',
  telefone: '',
  responsavelExistenteId: null,
  responsavelNome: '',
  tipo: '',
  veioDe: '',
  camposExtras: {},
}

export default function TelaClienteNovo({ espaco }: { espaco: EspacoUsuario }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { t, dicionario } = useTermos(espaco)
  const { pode } = usePapel(espaco)
  const podeCamposExtras = pode('dono')
  const podePassoPlano = pode('dono') && Boolean(espaco.blocosLigados?.includes('dinheiro'))
  const masculino = dicionario.cliente.genero === 'm'
  const doResponsavel = dicionario.contato_relacionado.genero === 'f' ? 'da' : 'do'
  const pacote = obterPacote(espaco.pacoteId)
  const tiposRelacao = obterTiposRelacaoPacote(pacote)
  const definicoesCamposExtras =
    espaco.camposExtrasPessoa ?? obterCamposExtrasPessoaPacote(pacote)

  const presencaIdUrl = useRouterState({
    select: (estado) => {
      const busca = estado.location.searchStr ?? ''
      const params = new URLSearchParams(busca.startsWith('?') ? busca.slice(1) : busca)
      const valor = params.get('presencaId')?.trim()
      return valor && PADRAO_UUID.test(valor) ? valor : null
    },
  })

  const oportunidadeIdUrl = useRouterState({
    select: (estado) => {
      const valor = new URLSearchParams(estado.location.searchStr ?? '').get('oportunidadeId')?.trim()
      return valor && PADRAO_UUID.test(valor) ? valor : null
    },
  })

  const [presencaDescartada, setPresencaDescartada] = useState(false)
  const presencaIdAtiva = presencaDescartada ? null : presencaIdUrl
  const oportunidadeIdAtiva = presencaDescartada ? null : oportunidadeIdUrl

  const [form, setForm] = useState<EstadoFormulario>(FORMULARIO_VAZIO)
  const [errosCamposExtras, setErrosCamposExtras] = useState<Record<string, string>>({})
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [concluido, setConcluido] = useState<CadastroRapidoDto | null>(null)
  const [estadoPassoPlano, setEstadoPassoPlano] = useState<
    | { tipo: 'pendente'; erroUltimaTentativa?: string }
    | { tipo: 'salvo'; resultado: ResultadoFormularioAssinatura }
    | { tipo: 'pulado' }
  >({ tipo: 'pendente' })
  const [telefoneBuscado, setTelefoneBuscado] = useState('')
  const refsCamposExtras = useRef(new Map<string, HTMLElement | null>())
  const focoCampoExtraPendenteRef = useRef<string | null>(null)
  const presencaAplicadaRef = useRef<string | null>(null)

  const consultaVisitante = useQuery({
    queryKey: ['presenca-visitante', espaco.id, presencaIdAtiva],
    queryFn: ({ signal }) => buscarVisitantePresencaApi(presencaIdAtiva!, signal),
    enabled: presencaIdAtiva !== null,
    retry: false,
  })

  useEffect(() => {
    const visitante = consultaVisitante.data
    if (!visitante || visitante.jaLigada || presencaAplicadaRef.current === visitante.id) return
    presencaAplicadaRef.current = visitante.id
    setForm((atual) => ({
      ...atual,
      nome: atual.nome.trim() ? atual.nome : visitante.nome,
      grupoId: atual.grupoId || (visitante.grupoId ?? ''),
    }))
  }, [consultaVisitante.data])

  const consultaInteressado = useQuery({
    queryKey: ['interessado', espaco.id, oportunidadeIdAtiva],
    queryFn: ({ signal }) => buscarInteressadoApi(oportunidadeIdAtiva!, signal),
    enabled: oportunidadeIdAtiva !== null,
    retry: false,
  })
  const interessado = oportunidadeIdAtiva ? (consultaInteressado.data ?? null) : null

  useEffect(() => {
    const dados = consultaInteressado.data
    if (!dados || dados.etapa === 'matriculado' || presencaAplicadaRef.current === dados.id) return
    presencaAplicadaRef.current = dados.id
    setForm((atual) => ({
      ...atual,
      nome: atual.nome.trim() ? atual.nome : (dados.criancaNome ?? ''),
      grupoId: atual.grupoId || (dados.experimental?.grupoId ?? ''),
      telefone: atual.telefone.trim() ? atual.telefone : dados.telefone,
      responsavelNome: atual.responsavelNome.trim() ? atual.responsavelNome : (dados.responsavelNome ?? ''),
      tipo: atual.tipo || (dados.tipoRelacao ?? ''),
      veioDe: atual.veioDe.trim() ? atual.veioDe : dados.origem,
    }))
  }, [consultaInteressado.data])

  useEffect(() => {
    if (!enviando && focoCampoExtraPendenteRef.current) {
      const chave = focoCampoExtraPendenteRef.current
      focoCampoExtraPendenteRef.current = null
      refsCamposExtras.current.get(chave)?.focus()
    }
  }, [enviando, errosCamposExtras])

  const consultaGrupos = useQuery({
    queryKey: ['grupos', espaco.id, 'cadastro'],
    queryFn: ({ signal }) => listarGruposApi(signal),
    retry: false,
  })

  // Busca pelo telefone quando ele tem dígitos suficientes (DDD e número), com pequena espera entre teclas.
  useEffect(() => {
    if (contarDigitos(form.telefone) < 10) return
    const espera = setTimeout(() => setTelefoneBuscado(form.telefone.trim()), 400)
    return () => clearTimeout(espera)
  }, [form.telefone])

  const telefoneValido = contarDigitos(telefoneBuscado) >= 10 && telefoneBuscado === form.telefone.trim()
  const consultaTelefone = useQuery({
    queryKey: ['responsavel-por-telefone', espaco.id, telefoneBuscado],
    queryFn: ({ signal }) => buscarTelefoneApi(telefoneBuscado, signal),
    enabled: telefoneValido,
    retry: false,
  })

  const idade = form.dataNascimento
    ? calcularIdadeEmAnos(form.dataNascimento, hojeLocal())
    : (interessado?.criancaIdade ?? null)
  const grupos = ordenarGruposPorIdade(consultaGrupos.data ?? [], idade)
  const encontrados = telefoneValido ? (consultaTelefone.data ?? []) : []
  const responsavelExistente = encontrados.find((r) => r.id === form.responsavelExistenteId) ?? null
  const precisaDadosNovoResponsavel = telefoneValido && consultaTelefone.isSuccess && !responsavelExistente
  const precisaTipoExistente = responsavelExistente !== null && responsavelExistente.dependentes.length === 0

  function atualizar<K extends keyof EstadoFormulario>(campo: K, valor: EstadoFormulario[K]) {
    setForm((atual) => ({ ...atual, [campo]: valor }))
  }

  function aoMudarTelefone(valor: string) {
    setForm((atual) => ({ ...atual, telefone: valor, responsavelExistenteId: null }))
  }

  function atualizarCampoExtra(chave: string, valor: string) {
    setForm((atual) => ({ ...atual, camposExtras: { ...atual.camposExtras, [chave]: valor } }))
    if (errosCamposExtras[chave]) {
      setErrosCamposExtras((atual) => {
        const proximo = { ...atual }
        delete proximo[chave]
        return proximo
      })
    }
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    setErro(null)
    setErrosCamposExtras({})
    if (!form.nome.trim()) return setErro('Informe o nome.')
    if (!form.dataNascimento) return setErro('Informe a data de nascimento.')
    if (!form.grupoId) return setErro(`Escolha ${t('grupo', { artigo: true })}.`)
    if (contarDigitos(form.telefone) < 10) return setErro(`Informe o telefone ${doResponsavel} ${t('contato_relacionado')}.`)

    let responsavel: Record<string, unknown>
    if (responsavelExistente) {
      if (precisaTipoExistente && !form.tipo) return setErro('Escolha o tipo de relação.')
      responsavel = { pessoaId: responsavelExistente.id, ...(form.tipo ? { tipo: form.tipo } : {}) }
    } else {
      if (!form.responsavelNome.trim()) return setErro(`Informe o nome ${doResponsavel} ${t('contato_relacionado')}.`)
      if (!form.tipo) return setErro('Escolha o tipo de relação.')
      responsavel = { nome: form.responsavelNome.trim(), telefone: form.telefone.trim(), tipo: form.tipo }
    }

    let camposExtrasPayload: Record<string, string | number | null> | undefined
    if (podeCamposExtras && definicoesCamposExtras.length > 0) {
      const convertido = montarPayloadCamposExtras(definicoesCamposExtras, form.camposExtras, {
        incluirVaziosComoNull: false,
      })
      if (!convertido.ok) {
        setErrosCamposExtras(convertido.erros)
        setErro(convertido.erros[convertido.primeiraChave] ?? 'Verifique as informações adicionais.')
        refsCamposExtras.current.get(convertido.primeiraChave)?.focus()
        return
      }
      if (Object.keys(convertido.payload).length > 0) {
        camposExtrasPayload = convertido.payload
      }
    }

    setEnviando(true)
    try {
      const resposta = await fetch('/api/pessoas/cadastro-rapido', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: form.nome.trim(),
          dataNascimento: form.dataNascimento,
          grupoId: form.grupoId,
          veioDe: form.veioDe.trim() || null,
          ...(camposExtrasPayload ? { camposExtras: camposExtrasPayload } : {}),
          ...(presencaIdAtiva ? { presencaId: presencaIdAtiva } : {}),
          ...(oportunidadeIdAtiva ? { oportunidadeId: oportunidadeIdAtiva } : {}),
          responsavel,
        }),
      })
      if (!resposta.ok) {
        // Critério 3: em erro, nada é gravado e o formulário mantém o que foi digitado.
        let mensagem = 'Não foi possível salvar o cadastro.'
        const novosErrosCampos: Record<string, string> = {}
        try {
          const corpo = (await resposta.json()) as ErroRespostaApi
          const detalhe = corpo.error?.details ? Object.values(corpo.error.details).flat()[0] : undefined
          mensagem = corpo.error?.message || detalhe || mensagem
          if (corpo.error?.details) {
            for (const [chave, lista] of Object.entries(corpo.error.details)) {
              const texto = lista[0]
              if (texto && definicoesCamposExtras.some((d) => d.chave === chave)) {
                novosErrosCampos[chave] = texto
              }
            }
          }
        } catch {
          // Mantém a mensagem padrão.
        }
        if (Object.keys(novosErrosCampos).length > 0) {
          setErrosCamposExtras(novosErrosCampos)
          focoCampoExtraPendenteRef.current = Object.keys(novosErrosCampos)[0] ?? null
        }
        setErro(mensagem)
        return
      }
      const salvo = (await resposta.json()) as CadastroRapidoDto
      if (salvo.presencaLigadaId) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] }),
          queryClient.invalidateQueries({ queryKey: ['presenca-compromisso', espaco.id] }),
        ])
      }
      if (salvo.oportunidadeId) await atualizarInteressados()
      setEstadoPassoPlano({ tipo: 'pendente' })
      setConcluido(salvo)
    } catch {
      setErro('Sem conexão com o servidor. Confira o sinal e tente de novo; o que foi digitado continua aqui.')
    } finally {
      setEnviando(false)
    }
  }

  async function atualizarInteressados() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['interessados', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['interessado', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['hoje', espaco.id] }),
      queryClient.invalidateQueries({ queryKey: ['presenca-compromisso', espaco.id] }),
    ])
  }

  async function aoUsarCadastro(pessoaId: string) {
    if (!interessado || enviando) return
    setErro(null)
    setEnviando(true)
    try {
      await usarCadastroApi(interessado.id, pessoaId)
      await atualizarInteressados()
      await navigate({ to: '/clientes/$id', params: { id: pessoaId } })
    } catch (falha) {
      setErro(falha instanceof Error ? falha.message : 'Não foi possível usar este cadastro.')
    } finally {
      setEnviando(false)
    }
  }

  function cadastrarOutro() {
    setConcluido(null)
    setEstadoPassoPlano({ tipo: 'pendente' })
    setErro(null)
    setErrosCamposExtras({})
    setTelefoneBuscado('')
    setPresencaDescartada(true)
    presencaAplicadaRef.current = null
    setForm(FORMULARIO_VAZIO)
  }

  const titulo = `${masculino ? 'Novo' : 'Nova'} ${t('cliente')}`

  if (concluido) {
    const pagadoresPassoPlano: PagadorOpcaoFichaDto[] = [
      {
        id: concluido.responsavel.id,
        nome: concluido.responsavel.nome,
        tipo: null,
        financeiro: true,
        ehPropriaPessoa: false,
      },
      ...(concluido.responsavel.id !== concluido.pessoa.id
        ? [
            {
              id: concluido.pessoa.id,
              nome: concluido.pessoa.nome,
              tipo: null,
              financeiro: false,
              ehPropriaPessoa: true,
            },
          ]
        : []),
    ]

    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
        <Card>
          <CardContent role="status" className="flex min-w-0 flex-col gap-2 pt-6">
            <p className="text-base font-semibold wrap-anywhere">
              {concluido.pessoa.nome} {masculino ? 'cadastrado' : 'cadastrada'} em {concluido.vinculo.grupoNome}.
            </p>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {t('contato_relacionado', { maiuscula: true })}: {concluido.responsavel.nome}
            </p>
            {concluido.presencaLigadaId ? (
              <p className="text-sm text-foreground wrap-anywhere">
                Presença da {t('compromisso')} vinculada ao cadastro.
              </p>
            ) : null}
            {concluido.avisoCapacidade.atingida ? (
              <p className="text-sm font-medium text-foreground wrap-anywhere">
                {t('grupo', { maiuscula: true })} com {concluido.avisoCapacidade.ativos} de {concluido.avisoCapacidade.capacidade} vagas ocupadas.
              </p>
            ) : null}
            {podePassoPlano && estadoPassoPlano.tipo === 'salvo' ? (
              <p className="text-sm font-medium text-success wrap-anywhere">
                {t('oferta', { maiuscula: true })}: {estadoPassoPlano.resultado.ofertaNome} ·{' '}
                {estadoPassoPlano.resultado.recebedor === 'organizacao'
                  ? `recebe ${estadoPassoPlano.resultado.organizacaoRecebedoraNome ?? 'Organização parceira'}`
                  : formatarMoedaCentavos(estadoPassoPlano.resultado.valorCombinadoCentavos)}
              </p>
            ) : null}
            {podePassoPlano && estadoPassoPlano.tipo === 'pulado' ? (
              <p className="text-sm text-muted-foreground wrap-anywhere">
                Você pode escolher {t('oferta', { artigo: true })} depois pela ficha.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2 pt-2">
              <Button type="button" className="min-h-11" onClick={cadastrarOutro}>
                Cadastrar outro
              </Button>
              {concluido.presencaLigadaId ? (
                <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
                  Voltar para Hoje
                </Link>
              ) : null}
              {concluido.oportunidadeId ? (
                <Link to="/interessados" className="inline-flex min-h-11 items-center text-sm text-primary underline">
                  Ver {t('oportunidade', { plural: true })}
                </Link>
              ) : null}
              <Link
                to="/clientes/$id"
                params={{ id: concluido.pessoa.id }}
                className="inline-flex min-h-11 items-center text-sm text-primary underline"
              >
                Abrir ficha
              </Link>
              <Link to="/clientes" className="inline-flex min-h-11 items-center text-sm text-primary underline">
                Ver {t('cliente', { plural: true })}
              </Link>
            </div>
          </CardContent>
        </Card>

        {podePassoPlano && estadoPassoPlano.tipo === 'pendente' ? (
          <Card className="min-w-0">
            <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
              <div className="flex flex-col gap-1">
                <h2 className="text-lg font-semibold wrap-anywhere">
                  {t('oferta', { maiuscula: true })} (opcional)
                </h2>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  Escolha {t('oferta', { artigo: true })} agora ou pule para definir depois na ficha.
                </p>
              </div>
              {estadoPassoPlano.erroUltimaTentativa ? (
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  {concluido.pessoa.nome} continua {masculino ? 'cadastrado' : 'cadastrada'}. Você pode tentar de novo aqui ou escolher {t('oferta', { artigo: true })} pela{' '}
                  <Link
                    to="/clientes/$id"
                    params={{ id: concluido.pessoa.id }}
                    className="text-primary underline"
                  >
                    ficha
                  </Link>
                  .
                </p>
              ) : null}
              <FormularioAssinatura
                espaco={espaco}
                modo="escolher"
                vinculoId={concluido.vinculo.id}
                pagadores={pagadoresPassoPlano}
                responsavelFinanceiroId={concluido.responsavel.id}
                prefixoId="cadastro-plano"
                rotuloBotaoSalvar={`Salvar ${t('oferta')}`}
                rotuloBotaoCancelar="Pular"
                aoSucesso={async (resultado) => {
                  setEstadoPassoPlano({ tipo: 'salvo', resultado })
                  await Promise.all([
                    queryClient.invalidateQueries({ queryKey: ['ofertas', espaco.id] }),
                    queryClient.invalidateQueries({ queryKey: ['cobrancas-mes', espaco.id] }),
                    queryClient.invalidateQueries({ queryKey: ['ficha', espaco.id, concluido.pessoa.id] }),
                    queryClient.invalidateQueries({ queryKey: ['plano-ficha', espaco.id, concluido.pessoa.id] }),
                  ])
                }}
                aoErro={(mensagem) => {
                  setEstadoPassoPlano({ tipo: 'pendente', erroUltimaTentativa: mensagem })
                }}
                aoCancelar={() => setEstadoPassoPlano({ tipo: 'pulado' })}
              />
            </CardContent>
          </Card>
        ) : null}
      </div>
    )
  }

  if (presencaIdAtiva && consultaVisitante.isPending) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
        <Card aria-busy="true" aria-label="Carregando dados do visitante">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-5 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-11 w-full animate-pulse rounded bg-muted" />
            <div className="h-11 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      </div>
    )
  }

  if (presencaIdAtiva && consultaVisitante.isError) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-base font-medium text-foreground wrap-anywhere">
              {consultaVisitante.error instanceof Error
                ? consultaVisitante.error.message
                : 'Não foi possível carregar os dados do visitante.'}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11" onClick={() => void consultaVisitante.refetch()}>
                Tentar de novo
              </Button>
              <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
                Voltar para Hoje
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (presencaIdAtiva && consultaVisitante.data?.jaLigada) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
        <Card>
          <CardContent role="status" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-base font-medium text-foreground wrap-anywhere">
              Este visitante já teve o cadastro completado.
            </p>
            <div className="flex flex-wrap gap-2">
              <Link to="/hoje" className="inline-flex min-h-11 items-center text-sm text-primary underline">
                Voltar para Hoje
              </Link>
              <Button type="button" variant="outline" className="min-h-11" onClick={cadastrarOutro}>
                Fazer outro cadastro
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (oportunidadeIdAtiva && (consultaInteressado.isPending || consultaInteressado.isError || interessado?.etapa === 'matriculado')) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
        {consultaInteressado.isPending ? (
          <Card aria-busy="true" aria-label={`Carregando ${t('oportunidade')}`}>
            <CardContent className="flex flex-col gap-3 pt-6">
              <div className="h-5 w-48 max-w-full animate-pulse rounded bg-muted" />
              <div className="h-11 w-full animate-pulse rounded bg-muted" />
              <div className="h-11 w-full animate-pulse rounded bg-muted" />
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent role={consultaInteressado.isError ? 'alert' : 'status'} className="flex min-w-0 flex-col gap-3 pt-6">
              <p className="text-base font-medium text-foreground wrap-anywhere">
                {consultaInteressado.isError ? consultaInteressado.error.message : 'Este cadastro já foi feito.'}
              </p>
              <div className="flex flex-wrap gap-2">
                {consultaInteressado.isError ? (
                  <Button type="button" className="min-h-11" onClick={() => void consultaInteressado.refetch()}>
                    Tentar de novo
                  </Button>
                ) : interessado?.pessoaId ? (
                  <Link
                    to="/clientes/$id"
                    params={{ id: interessado.pessoaId }}
                    className="inline-flex min-h-11 items-center text-sm text-primary underline"
                  >
                    Abrir ficha
                  </Link>
                ) : null}
                <Link to="/interessados" className="inline-flex min-h-11 items-center text-sm text-primary underline">
                  Voltar para {t('oportunidade', { plural: true })}
                </Link>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    )
  }

  const visitanteAtivo = presencaIdAtiva ? consultaVisitante.data ?? null : null
  const rotuloTipoVisitante = visitanteAtivo
    ? visitanteAtivo.situacao === 'experimental'
      ? t('experiencia')
      : t('visitante')
    : null

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h1 className="text-2xl font-semibold wrap-anywhere">{titulo}</h1>
      {visitanteAtivo && rotuloTipoVisitante ? (
        <p
          role="status"
          className="rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground wrap-anywhere"
        >
          Completando cadastro de {visitanteAtivo.nome} ({rotuloTipoVisitante} em {formatarDiaCurtoIso(visitanteAtivo.dia)}).
        </p>
      ) : null}
      {interessado ? (
        <p
          role="status"
          className="rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground wrap-anywhere"
        >
          Dados trazidos de {t('oportunidade', { plural: true })}. Confira e informe a data de nascimento
          {interessado.criancaIdade !== null
            ? ` (${interessado.criancaIdade === 1 ? '1 ano' : `${interessado.criancaIdade} anos`} no primeiro contato)`
            : ''}
          .
        </p>
      ) : null}
      <Card className="min-w-0">
        <CardContent className="pt-6">
          <form aria-label={titulo} className="flex min-w-0 flex-col gap-4" onSubmit={aoEnviar} noValidate>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="cliente-nome">Nome</Label>
              <Input
                id="cliente-nome"
                autoComplete="off"
                maxLength={200}
                value={form.nome}
                onChange={(e) => atualizar('nome', e.target.value)}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="cliente-nascimento">Data de nascimento</Label>
              <Input
                id="cliente-nascimento"
                type="date"
                value={form.dataNascimento}
                onChange={(e) => atualizar('dataNascimento', e.target.value)}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor="cliente-grupo">{t('grupo', { maiuscula: true })}</Label>
              {consultaGrupos.isError ? (
                <div role="alert" className="flex flex-col gap-2 text-sm text-destructive">
                  <span>{consultaGrupos.error instanceof Error ? consultaGrupos.error.message : 'Não foi possível carregar a lista.'}</span>
                  <div>
                    <Button type="button" variant="outline" className="min-h-11" onClick={() => void consultaGrupos.refetch()}>
                      Tentar de novo
                    </Button>
                  </div>
                </div>
              ) : (
                <select
                  id="cliente-grupo"
                  className={CLASSE_SELECT}
                  value={form.grupoId}
                  disabled={consultaGrupos.isPending || grupos.length === 0}
                  onChange={(e) => atualizar('grupoId', e.target.value)}
                >
                  <option value="">
                    {consultaGrupos.isPending
                      ? 'Carregando...'
                      : grupos.length === 0
                        ? `Nenhum ${t('grupo')} ativo`
                        : `Escolha ${t('grupo', { artigo: true })}`}
                  </option>
                  {grupos.map((grupo) => {
                    const idadeTexto = formatarFaixaEtaria(grupo.idadeMin, grupo.idadeMax)
                    const sufixo = idade !== null && !grupo.compativel ? ' (fora da idade)' : ''
                    return (
                      <option key={grupo.id} value={grupo.id}>
                        {grupo.nome} · {formatarHorarioGrupo(grupo.diasSemana, grupo.horaInicio)}
                        {idadeTexto ? ` · ${idadeTexto}` : ''}
                        {sufixo}
                      </option>
                    )
                  })}
                </select>
              )}
            </div>

            <fieldset className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
              <legend className="px-1 text-sm font-medium text-foreground">{t('contato_relacionado', { maiuscula: true })}</legend>
              <div className="flex min-w-0 flex-col gap-1.5">
                <Label htmlFor="responsavel-telefone">Telefone</Label>
                <Input
                  id="responsavel-telefone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={form.telefone}
                  onChange={(e) => aoMudarTelefone(e.target.value)}
                />
              </div>

              {telefoneValido && consultaTelefone.isPending ? (
                <p className="text-sm text-muted-foreground">Procurando o telefone...</p>
              ) : null}
              {telefoneValido && consultaTelefone.isError ? (
                <p role="alert" className="text-sm text-destructive wrap-anywhere">
                  {consultaTelefone.error instanceof Error ? consultaTelefone.error.message : 'Não foi possível consultar o telefone.'}
                </p>
              ) : null}

              {encontrados.map((pessoa) => {
                const ligado = pessoa.id === form.responsavelExistenteId
                const dependentes = juntarNomes(pessoa.dependentes.map((d) => d.nome))
                return (
                  <div key={pessoa.id} className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/40 p-3">
                    <p className="text-sm text-foreground wrap-anywhere">
                      Telefone já cadastrado: {pessoa.nome}
                      {dependentes ? `, ${t('contato_relacionado')} por ${dependentes}` : ''}
                    </p>
                    <div>
                      <Button
                        type="button"
                        variant={ligado ? 'default' : 'outline'}
                        className="min-h-11"
                        aria-pressed={ligado}
                        onClick={() => atualizar('responsavelExistenteId', ligado ? null : pessoa.id)}
                      >
                        {ligado ? `Ligado a ${pessoa.nome}` : `Ligar a ${pessoa.nome}`}
                      </Button>
                    </div>
                    {interessado
                      ? pessoa.dependentes
                          .filter((d) => mesmoPrimeiroNome(d.nome, form.nome))
                          .map((d) => (
                            <div key={d.id} className="flex min-w-0 flex-col gap-2 border-t border-border pt-2">
                              <p className="text-sm text-foreground wrap-anywhere">
                                {d.nome} já tem cadastro. Se for a mesma pessoa, use o que existe.
                              </p>
                              <div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-auto min-h-11 max-w-full whitespace-normal"
                                  disabled={enviando}
                                  onClick={() => void aoUsarCadastro(d.id)}
                                >
                                  Usar o cadastro de {d.nome}
                                </Button>
                              </div>
                            </div>
                          ))
                      : null}
                  </div>
                )
              })}

              {precisaDadosNovoResponsavel ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="responsavel-nome">Nome {doResponsavel} {t('contato_relacionado')}</Label>
                  <Input
                    id="responsavel-nome"
                    autoComplete="off"
                    maxLength={200}
                    value={form.responsavelNome}
                    onChange={(e) => atualizar('responsavelNome', e.target.value)}
                  />
                </div>
              ) : null}

              {precisaDadosNovoResponsavel || precisaTipoExistente ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="responsavel-tipo">Relação</Label>
                  <select
                    id="responsavel-tipo"
                    className={CLASSE_SELECT}
                    value={form.tipo}
                    onChange={(e) => atualizar('tipo', e.target.value as TipoRelacao | '')}
                  >
                    <option value="">Escolha a relação</option>
                    {tiposRelacao.map((tipo) => (
                      <option key={tipo} value={tipo}>
                        {ROTULOS_TIPO_RELACAO[tipo]}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </fieldset>

            <details className="min-w-0">
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-primary">Mais informações</summary>
              <div className="flex min-w-0 flex-col gap-3 pt-2">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="cliente-veio-de">Veio de</Label>
                  <Input
                    id="cliente-veio-de"
                    maxLength={80}
                    value={form.veioDe}
                    onChange={(e) => atualizar('veioDe', e.target.value)}
                  />
                </div>
                {podeCamposExtras && definicoesCamposExtras.length > 0 ? (
                  <CamposExtrasInputs
                    definicoes={definicoesCamposExtras}
                    valores={form.camposExtras}
                    erros={errosCamposExtras}
                    prefixoId="cliente-campo-extra"
                    desabilitado={enviando}
                    aoMudar={atualizarCampoExtra}
                    aoRegistrarRef={(chave, el) => {
                      refsCamposExtras.current.set(chave, el)
                    }}
                  />
                ) : null}
              </div>
            </details>

            {erro ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {erro}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <Button type="submit" className="min-h-11" disabled={enviando}>
                {enviando ? 'Salvando...' : 'Salvar'}
              </Button>
              <Link to="/clientes" className="inline-flex min-h-11 items-center text-sm text-primary underline">
                Voltar
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
