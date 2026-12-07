import { Hono } from 'hono'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { BLOCOS, GENEROS_TERMO, TERMOS_CHAVE, type TrocasDicionarioEspaco } from '../../pacotes/tipos.ts'

import { TIPO_EVENTO_APP_INSTALADO } from '../../lib/implantacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { LIMITE_TAMANHO_TERMO, sanitizarTrocasDicionario } from './dicionario.ts'
import { registrarEventoIdempotente } from './eventos.ts'
import { exigirPapel } from './papeis.ts'
import { listarAcessosSuporteNoBanco } from './suporte.ts'

const esquemaTextoTermo = z
  .string()
  .min(1, 'Informe o termo.')
  .max(LIMITE_TAMANHO_TERMO, `Use no máximo ${LIMITE_TAMANHO_TERMO} caracteres.`)
  .refine((valor) => valor.trim() === valor, 'Remova espaços sobrando no início ou no fim.')

const esquemaAlteracaoDicionario = z.union([
  z.object({ restaurar: z.literal(true) }).strict(),
  z.object({
    singular: esquemaTextoTermo,
    plural: esquemaTextoTermo,
    genero: z.enum(GENEROS_TERMO),
  }).strict(),
])

export function criarRotasNucleo(dependencias: {
  extrairCodigoErroBanco: (erro: unknown) => string
  executarTransacao: <T>(env: Bindings | undefined, contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => Promise<T>
  executarTransacaoLeitura?: <T>(env: Bindings | undefined, contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => Promise<T>
}) {
  const esquemaBloco = z.enum(BLOCOS)
  const esquemaChaveTermo = z.enum(TERMOS_CHAVE)
  const esquemaAlteracao = z.object({ ligado: z.boolean() }).strict()
  const rotas = new Hono<{ Bindings: Bindings; Variables: { contexto: ContextoSessao } }>()
  // Bloco: núcleo. Papel mínimo: rahz, revalidado de novo pela função SQL.
  rotas.patch('/blocos/:bloco', exigirPapel('rahz'), async (c) => {
    const bloco = esquemaBloco.safeParse(c.req.param('bloco'))
    const corpo = esquemaAlteracao.safeParse(await c.req.json().catch(() => null))
    if (!bloco.success || !corpo.success || (bloco.data === 'nucleo' && !corpo.data.ligado)) {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Informe um bloco válido. O núcleo deve permanecer ligado.' } }, 400)
    }
    const contexto = c.get('contexto')
    try {
      const resultado = await dependencias.executarTransacao(c.env, contexto, (tx) => tx.execute<{ blocos: string[] }>(
        sql`select privado.alterar_bloco(${bloco.data}, ${corpo.data.ligado}) as blocos`,
      ))
      return c.json({ blocosLigados: resultado.rows[0]!.blocos })
    } catch (erro) {
      if (dependencias.extrairCodigoErroBanco(erro) === '42501') return c.json({ error: { code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } }, 403)
      throw erro
    }
  })

  // Bloco: núcleo. Papel mínimo: dono (dono e rahz), revalidado de novo pela função SQL.
  rotas.patch('/dicionario/:chave', exigirPapel('dono'), async (c) => {
    const chave = esquemaChaveTermo.safeParse(c.req.param('chave'))
    const corpo = esquemaAlteracaoDicionario.safeParse(await c.req.json().catch(() => null))
    if (!chave.success || !corpo.success) {
      return c.json(
        { error: { code: 'VALIDATION_FAILED', message: 'Informe um termo válido com singular, plural (1 a 40 caracteres, sem espaços nas pontas) e gênero.' } },
        400,
      )
    }
    const contexto = c.get('contexto')
    const dados = corpo.data
    try {
      const resultado = await dependencias.executarTransacao(c.env, contexto, (tx) =>
        'restaurar' in dados
          ? tx.execute<{ dicionario: TrocasDicionarioEspaco }>(
              sql`select privado.alterar_dicionario(${chave.data}, null, null, null) as dicionario`,
            )
          : tx.execute<{ dicionario: TrocasDicionarioEspaco }>(
              sql`select privado.alterar_dicionario(${chave.data}, ${dados.singular}, ${dados.plural}, ${dados.genero}) as dicionario`,
            ),
      )
      return c.json({ dicionario: sanitizarTrocasDicionario(resultado.rows[0]?.dicionario) })
    } catch (erro) {
      const codigo = dependencias.extrairCodigoErroBanco(erro)
      if (codigo === '42501') {
        return c.json({ error: { code: 'FORBIDDEN', message: 'Você não tem permissão para esta ação.' } }, 403)
      }
      if (codigo === '22023' || codigo === '23514') {
        return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Definição de termo inválida.' } }, 400)
      }
      throw erro
    }
  })

  // Bloco: núcleo. Papel mínimo: equipe (qualquer membro que abra o app instalado no celular).
  rotas.post('/app-instalado', exigirPapel('equipe'), async (c) => {
    const contexto = c.get('contexto')
    const { inserido } = await dependencias.executarTransacao(c.env, contexto, (tx) =>
      registrarEventoIdempotente(tx, contexto, {
        tipo: TIPO_EVENTO_APP_INSTALADO,
        pessoaId: null,
        alvoTipo: 'usuario',
        alvoId: contexto.usuarioId,
        dados: { modo: 'standalone' },
      }),
    )
    return c.json({ registrado: inserido }, 200)
  })

  // Bloco: núcleo. Papel mínimo: dono (dono e rahz). Leitura sob RLS em public.acessos_suporte.
  rotas.get('/acessos-suporte', exigirPapel('dono'), async (c) => {
    const contexto = c.get('contexto')
    const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao
    const resultado = await executarLeitura(c.env, contexto, (tx) =>
      listarAcessosSuporteNoBanco(tx, contexto.espacoId),
    )
    return c.json(resultado, 200)
  })
  return rotas
}
