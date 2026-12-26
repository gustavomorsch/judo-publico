import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { FichaDto, ResponsavelFichaDto } from '@/lib/ficha'
import { ROTULOS_TIPO_RELACAO } from '@/lib/relacoes'
import type { EspacoUsuario } from './espacos-api'
import { SecaoCamposExtras } from './ficha-campos-extras'
import { SecaoDadosPessoais } from './ficha-dados-pessoais'
import { SecaoFrequencia } from './ficha-frequencia'
import { SecaoNiveis } from './ficha-niveis'
import { SecaoMatricula } from './ficha-matricula'
import { SecaoObservacoes } from './ficha-observacoes'
import { SecaoPlano } from './ficha-plano'
import { SecaoPesquisaSaida } from './ficha-pesquisa-saida'
import { SecaoTermos } from './ficha-termos'
import { CartaoHoje } from './hoje'
import { usePapel } from './use-papel'
import { useTermos } from './use-termos'

class ErroFicha extends Error {
  constructor(
    readonly status: number,
    mensagem: string,
  ) {
    super(mensagem)
  }
}

async function carregarFichaApi(pessoaId: string, signal?: AbortSignal): Promise<FichaDto> {
  const resposta = await fetch(`/api/pessoas/${encodeURIComponent(pessoaId)}/ficha`, { credentials: 'same-origin', signal })
  if (!resposta.ok) {
    let mensagem = 'Não foi possível carregar a ficha.'
    try {
      const corpo = (await resposta.json()) as { error?: { message?: string } }
      if (corpo.error?.message) mensagem = corpo.error.message
    } catch {
      // Mantém a mensagem padrão.
    }
    throw new ErroFicha(resposta.status, mensagem)
  }
  return (await resposta.json()) as FichaDto
}

// "2026-02-01" vira "02/2026".
function mesAno(data: string): string {
  const [ano, mes] = data.split('-')
  return ano && mes ? `${mes}/${ano}` : data
}

function dataHora(iso: string): string {
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return iso
  return `${data.toLocaleDateString('pt-BR')} ${data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
}

function formatarTelefone(telefone: string): string {
  const digitos = telefone.replace(/\D/g, '')
  if (digitos.startsWith('55') && digitos.length === 13) {
    return `(${digitos.slice(2, 4)}) ${digitos.slice(4, 9)}-${digitos.slice(9)}`
  }
  if (digitos.startsWith('55') && digitos.length === 12) {
    return `(${digitos.slice(2, 4)}) ${digitos.slice(4, 8)}-${digitos.slice(8)}`
  }
  return telefone
}

function BotoesContato({ telefone, nome }: { telefone: string; nome: string }) {
  const digitos = telefone.replace(/\D/g, '')
  return (
    <div className="flex flex-wrap gap-2">
      <a
        href={`https://wa.me/${digitos}`}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`WhatsApp de ${nome}`}
        className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium text-foreground"
      >
        WhatsApp
      </a>
      <a
        href={`tel:+${digitos}`}
        aria-label={`Ligar para ${nome}`}
        className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm font-medium text-foreground"
      >
        Ligar
      </a>
    </div>
  )
}

function Responsavel({ responsavel }: { responsavel: ResponsavelFichaDto }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-0 text-base font-medium text-foreground wrap-anywhere">{responsavel.nome}</span>
        <span className="text-sm text-muted-foreground">{ROTULOS_TIPO_RELACAO[responsavel.tipo]}</span>
        {responsavel.contatoPrincipal ? (
          <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">Contato principal</span>
        ) : null}
      </div>
      {responsavel.telefone ? (
        <>
          <span className="text-sm text-muted-foreground">{formatarTelefone(responsavel.telefone)}</span>
          <BotoesContato telefone={responsavel.telefone} nome={responsavel.nome} />
        </>
      ) : (
        <span className="text-sm text-muted-foreground">Sem telefone</span>
      )}
    </li>
  )
}

