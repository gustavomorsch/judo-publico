import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import type { FuncaoTradutorTermos } from '@/lib/dicionario'
import type {
  FamiliaPendenteDto,
  LinkAceiteGeradoDto,
  RespostaPendentesDocumentosDto,
} from '@/lib/documentos'
import { flexaoGenero } from '@/lib/implantacao'
import type { EspacoUsuario } from './espacos-api'
import { gerarLinkAceiteApi, PainelLinkAceiteGerado } from './ficha-termos'
import { useTermos } from './use-termos'

interface ErroRespostaPendentes {
  error?: {
    message?: string
  }
}

async function carregarPendentesApi(signal?: AbortSignal): Promise<RespostaPendentesDocumentosDto> {
  const resposta = await fetch('/api/documentos/pendentes', {
    credentials: 'same-origin',
    signal,
  })
  if (!resposta.ok) {
    let mensagem = 'Não foi possível carregar as pendências de aceite.'
    try {
      const corpo = (await resposta.json()) as ErroRespostaPendentes
      if (corpo.error?.message) mensagem = corpo.error.message
    } catch {
      // Mantém a mensagem padrão.
    }
    throw new Error(mensagem)
  }
  return (await resposta.json()) as RespostaPendentesDocumentosDto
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

type EstadoEnvioFamilia =
  | { tipo: 'ocioso' }
  | { tipo: 'gerando' }
  | { tipo: 'pronto'; link: LinkAceiteGeradoDto }
  | { tipo: 'erro'; mensagem: string }

function CartaoFamiliaPendente({
  familia,
  estado,
  aoEnviar,
  t,
}: {
  familia: FamiliaPendenteDto
  estado: EstadoEnvioFamilia
  aoEnviar: (familia: FamiliaPendenteDto) => void
  t: FuncaoTradutorTermos
}) {
  const { responsavel, criancas } = familia
  const contatoRelacionado = t('contato_relacionado')
  const artigoContato = flexaoGenero(t, 'contato_relacionado', 'um', 'uma')
  const cadastradoContato = flexaoGenero(t, 'contato_relacionado', 'cadastrado', 'cadastrada')

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-base font-semibold text-foreground wrap-anywhere">
            {responsavel ? responsavel.nome : `Sem ${contatoRelacionado} ${cadastradoContato}`}
          </h2>
          {responsavel ? (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {responsavel.telefone ? formatarTelefone(responsavel.telefone) : 'Sem telefone cadastrado'}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground wrap-anywhere">
              Cadastre {artigoContato} {contatoRelacionado} na ficha para enviar o link de aceite.
            </p>
          )}
        </div>

        <ul aria-label="Pendentes da família" className="flex min-w-0 flex-wrap gap-2">
          {criancas.map((crianca) => (
            <li key={crianca.id} className="min-w-0 max-w-full">
              <Link
                to="/clientes/$id"
                params={{ id: crianca.id }}
                className="inline-flex min-h-11 max-w-full items-center rounded-md border border-border px-3 py-1.5 text-sm font-medium text-primary underline underline-offset-4 wrap-anywhere"
              >
                {crianca.nome}
              </Link>
            </li>
          ))}
        </ul>

        {responsavel ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div>
              <Button
                type="button"
                className="min-h-11"
                disabled={estado.tipo === 'gerando'}
                aria-label={`Enviar link para ${responsavel.nome}`}
                onClick={() => aoEnviar(familia)}
              >
                {estado.tipo === 'gerando' ? 'Gerando link...' : 'Enviar link'}
              </Button>
            </div>
            {estado.tipo === 'erro' ? (
              <p role="alert" className="text-sm text-destructive wrap-anywhere">
                {estado.mensagem}
              </p>
            ) : null}
            {estado.tipo === 'pronto' ? <PainelLinkAceiteGerado link={estado.link} /> : null}
          </div>
        ) : criancas[0] ? (
          <div>
            <Link
              to="/clientes/$id"
              params={{ id: criancas[0].id }}
              className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4"
            >
              Abrir ficha
            </Link>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

export default function TelaTermosPendentes({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)
  const [estados, setEstados] = useState<Record<string, EstadoEnvioFamilia>>({})
  const emAndamentoRef = useRef<Set<string>>(new Set())

  const consulta = useQuery({
    queryKey: ['documentos-pendentes', espaco.id],
    queryFn: ({ signal }) => carregarPendentesApi(signal),
    retry: false,
  })

  async function enviarParaFamilia(familia: FamiliaPendenteDto) {
    if (!familia.responsavel || !familia.criancas[0]) return
    if (emAndamentoRef.current.has(familia.id)) return
    emAndamentoRef.current.add(familia.id)
    setEstados((atual) => ({ ...atual, [familia.id]: { tipo: 'gerando' } }))

    try {
      const link = await gerarLinkAceiteApi({
        criancaId: familia.criancas[0].id,
        responsavelId: familia.responsavel.id,
        escopo: 'familia',
      })
      setEstados((atual) => ({ ...atual, [familia.id]: { tipo: 'pronto', link } }))
    } catch (erro) {
      setEstados((atual) => ({
        ...atual,
        [familia.id]: {
          tipo: 'erro',
          mensagem:
            erro instanceof Error
              ? erro.message
              : 'Não foi possível gerar o link de aceite.',
        },
      }))
    } finally {
      emAndamentoRef.current.delete(familia.id)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4 wrap-anywhere">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold">Termos pendentes</h1>
        <p className="text-sm text-muted-foreground">
          Uma linha por família com consentimento pendente. Uma família com mais de um dependente recebe um link só.
        </p>
        <div>
          <Link
            to="/configuracoes/termos"
            className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
          >
            Ver texto dos termos
          </Link>
        </div>
      </div>

      {consulta.isPending ? (
        <Card aria-busy="true" aria-label="Carregando pendências de aceite">
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="h-6 w-48 max-w-full animate-pulse rounded bg-muted" />
            <div className="h-24 w-full animate-pulse rounded bg-muted" />
          </CardContent>
        </Card>
      ) : consulta.isError ? (
        <Card>
          <CardContent role="alert" className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-sm text-destructive wrap-anywhere">
              {consulta.error instanceof Error
                ? consulta.error.message
                : 'Não foi possível carregar as pendências de aceite.'}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => void consulta.refetch()}
              >
                Tentar de novo
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : consulta.data.familias.length === 0 ? (
        <Card>
          <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
            <p className="text-base font-semibold">Nenhuma pendência de aceite</p>
            <p className="text-sm text-muted-foreground">
              Todos os {t('cliente', { plural: true })} ativos estão com os termos obrigatórios aceitos.
            </p>
            <div>
              <Link
                to="/hoje"
                className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
              >
                Voltar para Hoje
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {consulta.data.totalFamilias.toLocaleString('pt-BR')}{' '}
            {consulta.data.totalFamilias === 1 ? 'família' : 'famílias'} (
            {consulta.data.totalPessoas.toLocaleString('pt-BR')}{' '}
            {t('cliente', { plural: consulta.data.totalPessoas !== 1 })})
          </p>
          <ul aria-label="Famílias com pendência" className="flex min-w-0 flex-col gap-3">
            {consulta.data.familias.map((familia) => (
              <li key={familia.id} className="min-w-0">
                <CartaoFamiliaPendente
                  familia={familia}
                  estado={estados[familia.id] ?? { tipo: 'ocioso' }}
                  aoEnviar={(item) => void enviarParaFamilia(item)}
                  t={t}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
