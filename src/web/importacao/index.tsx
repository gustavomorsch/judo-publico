import { GravacaoImportacao } from './gravacao'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { analisarImportacao, CAMPOS_IMPORTACAO, LIMITE_CONSULTA_IMPORTACAO, type DecisaoImportacao, type LinhaImportacao, type ReferenciasImportacao } from '@/lib/importacao'
import type { EspacoUsuario } from '../espacos-api'
import { useTermos } from '../use-termos'
import { normalizarTelefoneE164 } from '@/lib/telefone'
import { lerArquivoImportacao, mapearLinhas, sugerirMapeamento, type MapeamentoImportacao, type PlanilhaLida } from './leitor'

const campoClasse = 'w-full min-w-0 rounded-md border border-input bg-background p-2 text-foreground'
const rotulosBase = { nome: 'Nome', dataNascimento: 'Data de nascimento', responsavel: 'Nome do responsável', relacao: 'Relação', telefone: 'Telefone', email: 'E-mail', veioDe: 'Veio de' }
const inicialMaiuscula = (valor: string) => valor.charAt(0).toLocaleUpperCase('pt-BR') + valor.slice(1)

async function consultarLinhas(linhas: LinhaImportacao[], signal?: AbortSignal) {
  const encontrados = new Map<string, ReferenciasImportacao['existentes'][number]>()
  for (let i = 0; i < linhas.length; i += LIMITE_CONSULTA_IMPORTACAO) {
    const resposta = await fetch('/api/importacoes/previa', { method: 'POST', credentials: 'same-origin', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ linhas: linhas.slice(i, i + LIMITE_CONSULTA_IMPORTACAO) }) })
    if (!resposta.ok) throw new Error('Falha na conferência')
    const dados = await resposta.json() as { existentes: ReferenciasImportacao['existentes'] }
    dados.existentes.forEach((p) => encontrados.set(p.id, p))
  }
  return [...encontrados.values()]
}