export default function TelaFicha({ espaco, pessoaId }: { espaco: EspacoUsuario; pessoaId: string }) {
  const { t } = useTermos(espaco)
  const { pode } = usePapel(espaco)
  const consulta = useQuery({
    queryKey: ['ficha', espaco.id, pessoaId],
    queryFn: ({ signal }) => carregarFichaApi(pessoaId, signal),
    retry: false,
  })
  const voltar = (
    <Link to="/clientes" className="inline-flex min-h-11 items-center text-sm text-primary underline">
      Voltar para {t('cliente', { plural: true })}
    </Link>
  )

  if (consulta.isPending) {
    return (
      <Card aria-busy="true" aria-label="Carregando a ficha">
        <CardContent className="flex flex-col gap-3 pt-6">
          <div className="h-7 w-48 max-w-full animate-pulse rounded bg-muted" />
          <div className="h-24 w-full animate-pulse rounded bg-muted" />
        </CardContent>
      </Card>
    )
  }

  if (consulta.isError) {
    const naoEncontrada = consulta.error instanceof ErroFicha && consulta.error.status === 404
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-base font-semibold wrap-anywhere">
              {naoEncontrada ? `${t('cliente', { maiuscula: true })} não encontrado neste espaço` : consulta.error.message}
            </p>
            {naoEncontrada ? null : (
              <div>
                <Button type="button" variant="outline" className="min-h-11" onClick={() => void consulta.refetch()}>
                  Tentar de novo
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
        {voltar}
      </div>
    )
  }

  const ficha = consulta.data
  const { pessoa, situacao } = ficha
  const idadeTexto = pessoa.idade === null ? null : pessoa.idade === 1 ? '1 ano' : `${pessoa.idade} anos`
  const situacaoTexto = situacao.ativo
    ? `Ativo desde ${mesAno(situacao.desde)}`
    : situacao.saiuEm
      ? `Inativo, saiu em ${mesAno(situacao.saiuEm)}`
      : 'Inativo'

  return (
    <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
      {voltar}
      <Card className="min-w-0">
        <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-2xl font-semibold wrap-anywhere">{pessoa.nome}</h1>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {[idadeTexto, situacaoTexto].filter(Boolean).join(' · ')}
            </p>
          </div>
          {ficha.vinculos.length > 0 ? (
            <ul aria-label={t('vinculo', { plural: true, maiuscula: true })} className="flex min-w-0 flex-wrap gap-1.5">
              {ficha.vinculos.map((vinculo) => (
                <li
                  key={vinculo.id}
                  className="inline-flex max-w-full items-center rounded-md bg-secondary px-2 py-1 text-sm text-secondary-foreground wrap-anywhere"
                >
                  {vinculo.grupoNome} ({vinculo.localNome})
                </li>
              ))}
            </ul>
          ) : null}
          {pessoa.telefone ? <BotoesContato telefone={pessoa.telefone} nome={pessoa.nome} /> : null}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardContent className="flex min-w-0 flex-col gap-1 pt-6">
          <h2 className="text-lg font-semibold">{t('contato_relacionado', { plural: true, maiuscula: true })}</h2>
          {ficha.responsaveis.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum {t('contato_relacionado')} cadastrado.</p>
          ) : (
            <ul className="flex min-w-0 flex-col divide-y divide-border">
              {ficha.responsaveis.map((responsavel) => (
                <Responsavel key={responsavel.pessoaId} responsavel={responsavel} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <SecaoDadosPessoais espaco={espaco} pessoaId={pessoaId} />
      <SecaoMatricula espaco={espaco} ficha={ficha} />
      {pode('dono') && (ficha.ultimoGrupoId !== null || (!ficha.situacao.ativo && ficha.situacao.saiuEm !== null)) ? (
        <SecaoPesquisaSaida key={`${espaco.id}:${pessoaId}:pesquisa-saida`} espaco={espaco} pessoaId={pessoaId} />
      ) : null}
      {espaco.blocosLigados?.includes('dinheiro') && pode('dono') ? (
        <SecaoPlano key={`${espaco.id}:${pessoaId}:plano`} espaco={espaco} ficha={ficha} />
      ) : null}
      <SecaoCamposExtras espaco={espaco} ficha={ficha} />
      <SecaoObservacoes espaco={espaco} pessoaId={pessoaId} />
      {espaco.blocosLigados?.includes('documentos') ? (
        <SecaoTermos
          key={`${espaco.id}:${pessoaId}:termos`}
          espaco={espaco}
          pessoaId={pessoaId}
          temResponsavel={ficha.responsaveis.length > 0}
        />
      ) : null}
      {espaco.blocosLigados?.includes('niveis') ? <SecaoNiveis key={`${espaco.id}:${pessoaId}`} espaco={espaco} pessoaId={pessoaId} /> : null}
      {espaco.blocosLigados?.includes('presenca') ? <SecaoFrequencia key={`${espaco.id}:${pessoaId}:freq`} espaco={espaco} pessoaId={pessoaId} /> : null}

      {ficha.secoes.map((secao) => (
        <CartaoHoje key={secao.id} cartao={secao} />
      ))}

      <Card className="min-w-0">
        <CardContent className="flex min-w-0 flex-col gap-1 pt-6">
          <h2 className="text-lg font-semibold">Linha do tempo</h2>
          {ficha.linhaDoTempo.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nada registrado ainda.</p>
          ) : (
            <ol aria-label="Linha do tempo" className="flex min-w-0 flex-col divide-y divide-border">
              {ficha.linhaDoTempo.map((item) => (
                <li key={item.id} className="flex min-w-0 flex-col gap-0.5 py-3">
                  <span className="text-sm text-foreground wrap-anywhere">{item.frase}</span>
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    {dataHora(item.ocorridoEm)}
                    {item.autor ? ` · ${item.autor}` : ''}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
