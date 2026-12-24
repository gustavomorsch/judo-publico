import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  MENSAGEM_SEM_PENDENCIAS,
  formatarDataHoraDocumentos,
  type ConteudoAceiteLinkDto,
  type RespostaAceiteLinkDto,
  type TermoPendenteLinkDto,
} from '@/lib/documentos'

type EstadoTermo =
  | { tipo: 'pendente' }
  | { tipo: 'enviando' }
  | { tipo: 'aceito'; aceitoEm: string }
  | { tipo: 'erro'; mensagem: string }

function CartaoTermoPendente({
  token,
  criancaId,
  primeiroNome,
  pessoal = false,
  termo,
  estado,
  aoMudar,
  aoLinkInvalido,
}: {
  token: string
  criancaId: string
  primeiroNome: string
  pessoal?: boolean
  termo: TermoPendenteLinkDto
  estado: EstadoTermo
  aoMudar: (estado: EstadoTermo) => void
  aoLinkInvalido: () => void
}) {
  async function aceitar() {
    aoMudar({ tipo: 'enviando' })
    try {
      const resposta = await fetch('/api/publico/aceite', {
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, criancaId, termoVersaoId: termo.termoVersaoId }),
      })
      if (resposta.status === 404) return aoLinkInvalido()
      if (resposta.status === 429) {
        return aoMudar({ tipo: 'erro', mensagem: 'Muitas tentativas. Aguarde um minuto e toque de novo.' })
      }
      if (resposta.status === 409) {
        return aoMudar({ tipo: 'erro', mensagem: 'Este termo não está mais disponível. Recarregue a página.' })
      }
      if (!resposta.ok) {
        return aoMudar({ tipo: 'erro', mensagem: 'Não foi possível registrar o aceite agora. Tente de novo.' })
      }
      const corpo = (await resposta.json()) as RespostaAceiteLinkDto
      aoMudar({ tipo: 'aceito', aceitoEm: corpo.aceitoEm })
    } catch {
      aoMudar({ tipo: 'erro', mensagem: 'Sem conexão. Confira o sinal e toque de novo.' })
    }
  }

  return (
    <Card className="min-w-0 wrap-anywhere">
      <CardContent className="flex min-w-0 flex-col gap-3 pt-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-base font-semibold text-foreground">{termo.titulo}</h3>
          <p className="text-xs text-muted-foreground">Versão {termo.versao}{termo.obrigatorio === false ? ' · Opcional' : ''}</p>
        </div>
        <p className="whitespace-pre-line text-sm text-foreground">{termo.texto}</p>
        {termo.exigeConfirmacao ? (
          <p className="text-sm text-muted-foreground">Exige confirmação. O aceite ainda não está disponível neste link. Aguarde a confirmação adicional.</p>
        ) : estado.tipo === 'aceito' ? (
          <p role="status" className="text-sm font-medium text-primary">
            Aceite registrado em {formatarDataHoraDocumentos(estado.aceitoEm)}
          </p>
        ) : (
          <div className="flex min-w-0 flex-col gap-2">
            {estado.tipo === 'erro' ? (
              <p role="alert" className="text-sm text-destructive">
                {estado.mensagem}
              </p>
            ) : null}
            <div>
              <Button
                type="button"
                className="min-h-11"
                disabled={estado.tipo === 'enviando'}
                aria-label={`Li e aceito: ${termo.titulo}, ${pessoal ? 'para mim' : `por ${primeiroNome}`}`}
                onClick={() => void aceitar()}
              >
                {estado.tipo === 'enviando' ? 'Registrando...' : 'Li e aceito'}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// Página do link de aceite (DOC.2): a escola, o primeiro nome de cada criança e os termos pendentes de cada uma.
export function TelaAceiteLink({
  token,
  conteudo,
  aoLinkInvalido,
}: {
  token: string
  conteudo: ConteudoAceiteLinkDto
  aoLinkInvalido: () => void
}) {
  const [estados, setEstados] = useState<Record<string, EstadoTermo>>({})
  const chave = (criancaId: string, termoVersaoId: string) => `${criancaId}:${termoVersaoId}`
  const pessoais = conteudo.pessoal?.pendentes ?? []
  const total = pessoais.length + conteudo.criancas.reduce((soma, crianca) => soma + crianca.pendentes.length, 0)
  const aceitos = Object.values(estados).filter((estado) => estado.tipo === 'aceito').length

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
        <p className="text-sm font-medium text-muted-foreground">{conteudo.escola}</p>
        <h1 className="text-2xl font-semibold">Termos para aceitar</h1>
      </div>

      {pessoais.length > 0 && conteudo.pessoal ? <section aria-label="Para você" className="flex min-w-0 flex-col gap-3">
        <h2 className="text-lg font-semibold">Para você</h2>
        <p className="text-sm text-muted-foreground">Esta autorização é sua, para o seu contato. Aceitar é opcional e não interfere no consentimento da criança.</p>
        {pessoais.map((termo) => {
          const id = chave('pessoal', termo.termoVersaoId)
          return <CartaoTermoPendente key={id} token={token} criancaId={conteudo.pessoal!.referenciaCriancaId}
            primeiroNome="" pessoal termo={termo} estado={estados[id] ?? { tipo: 'pendente' }}
            aoMudar={(estado) => setEstados((atual) => ({ ...atual, [id]: estado }))} aoLinkInvalido={aoLinkInvalido} />
        })}
      </section> : null}

      {total === 0 ? (
        <Card className="min-w-0 wrap-anywhere">
          <CardContent className="pt-6">
            <p role="status" className="text-base font-semibold">
              {MENSAGEM_SEM_PENDENCIAS}
            </p>
          </CardContent>
        </Card>
      ) : (
        conteudo.criancas.map((crianca) => (
          <section key={crianca.id} aria-label={crianca.primeiroNome} className="flex min-w-0 flex-col gap-3">
            <h2 className="text-lg font-semibold wrap-anywhere">{crianca.primeiroNome}</h2>
            {crianca.pendentes.map((termo) => {
              const id = chave(crianca.id, termo.termoVersaoId)
              return (
                <CartaoTermoPendente
                  key={id}
                  token={token}
                  criancaId={crianca.id}
                  primeiroNome={crianca.primeiroNome}
                  termo={termo}
                  estado={estados[id] ?? { tipo: 'pendente' }}
                  aoMudar={(estado) => setEstados((atual) => ({ ...atual, [id]: estado }))}
                  aoLinkInvalido={aoLinkInvalido}
                />
              )
            })}
          </section>
        ))
      )}

      {total > 0 && aceitos === total ? (
        <p className="text-sm text-muted-foreground">Obrigado. Todos os termos deste link estão aceitos.</p>
      ) : null}
    </div>
  )
}