export function PreviaImportacao({ iniciais, referencias, consultar, espaco, arquivo = 'importacao', aoIniciar }: { iniciais: LinhaImportacao[]; referencias: ReferenciasImportacao; consultar?: typeof consultarLinhas; espaco?: EspacoUsuario; arquivo?: string; aoIniciar?: (iniciada: boolean) => void }) {
  const { t, dicionario } = useTermos(espaco)
  const rotulos = { ...rotulosBase, grupo: inicialMaiuscula(t('grupo')), nivel: inicialMaiuscula(t('nivel')) }
  const inexistente = (campo: 'grupo' | 'nivel') => `${rotulos[campo]} ${dicionario[campo].genero === 'f' ? 'não encontrada' : 'não encontrado'}`
  const [linhas, setLinhas] = useState(iniciais)
  const [contatos, setContatos] = useState(referencias.existentes)
  const [pendentes, setPendentes] = useState<Record<string, boolean>>({})
  const [conferindo, setConferindo] = useState(false)
  const [erroCorrecao, setErroCorrecao] = useState(false)
  const [decisoes, setDecisoes] = useState<Record<string, DecisaoImportacao>>({})
  const [gravando, setGravando] = useState(false)
  const [pagina, setPagina] = useState(0)
  const analisadas = useMemo(() => analisarImportacao(linhas, { ...referencias, existentes: contatos }, decisoes), [linhas, referencias, contatos, decisoes])
  async function conferirCorrecoes() {
    if (!consultar) return
    setConferindo(true); setErroCorrecao(false)
    try {
      setContatos(await consultar(linhas))
      setPendentes({})
    } catch { setErroCorrecao(true) }
    finally { setConferindo(false) }
  }
  function decidir(id: string, mudanca: DecisaoImportacao) {
    setDecisoes((atuais) => ({ ...atuais, [id]: { ...atuais[id], ...mudanca } }))
  }
  function corrigir(id: string, campo: keyof LinhaImportacao, valor: string) {
    if (consultar) setPendentes((atuais) => ({ ...atuais, [id]: true }))
    setLinhas((atuais) => atuais.map((l) => l.id === id ? { ...l, [campo]: valor } : l))
    // Uma correção invalida decisões anteriores, inclusive vínculos nas outras linhas.
    setDecisoes((atuais) => Object.fromEntries(Object.entries(atuais).map(([chave, d]) => [chave, chave === id ? { descartada: d.descartada } : { ...d, mesmoResponsavel: d.mesmoResponsavel === id ? undefined : d.mesmoResponsavel }])))
  }
  if (!linhas.length) return <p>Nenhuma linha. Escolha outro arquivo.</p>
  const inicio = pagina * 50
  return <section className="min-w-0 space-y-4" aria-label="Prévia da importação">
    <h2 className="text-lg font-semibold">{linhas.length.toLocaleString('pt-BR')} {linhas.length === 1 ? 'linha' : 'linhas'}</h2>
    <p role="status">{analisadas.filter((r) => r.bloqueada || pendentes[r.linha.id]).length.toLocaleString('pt-BR')} com pendências. {gravando ? 'Importação iniciada. A edição está bloqueada.' : 'Nada foi gravado.'}</p>
    {consultar && Object.keys(pendentes).length > 0 && <Button disabled={conferindo} onClick={() => void conferirCorrecoes()}>{conferindo ? 'Conferindo correções...' : 'Conferir correções'}</Button>}
    {erroCorrecao && <p role="alert">Não foi possível conferir as correções. Tente de novo, seus dados continuam aqui.</p>}
    <GravacaoImportacao linhas={linhas} decisoes={decisoes} bloqueada={analisadas.some((r) => r.bloqueada) || Object.keys(pendentes).length > 0 || conferindo} arquivo={arquivo} espaco={espaco} aoIniciar={(iniciada) => { setGravando(iniciada); aoIniciar?.(iniciada) }} />
    <fieldset disabled={gravando} className="min-w-0 space-y-4">
    {analisadas.slice(inicio, inicio + 50).map(({ linha, decisao, problemas, bloqueada, existentes }) => <Card key={linha.id}>
      <CardContent className="min-w-0 space-y-3 p-4">
        <article aria-label={`Linha ${linha.id}`} className="min-w-0 space-y-3 break-words">
          <h3 className="font-semibold">Linha {linha.id}: {linha.nome || 'Nome não informado'}</h3>
          <p>{decisao.descartada ? 'Descartada' : bloqueada || pendentes[linha.id] ? 'Bloqueada' : 'Conferida'}</p>
          {pendentes[linha.id] && <p>Confira as correções antes de continuar.</p>}
          {!decisao.descartada && <>
            <ul className="space-y-2 text-destructive">
              {problemas.filter((p) => p !== 'ja_cadastrado').map((problema) => <li key={problema}>{({ cadastro_conflitante: 'Escolhas conflitantes para o mesmo responsável. Escolha Criar novo em todas as linhas ou ligue todas ao mesmo cadastro.', sem_telefone: 'Sem telefone do responsável', telefone_invalido: 'Telefone inválido', mesmo_responsavel: 'Mesmo responsável?', grupo_nao_encontrado: `${inexistente('grupo')}: ${linha.grupo || 'Não informado'}`, nivel_nao_encontrado: `${inexistente('nivel')}: ${linha.nivel}`, data_invalida: 'Data inválida', nome_invalido: 'Informe um nome de até 200 caracteres', responsavel_invalido: 'Informe o responsável com até 200 caracteres', email_invalido: 'E-mail inválido', origem_invalida: 'Veio de aceita até 80 caracteres', relacao_invalida: 'Relação inválida. Use mae, pai, responsavel_legal, avo_f, avo_m ou outro'  } as Record<string, string>)[problema]}</li>)}
            </ul>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              {CAMPOS_IMPORTACAO.map((campo) => <label key={campo} className="block min-w-0 text-sm">{rotulos[campo]}
                <input className={campoClasse} disabled={conferindo} maxLength={1000} value={linha[campo]} onChange={(e) => corrigir(linha.id, campo, e.target.value)} />
              </label>)}
            </div>
            {problemas.includes('mesmo_responsavel') && <div className="space-y-2">
              <label className="block">Decidir responsável
                <select className={campoClasse} value={decisao.mesmoResponsavel ?? ''} onChange={(e) => decidir(linha.id, { mesmoResponsavel: e.target.value })}>
                  <option value="">Escolha uma decisão</option><option value="separado">São responsáveis diferentes</option>
                  {analisadas.filter((r) => r.linha.id !== linha.id && !r.decisao.descartada && normalizarTelefoneE164(r.linha.telefone) === normalizarTelefoneE164(linha.telefone)).map((r) => <option key={r.linha.id} value={r.linha.id}>Mesmo responsável da linha {r.linha.id}: {r.linha.nome}</option>)}
                </select>
              </label>
            </div>}
            {(problemas.includes('ja_cadastrado') || problemas.includes('cadastro_conflitante')) && <div className="space-y-2">{existentes.map((p) => <div key={p.id}><p>Já cadastrado: {p.nome}</p><Button variant="outline" onClick={() => decidir(linha.id, { cadastro: p.id })}>Ligar a este cadastro</Button></div>)}<Button variant="outline" onClick={() => decidir(linha.id, { cadastro: 'novo' })}>Criar novo</Button></div>}
            {problemas.includes('grupo_nao_encontrado') && <label className="block">Escolher {t('grupo')}<select className={campoClasse} value={decisao.grupoId ?? ''} onChange={(e) => decidir(linha.id, { grupoId: e.target.value })}><option value="">Selecione</option>{referencias.grupos.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}</select></label>}
            {problemas.includes('nivel_nao_encontrado') && <label className="block">Escolher {t('nivel')}<select className={campoClasse} value={decisao.nivelId ?? ''} onChange={(e) => decidir(linha.id, { nivelId: e.target.value })}><option value="">Selecione</option>{referencias.niveis.map((n) => <option key={n.id} value={n.id}>{n.nome}</option>)}</select></label>}
            {decisao.cadastro && <p>Decisão: {decisao.cadastro === 'novo' ? 'Criar novo' : 'Ligar ao cadastro escolhido'}</p>}
            {decisao.mesmoResponsavel && <p>Decisão de responsável registrada nesta prévia.</p>}
          </>}
          <Button variant="outline" onClick={() => decidir(linha.id, { descartada: !decisao.descartada })}>{decisao.descartada ? 'Restaurar linha' : 'Descartar linha'}</Button>
        </article>
      </CardContent>
    </Card>)}
    <nav aria-label="Páginas da prévia" className="flex flex-wrap items-center gap-2">
      <Button variant="outline" disabled={pagina === 0} onClick={() => setPagina(pagina - 1)}>Linhas anteriores</Button>
      <p>Linhas {inicio + 1} a {Math.min(inicio + 50, linhas.length)}</p>
      <Button variant="outline" disabled={inicio + 50 >= linhas.length} onClick={() => setPagina(pagina + 1)}>Próximas linhas</Button>
    </nav>
    </fieldset>
  </section>
}

