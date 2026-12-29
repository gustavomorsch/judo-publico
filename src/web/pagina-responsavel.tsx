import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { criarTradutorDoEspaco, resolverDicionario } from '@/lib/dicionario'
import { formatarFrequenciaNoMes, formatarVazioFrequenciaMes } from '@/lib/frequencia'
import { ROTULOS_DIA_SEMANA } from '@/lib/grupos'
import { FRASES_CANCELAMENTO, type ConteudoPaginaResponsavelDto } from '@/lib/pagina-responsavel'
import { ROTULOS_TIPO_PREFERENCIA_ENVIO, type PreferenciaEnvioDto } from '@/lib/preferencias-envio'

function dia(iso: string) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })
}

function Preferencia({ token, inicial, aoLinkInvalido }: {
  token: string
  inicial: PreferenciaEnvioDto
  aoLinkInvalido: () => void
}) {
  const [preferencia, setPreferencia] = useState(inicial)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState(false)
  const [salva, setSalva] = useState(false)
  const emAndamento = useRef(false)
  async function mudar(recebe: boolean) {
    if (emAndamento.current) return
    emAndamento.current = true
    setSalvando(true)
    setErro(false)
    setSalva(false)
    try {
      const resposta = await fetch('/api/publico/responsavel/preferencias', {
        method: 'POST', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, tipo: preferencia.tipo, recebe }),
      })
      if (resposta.status === 404) return aoLinkInvalido()
      if (!resposta.ok) { setErro(true); return }
      const dados = await resposta.json() as { preferencia: PreferenciaEnvioDto }
      setPreferencia(dados.preferencia)
      setSalva(true)
    } catch { setErro(true) }
    finally { setSalvando(false); emAndamento.current = false }
  }
  return <li className="flex min-w-0 flex-col gap-1">
    <label className="flex min-h-11 cursor-pointer items-center gap-3 wrap-anywhere">
      <input type="checkbox" checked={preferencia.recebe} disabled={salvando}
        aria-invalid={erro || undefined}
        aria-describedby={erro ? `erro-${preferencia.tipo}` : undefined}
        className="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
        onChange={(event) => void mudar(event.target.checked)} />
      {ROTULOS_TIPO_PREFERENCIA_ENVIO[preferencia.tipo]}
    </label>
    {salvando ? <p role="status" className="text-sm text-muted-foreground">Salvando...</p> : null}
    {salva ? <p role="status" className="text-sm text-muted-foreground">Preferência salva.</p> : null}
    {erro ? <div id={`erro-${preferencia.tipo}`} role="alert" className="text-sm text-destructive">
      <p>Não foi possível salvar. Sua preferência continua como antes.</p>
      <Button variant="outline" className="min-h-11" onClick={() => void mudar(!preferencia.recebe)}>Tentar de novo</Button>
    </div> : null}
  </li>
}

