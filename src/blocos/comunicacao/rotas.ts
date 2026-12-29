import { Hono } from 'hono'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { esquemaRegrasMensagens } from '../../lib/regras-mensagens.ts'
import { lerRegrasMensagensNoBanco, salvarRegrasMensagensNoBanco, registrarEvento } from '../nucleo/index.ts'
import { exigirPapel } from '../nucleo/index.ts'
import { registrarRotasMensagens } from './rotas-mensagens.ts'
import { atualizarPreferenciaEnvio, listarPreferenciasEnvio } from './preferencias.ts'
import {
  listarModelosMensagem,
  restaurarModeloMensagem,
  salvarModeloMensagem,
} from './servico.ts'
import {
  esquemaAtualizarPreferenciaEnvio,
  esquemaSalvarModelo,
  type EntradaAtualizarPreferenciaEnvio,
  type EntradaSalvarModelo,
} from './validacao.ts'

export type VariaveisRotasComunicacao = {
  contexto: ContextoSessao
}

export type ExecutorTransacaoComunicacaoComEnv = <T>(
  env: Bindings | undefined,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

function registrarErroSemTexto(rota: string, erro: unknown, contexto: ContextoSessao): void {
  console.error(
    JSON.stringify({
      rota,
      codigo: extrairCodigoErroBanco(erro),
      espacoId: contexto.espacoId,
      usuarioId: contexto.usuarioId,
    }),
  )
}

export function criarRotasComunicacao(dependencias: {
  executarTransacao: ExecutorTransacaoComunicacaoComEnv
  executarTransacaoLeitura?: ExecutorTransacaoComunicacaoComEnv
  agora?: () => Date
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasComunicacao }>()
  const executarLeitura = dependencias.executarTransacaoLeitura ?? dependencias.executarTransacao

  // Papel mínimo: dono. Lista os modelos do pacote combinados com as personalizações do espaço ativo.
  rotas.get('/modelos', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)
    try {
      const resultado = await listarModelosMensagem(executar, contexto)
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json({ modelos: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/modelos', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar os modelos no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Salva o texto personalizado de um modelo do pacote no espaço ativo.
  rotas.put('/modelos/:chave', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const chave = c.req.param('chave')
    let corpoBruto: unknown
    try {
      corpoBruto = await c.req.json()
    } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    const corpoValidado = esquemaSalvarModelo.safeParse(corpoBruto)
    if (!corpoValidado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: corpoValidado.error.issues[0]?.message || 'Verifique os dados informados.',
          },
        },
        400,
      )
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const resultado = await salvarModeloMensagem(
        executar,
        contexto,
        chave,
        corpoValidado.data as EntradaSalvarModelo,
      )
      if (!resultado.ok) {
        return c.json(
          { error: { code: resultado.code, message: resultado.message, details: resultado.details } },
          resultado.status,
        )
      }
      return c.json({ modelo: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/modelos/:chave', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível salvar o modelo no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. Remove a personalização do espaço e restaura o texto do pacote.
  rotas.delete('/modelos/:chave', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const chave = c.req.param('chave')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const resultado = await restaurarModeloMensagem(executar, contexto, chave)
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json({ modelo: resultado.dados }, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/modelos/:chave', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível restaurar o modelo no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono. A gravação SQL também confere o dono do espaço ativo.
  rotas.get('/regras-envio', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    try {
      const regras = await executarLeitura(c.env, contexto, (tx) => lerRegrasMensagensNoBanco(tx, contexto.espacoId))
      if (!regras) return c.json({ error: { code: 'NOT_FOUND', message: 'Espaço não encontrado.' } }, 404)
      return c.json({ regras })
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/regras-envio', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível carregar as regras.' } }, 500)
    }
  })
  // Papel mínimo: dono, incluindo o caso Rahz, que não altera a preferência do dono.
  rotas.put('/regras-envio', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    if (contexto.papel !== 'dono') return c.json({ error: { code: 'FORBIDDEN', message: 'Só o dono altera as regras.' } }, 403)
    const validado = esquemaRegrasMensagens.safeParse(await c.req.json().catch(() => null))
    if (!validado.success) return c.json({ error: { code: 'VALIDATION_FAILED', message: validado.error.issues[0]?.code === 'unrecognized_keys' ? 'Informe somente os horários e o limite.' : validado.error.issues[0]?.message ?? 'Verifique os horários e o limite.' } }, 400)
    try {
      const regras = await dependencias.executarTransacao(c.env, contexto, async (tx) => {
        const salvas = await salvarRegrasMensagensNoBanco(tx, contexto, validado.data)
        await registrarEvento(tx, contexto, { tipo: 'comunicacao.regras_alteradas', alvoTipo: 'espaco', alvoId: contexto.espacoId, dados: validado.data })
        return salvas
      })
      return c.json({ regras })
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/regras-envio', erro, contexto)
      return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível salvar as regras.' } }, 500)
    }
  })

  // Papel mínimo: dono (dono e rahz leem; equipe recebe 403). Lista preferências de envio por tipo da pessoa.
  rotas.get('/pessoas/:pessoaId/preferencias', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const pessoaId = c.req.param('pessoaId')
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      executarLeitura(c.env, ctx, fn)
    try {
      const resultado = await listarPreferenciasEnvio(executar, contexto, pessoaId)
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/pessoas/:pessoaId/preferencias', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível carregar as preferências no momento.' } },
        500,
      )
    }
  })

  // Papel mínimo: dono (só o dono grava; equipe e rahz recebem 403). Muda um tipo de preferência da pessoa.
  rotas.put('/pessoas/:pessoaId/preferencias', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    if (contexto.papel !== 'dono') {
      return c.json(
        { error: { code: 'FORBIDDEN', message: 'Só o dono altera as preferências de envio.' } },
        403,
      )
    }
    const pessoaId = c.req.param('pessoaId')
    let corpoBruto: unknown
    try {
      corpoBruto = await c.req.json()
    } catch {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Formato JSON inválido.' } }, 400)
    }
    const corpoValidado = esquemaAtualizarPreferenciaEnvio.safeParse(corpoBruto)
    if (!corpoValidado.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: corpoValidado.error.issues[0]?.message || 'Verifique os dados informados.',
          },
        },
        400,
      )
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      dependencias.executarTransacao(c.env, ctx, fn)
    try {
      const resultado = await atualizarPreferenciaEnvio(
        executar,
        contexto,
        pessoaId,
        corpoValidado.data as EntradaAtualizarPreferenciaEnvio,
        { canal: 'dono', agora: dependencias.agora },
      )
      if (!resultado.ok) {
        return c.json({ error: { code: resultado.code, message: resultado.message } }, resultado.status)
      }
      return c.json(resultado.dados, 200)
    } catch (erro) {
      registrarErroSemTexto('/api/comunicacao/pessoas/:pessoaId/preferencias', erro, contexto)
      return c.json(
        { error: { code: 'INTERNAL', message: 'Não foi possível salvar a preferência no momento.' } },
        500,
      )
    }
  })

  registrarRotasMensagens(rotas, dependencias)

  return rotas
}