export default function TelaImportacao({ espaco }: { espaco: EspacoUsuario }) {
  const { t } = useTermos(espaco)
  const rotulos = { ...rotulosBase, grupo: inicialMaiuscula(t('grupo')), nivel: inicialMaiuscula(t('nivel')) }
  const [importacaoIniciada, setImportacaoIniciada] = useState(false)
  const [arquivoNome, setArquivoNome] = useState('importacao')
  const [planilha, setPlanilha] = useState<PlanilhaLida | null>(null)
  const [mapa, setMapa] = useState<MapeamentoImportacao>({})
  const [previa, setPrevia] = useState<{ linhas: LinhaImportacao[]; referencias: ReferenciasImportacao } | null>(null)
  const [ocupada, setOcupada] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const versao = useRef(0)
  const controlador = useRef<AbortController | null>(null)
  useEffect(() => {
    const atual = new AbortController()
    controlador.current = atual
    return () => { atual.abort() }
  }, [espaco.id])
  const consulta = useQuery({
    queryKey: ['importacao', espaco.id, 'referencias'],
    queryFn: async ({ signal }) => {
      const resposta = await fetch('/api/importacoes/referencias', { credentials: 'same-origin', signal })
      if (!resposta.ok) throw new Error('Não foi possível carregar as referências.')
      return await resposta.json() as Omit<ReferenciasImportacao, 'existentes'>
    },
  })
  async function abrir(arquivo: File) {
    const atual = ++versao.current
    setOcupada(true); setErro(null); setPrevia(null); setPlanilha(null)
    try {
      const lida = await lerArquivoImportacao(arquivo)
      if (atual !== versao.current) return
      setArquivoNome(arquivo.name); setPlanilha(lida); setMapa(sugerirMapeamento(lida.cabecalhos))
    } catch { setErro('Arquivo inválido. Use CSV, XLSX ou vCard, até 5 MiB, 1.000 linhas e sem fórmulas.') }
    finally { if (atual === versao.current) setOcupada(false) }
  }
  async function conferir() {
    if (!planilha || !consulta.data) return
    setOcupada(true); setErro(null)
    try {
      const linhas = mapearLinhas(planilha, mapa)
      const existentes = await consultarLinhas(linhas, controlador.current?.signal)
      setPrevia({ linhas, referencias: { ...consulta.data, existentes } })
    } catch { setErro('Não foi possível conferir o arquivo. Confira os limites e tente de novo. Seus dados continuam aqui.') }
    finally { setOcupada(false) }
  }
  return <main className="mx-auto w-full min-w-0 max-w-3xl space-y-4 p-4">
    <h1 className="text-xl font-semibold">Importar {t('cliente', { plural: true })}</h1>
    <p>A prévia não grava cadastros. As correções e decisões são locais e serão perdidas ao sair ou trocar de espaço.</p>
    <a className="text-primary underline" href="/modelos/importacao.xlsx" download>Baixar planilha modelo</a>
    {consulta.isPending && <div aria-label="Carregando referências" className="h-32 animate-pulse rounded-md bg-muted" />}
    {consulta.isError && <div role="alert"><p>Não foi possível carregar as referências.</p><Button onClick={() => void consulta.refetch()}>Tentar de novo</Button></div>}
    {consulta.data && <>
      <label className="block">Arquivo CSV, XLSX ou vCard<input className={campoClasse} id="arquivo-importacao" type="file" accept=".csv,.xlsx,.vcf,.vcard" disabled={ocupada || importacaoIniciada} onChange={(e) => { const arquivo = e.target.files?.[0]; if (arquivo) void abrir(arquivo) }} /></label>
      {!planilha && !ocupada && <p>Escolha um arquivo para começar. Nada será gravado nesta etapa.</p>}
      {planilha && !previa && <section className="space-y-3" aria-label="Mapeamento de colunas"><h2>Confira as colunas</h2>{CAMPOS_IMPORTACAO.map((campo) => <label className="block" key={campo}>{rotulos[campo]}<select className={campoClasse} value={mapa[campo] ?? ''} disabled={ocupada} onChange={(e) => setMapa({ ...mapa, [campo]: e.target.value === '' ? undefined : Number(e.target.value) })}><option value="">Não informado</option>{planilha.cabecalhos.map((nome, i) => <option key={i} value={i}>{nome || `Coluna ${i + 1}`}</option>)}</select></label>)}<Button disabled={ocupada || mapa.nome === undefined} onClick={() => void conferir()}>Conferir prévia</Button></section>}
    </>}
    {ocupada && <div role="status" className="h-24 animate-pulse bg-muted">Conferindo arquivo...</div>}
    {erro && <div role="alert"><p>{erro}</p>{planilha && <Button disabled={ocupada} onClick={() => void conferir()}>Tentar de novo</Button>}</div>}
    {previa && <PreviaImportacao key={espaco.id + arquivoNome} aoIniciar={setImportacaoIniciada} arquivo={arquivoNome} espaco={espaco} iniciais={previa.linhas} referencias={previa.referencias} consultar={(linhas) => consultarLinhas(linhas, controlador.current?.signal)} />}
  </main>
}