export function TelaPaginaResponsavel({ token, conteudo, aoLinkInvalido }: {
  token: string
  conteudo: ConteudoPaginaResponsavelDto
  aoLinkInvalido: () => void
}) {
  const t = useMemo(() => criarTradutorDoEspaco(conteudo), [conteudo])
  const dicionario = resolverDicionario(conteudo.pacoteId, conteudo.dicionario)
  const [logoFalhou, setLogoFalhou] = useState(false)
  const vinculoFeminino = dicionario.vinculo.genero === 'f'
  const vazio = `${vinculoFeminino ? 'Nenhuma' : 'Nenhum'} ${t('vinculo')} ${vinculoFeminino ? 'aberta vinculada' : 'aberto vinculado'} a você.`
  const espacoComArtigo = t('espaco', { artigo: true })
  return <div className="flex min-w-0 flex-col gap-5 wrap-anywhere">
    <header className="flex min-w-0 flex-col gap-3">
      <div aria-hidden="true" className="h-1.5 rounded-full bg-primary"
        style={conteudo.marca.corPrincipal ? { backgroundColor: conteudo.marca.corPrincipal } : undefined} />
      <div className="flex min-w-0 items-center gap-3">
        {conteudo.marca.logo && !logoFalhou ? <img src={conteudo.marca.logo} alt={`Marca de ${conteudo.escola}`}
          className="size-10 shrink-0 rounded-md object-contain" referrerPolicy="no-referrer" onError={() => setLogoFalhou(true)} /> : null}
        <p className="text-base font-semibold">{conteudo.escola}</p>
      </div>
      <h1 className="text-2xl font-semibold">Acompanhamento da família</h1>
    </header>
    {conteudo.criancas.length === 0 ? <Card><CardContent className="flex flex-col gap-2 pt-6">
      <p role="status">{vazio}</p>
      <p className="text-sm text-muted-foreground">Fale com {espacoComArtigo} se precisar conferir o cadastro.</p>
    </CardContent></Card> : conteudo.criancas.map((crianca) => <section key={crianca.id} aria-label={crianca.primeiroNome}>
      <Card className="min-w-0"><CardContent className="flex min-w-0 flex-col gap-4 pt-6">
        <h2 className="text-xl font-semibold">{crianca.primeiroNome}</h2>
        {crianca.grupos ? <div className="flex flex-col gap-2">
          <h3 className="font-semibold">{t('grupo', { plural: true, maiuscula: true })}</h3>
          <p className="text-sm text-muted-foreground">Horários habituais da semana</p>
          {crianca.grupos.length === 0 ? <p>Sem horários habituais.</p> : crianca.grupos.map((grupo) => <div key={grupo.id} className="flex flex-col gap-1 text-sm">
            <p className="font-medium">{grupo.nome}</p><p>{grupo.local}</p>
            {grupo.horarios.map((horario) => <p key={horario.diaSemana}>{ROTULOS_DIA_SEMANA[horario.diaSemana]}, {horario.horaInicio.slice(0, 5)} ({horario.duracaoMin} min)</p>)}
          </div>)}
        </div> : null}
        {crianca.compromissos ? <div className="flex flex-col gap-2">
          <h3 className="font-semibold">{t('compromisso', { plural: true, maiuscula: true })}: próximos 7 dias</h3>
          <p className="text-sm text-muted-foreground">{dia(conteudo.hoje)} a {dia(conteudo.proximosFim)}</p>
          {crianca.compromissos.length === 0 ? <p>Sem programação nos próximos 7 dias.</p> : <ul className="flex flex-col gap-3">
            {crianca.compromissos.map((item) => <li key={item.id} className="rounded-md bg-muted p-3 text-sm">
              <p>{dia(item.dia)}, {item.grupo}</p>
              <p className={item.motivoCancelamento ? 'font-semibold text-warning' : 'font-medium'}>
                {item.motivoCancelamento ? FRASES_CANCELAMENTO[item.motivoCancelamento].replace('Cancelada:', dicionario.compromisso.genero === 'f' ? 'Cancelada:' : 'Cancelado:') : item.horaInicio?.slice(0, 5)}
              </p><p>{item.local}</p>
            </li>)}
          </ul>}
        </div> : null}
        {crianca.nivel !== undefined ? <div className="flex flex-col gap-1">
          <h3 className="font-semibold">{t('nivel', { maiuscula: true })} atual</h3>
          {crianca.nivel ? <><p>{crianca.nivel.nome}</p><p className="text-sm text-muted-foreground">
            Desde {dia(crianca.nivel.concedidaEm)}, {crianca.nivel.meses === 1 ? '1 mês' : `${crianca.nivel.meses} meses`} nesse período.
          </p></> : <p>Ainda sem registro de {t('nivel')}.</p>}
        </div> : null}
        {crianca.frequencia ? <div className="flex flex-col gap-1">
          <h3 className="font-semibold">Frequência do mês</h3>
          <p>{formatarFrequenciaNoMes(crianca.frequencia) ?? formatarVazioFrequenciaMes(t, dicionario.compromisso.genero)}</p>
        </div> : null}
      </CardContent></Card>
    </section>)}
    {conteudo.preferencias ? <section aria-label="Mensagens"><Card><CardContent className="flex flex-col gap-3 pt-6">
      <h2 className="text-xl font-semibold">Mensagens</h2>
      <p className="text-sm text-muted-foreground">Escolha quais mensagens automáticas quer receber. Você pode voltar a receber a qualquer momento.</p>
      <ul className="flex min-w-0 flex-col gap-2">{conteudo.preferencias.map((preferencia) =>
        <Preferencia key={preferencia.tipo} token={token} inicial={preferencia} aoLinkInvalido={aoLinkInvalido} />)}</ul>
    </CardContent></Card></section> : null}
    {conteudo.whatsapp ? <a href={conteudo.whatsapp} target="_blank" rel="noreferrer"
      className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      Falar com {espacoComArtigo}
    </a> : null}
  </div>
}

export default TelaPaginaResponsavel
