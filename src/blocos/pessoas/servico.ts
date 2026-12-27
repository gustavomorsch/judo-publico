import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import {
  criarEsquemaCamposExtras,
  mesclarCamposExtras,
  type ResultadoCamposExtrasNormalizados,
} from '../../lib/campos-extras.ts'
import {
  obterCamposExtrasPessoaPacote,
  obterPacote,
  obterRegraContatoPacote,
  obterTiposOrganizacaoPacote,
  obterTiposRelacaoPacote,
  type Pacote,
  type TipoOrganizacao,
  type ValoresCamposExtras,
} from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, gerarId, papelAtendeMinimo, registrarEvento } from '../nucleo/index.ts'
import { organizacoes, pessoas, relacoes, type Organizacao, type Pessoa } from './esquema.ts'
import {
  CAMPOS_EVENTO_ORGANIZACAO,
  CAMPOS_EVENTO_PESSOA,
  TIPOS_EVENTO_ORGANIZACAO,
  TIPOS_EVENTO_PESSOA,
  TIPOS_EVENTO_RELACAO,
} from './eventos.ts'
import { diaNoFuso, MENSAGEM_TELEFONE_DEPENDENTE, validarContato } from './regras.ts'
import { mapearErroRelacaoBanco } from './relacoes.ts'
import { normalizarTelefoneE164 } from './telefone.ts'
import {
  esquemaAtualizarOrganizacao,
  esquemaAtualizarPessoa,
  esquemaCriarContatoOrganizacao,
  esquemaCriarOrganizacao,
  esquemaCriarPessoa,
  esquemaParametroIdOrganizacao,
  esquemaParametroIdPessoa,
  type DadosCriarPessoa,
  type EntradaAtualizarOrganizacao,
  type EntradaAtualizarPessoa,
  type EntradaCriarContatoOrganizacao,
  type EntradaCriarOrganizacao,
  type EntradaCriarPessoa,
} from './validacao.ts'

export type ExecutorTransacaoPessoas = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type FuncaoVincularPresencaCadastro = (
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  presencaId: string,
  pessoaId: string,
) => Promise<
  | { ok: true }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
    }
>

// Interessado que virou cadastro (VND.1). Com `pessoas` nulo, só trava e confere, antes de criar qualquer pessoa.
export type FuncaoLigarOportunidadeCadastro = (
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  oportunidadeId: string,
  pessoas: { pessoaId: string; responsavelId: string } | null,
) => ReturnType<FuncaoVincularPresencaCadastro>

export interface OpcoesServicoPessoas {
  pacoteId?: string
  fuso?: string
  agora?: () => Date
  aoVincularPresenca?: FuncaoVincularPresencaCadastro
  aoLigarOportunidade?: FuncaoLigarOportunidadeCadastro
}

export type ResultadoServicoPessoas<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

export type PessoaPublica = Omit<Pessoa, 'nomeBusca'>

export interface OrganizacaoResumo extends Omit<Organizacao, 'tipo'> {
  tipo: TipoOrganizacao
  totalContatos: number
}

export interface ContatoOrganizacao {
  id: string
  nome: string
  telefone: string | null
  email: string | null
  origem: string | null
  dataNascimento: string | null
  veioDe: string | null
}

export interface OrganizacaoDetalhe extends Omit<Organizacao, 'tipo'> {
  tipo: TipoOrganizacao
  contatos: ContatoOrganizacao[]
}

const COLUNAS_PESSOA = {
  id: pessoas.id,
  espacoId: pessoas.espacoId,
  organizacaoId: pessoas.organizacaoId,
  nome: pessoas.nome,
  email: pessoas.email,
  telefone: pessoas.telefone,
  origem: pessoas.origem,
  dataNascimento: pessoas.dataNascimento,
  veioDe: pessoas.veioDe,
  camposExtras: pessoas.camposExtras,
  criadoEm: pessoas.criadoEm,
  atualizadoEm: pessoas.atualizadoEm,
} as const

const COLUNAS_ORGANIZACAO = {
  id: organizacoes.id,
  espacoId: organizacoes.espacoId,
  nome: organizacoes.nome,
  tipo: organizacoes.tipo,
  observacao: organizacoes.observacao,
  criadoEm: organizacoes.criadoEm,
  atualizadoEm: organizacoes.atualizadoEm,
} as const

const LIMITE_PADRAO_LISTA = 50

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function extrairConstraintErroBanco(erro: unknown): string | undefined {
  if (!erro || typeof erro !== 'object') return undefined
  const atual = erro as { constraint?: unknown; cause?: unknown }
  if (typeof atual.constraint === 'string') return atual.constraint
  if (atual.cause && typeof atual.cause === 'object') {
    const causa = atual.cause as { constraint?: unknown }
    if (typeof causa.constraint === 'string') return causa.constraint
  }
  return undefined
}

export function mapearErroCheckBanco(erro: unknown): ResultadoServicoPessoas<never> | null {
  if (extrairCodigoErroBanco(erro) !== '23514') return null
  const constraint = extrairConstraintErroBanco(erro)
  if (constraint === 'pessoas_data_nascimento_valida') {
    const mensagem = 'A data de nascimento deve estar entre 01/01/1900 e hoje.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { dataNascimento: [mensagem] },
    }
  }
  if (constraint === 'pessoas_veio_de_tamanho') {
    const mensagem = 'O campo "Veio de" pode ter no máximo 80 caracteres.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { veioDe: [mensagem] },
    }
  }
  if (constraint === 'pessoas_campos_extras_objeto') {
    const mensagem = 'Os campos adicionais devem ser enviados como um objeto.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { camposExtras: [mensagem] },
    }
  }
  if (constraint === 'organizacoes_tipo_valido') {
    const mensagem = 'Selecione um tipo válido.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { tipo: [mensagem] },
    }
  }
  if (constraint === 'organizacoes_observacao_tamanho') {
    const mensagem = 'A observação pode ter no máximo 1000 caracteres.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { observacao: [mensagem] },
    }
  }
  return null
}

const MENSAGEM_CAMPOS_EXTRAS_SO_DONO = 'Apenas o dono pode preencher ou alterar informações adicionais.'

function validarEntradaCamposExtras(
  entrada: unknown,
  pacote: Pacote | undefined,
):
  | { ok: true; dados: ResultadoCamposExtrasNormalizados }
  | { ok: false; erro: ResultadoServicoPessoas<never> } {
  const definicoes = obterCamposExtrasPessoaPacote(pacote)
  const validado = criarEsquemaCamposExtras(definicoes).safeParse(entrada)
  if (!validado.success) {
    const detalhes = formatarErrosZod(validado.error.issues)
    return {
      ok: false,
      erro: {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: validado.error.issues[0]?.message || 'Verifique as informações adicionais.',
        details: detalhes,
      },
    }
  }
  return { ok: true, dados: validado.data }
}

export async function criarPessoaNaTransacao(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  dados: DadosCriarPessoa,
  opcoes?: OpcoesServicoPessoas,
): Promise<ResultadoServicoPessoas<PessoaPublica>> {
  const responsaveisEntrada = dados.responsaveis ?? []
  const responsaveisIds = responsaveisEntrada.map((item) => item.pessoaId)
  const agoraFn = opcoes?.agora ?? (() => new Date())

  let pacoteId = opcoes?.pacoteId
  let fuso = opcoes?.fuso

  // No caminho HTTP, pacoteId já vem em memória do contexto ativo (zero consulta extra).
  // Em chamadas diretas de serviço sem pacoteId, lê da tabela espacos na mesma transação.
  if (!pacoteId) {
    const [espaco] = await tx
      .select({ pacoteId: espacos.pacoteId, fuso: espacos.fuso })
      .from(espacos)
      .where(eq(espacos.id, contexto.espacoId))
      .limit(1)
    pacoteId = espaco?.pacoteId
    fuso = fuso ?? espaco?.fuso
  }

  const pacote = obterPacote(pacoteId)
  let camposExtrasGravados: ValoresCamposExtras = {}
  let chavesCamposExtrasCriadas: string[] = []
  if (dados.camposExtras !== undefined && Object.keys(dados.camposExtras).length > 0) {
    if (!papelAtendeMinimo(contexto.papel, 'dono')) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: MENSAGEM_CAMPOS_EXTRAS_SO_DONO,
      }
    }
    const validacaoExtras = validarEntradaCamposExtras(dados.camposExtras, pacote)
    if (!validacaoExtras.ok) return validacaoExtras.erro
    camposExtrasGravados = validacaoExtras.dados.valores
    chavesCamposExtrasCriadas = Object.keys(camposExtrasGravados).sort()
  }
  if (responsaveisEntrada.length > 0) {
    const tiposPermitidos = obterTiposRelacaoPacote(pacote)
    for (const item of responsaveisEntrada) {
      if (!tiposPermitidos.includes(item.tipo)) {
        const mensagem = 'Tipo de relação não permitido neste pacote.'
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: mensagem,
          details: { responsaveis: [mensagem] },
        }
      }
    }
  }

  if (dados.dataNascimento && fuso) {
    const hoje = diaNoFuso(agoraFn(), fuso)
    if (dados.dataNascimento > hoje) {
      const mensagem = 'A data de nascimento não pode ser futura.'
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { dataNascimento: [mensagem] },
      }
    }
  }

  const responsaveisBanco =
    responsaveisIds.length > 0
      ? await tx
          .select({ id: pessoas.id, telefone: pessoas.telefone })
          .from(pessoas)
          .where(and(eq(pessoas.espacoId, contexto.espacoId), inArray(pessoas.id, responsaveisIds)))
      : []

  if (responsaveisBanco.length !== responsaveisIds.length) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Responsável não encontrado neste espaço.',
    }
  }

  const telefonePorResponsavel = new Map(responsaveisBanco.map((r) => [r.id, r.telefone]))
  const relacoesParaValidar = responsaveisEntrada.map((item) => ({
    tipo: item.tipo,
    telefone: telefonePorResponsavel.get(item.pessoaId) ?? null,
  }))

  const resultadoContato = validarContato(
    { telefone: dados.telefone ?? null, email: dados.email ?? null },
    relacoesParaValidar,
    pacote,
  )
  if (!resultadoContato.ok) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: resultadoContato.mensagem,
      details: { contato: [resultadoContato.mensagem] },
    }
  }

  const novoId = gerarId()
  await tx
    .insert(pessoas)
    .values({
      id: novoId,
      espacoId: contexto.espacoId,
      organizacaoId: dados.organizacaoId ?? null,
      nome: dados.nome,
      email: dados.email ?? null,
      telefone: dados.telefone ?? null,
      origem: dados.origem ?? null,
      dataNascimento: dados.dataNascimento ?? null,
      veioDe: dados.veioDe ?? null,
      camposExtras: camposExtrasGravados,
    })
  // SELECT posterior ao INSERT: o tuple já tem xmin, permitindo somente à transação criadora
  // montar o cadastro rápido antes da matrícula. Após COMMIT, vale apenas a alocação.
  const [pessoa] = await tx.select(COLUNAS_PESSOA).from(pessoas)
    .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.id, novoId)))
  if (!pessoa) throw new Error('Cadastro não disponível na transação.')

  const camposAlteradosCriacao = CAMPOS_EVENTO_PESSOA.filter((campo) =>
    campo === 'camposExtras' ? chavesCamposExtrasCriadas.length > 0 : dados[campo] !== undefined,
  )
  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_PESSOA.criada,
    pessoaId: pessoa.id,
    alvoTipo: 'pessoa',
    alvoId: pessoa.id,
    dados: {
      camposAlterados: camposAlteradosCriacao,
      ...(chavesCamposExtrasCriadas.length > 0
        ? { chavesCamposExtras: chavesCamposExtrasCriadas }
        : {}),
    },
  })

  if (responsaveisEntrada.length > 0) {
    const relacoesCriadas = responsaveisEntrada.map((item) => ({
      id: gerarId(), espacoId: contexto.espacoId, pessoaId: pessoa.id,
      relacionadaId: item.pessoaId, tipo: item.tipo, financeiro: item.financeiro,
      contatoPrincipal: item.contatoPrincipal, podeBuscar: item.podeBuscar,
    }))
    await tx.insert(relacoes).values(relacoesCriadas)

    for (const relacao of relacoesCriadas) {
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_RELACAO.criada,
        pessoaId: relacao.pessoaId,
        alvoTipo: 'relacao',
        alvoId: relacao.id,
        dados: {
          relacionadaId: relacao.relacionadaId,
          tipo: relacao.tipo,
          financeiro: relacao.financeiro,
          contatoPrincipal: relacao.contatoPrincipal,
          podeBuscar: relacao.podeBuscar,
        },
      })
    }
  }

  return { ok: true, dados: pessoa }
}

export async function criar(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  entrada: EntradaCriarPessoa,
  opcoes?: OpcoesServicoPessoas,
): Promise<ResultadoServicoPessoas<PessoaPublica>> {
  const validado = esquemaCriarPessoa.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    return await executar(contexto, (tx) =>
      criarPessoaNaTransacao(tx, contexto, validado.data, opcoes),
    )
  } catch (erro) {
    const erroRelacao = mapearErroRelacaoBanco(erro)
    if (erroRelacao) return erroRelacao
    if (extrairCodigoErroBanco(erro) === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Organização não encontrada neste espaço.',
      }
    }
    const erroCheck = mapearErroCheckBanco(erro)
    if (erroCheck) return erroCheck
    throw erro
  }
}

export async function atualizar(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  id: string,
  entrada: EntradaAtualizarPessoa,
  opcoes?: OpcoesServicoPessoas,
): Promise<ResultadoServicoPessoas<PessoaPublica>> {
  const idValidado = esquemaParametroIdPessoa.safeParse({ id })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  const validado = esquemaAtualizarPessoa.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const campos: Partial<typeof pessoas.$inferInsert> = {}
  if (validado.data.nome !== undefined) campos.nome = validado.data.nome
  if (validado.data.organizacaoId !== undefined) campos.organizacaoId = validado.data.organizacaoId
  if (validado.data.email !== undefined) campos.email = validado.data.email
  if (validado.data.telefone !== undefined) campos.telefone = validado.data.telefone
  if (validado.data.origem !== undefined) campos.origem = validado.data.origem
  if (validado.data.dataNascimento !== undefined) campos.dataNascimento = validado.data.dataNascimento
  if (validado.data.veioDe !== undefined) campos.veioDe = validado.data.veioDe

  const entradaCamposExtras = validado.data.camposExtras
  if (entradaCamposExtras !== undefined && !papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: MENSAGEM_CAMPOS_EXTRAS_SO_DONO,
    }
  }

  const agoraFn = opcoes?.agora ?? (() => new Date())

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoPessoas<PessoaPublica>> => {
      // Bloqueia somente a linha de pessoas (app_usuario não tem UPDATE em espacos)
      // e já carrega pacoteId e fuso do espaço na mesma consulta.
      const [registro] = await tx
        .select({
          anterior: COLUNAS_PESSOA,
          pacoteId: espacos.pacoteId,
          fuso: espacos.fuso,
        })
        .from(pessoas)
        .innerJoin(espacos, eq(espacos.id, pessoas.espacoId))
        .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.id, idValidado.data.id), sql`(privado.pode_acessar_pessoa(${pessoas.id}) or ${pessoas}.xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text)`))
        .limit(1)
        .for('update', { of: pessoas })

      if (!registro) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Pessoa não encontrada neste espaço.',
        }
      }

      const { anterior } = registro
      const fuso = opcoes?.fuso ?? registro.fuso
      const pacoteId = opcoes?.pacoteId ?? registro.pacoteId
      const pacote = obterPacote(pacoteId)

      let chavesCamposExtrasAlteradas: string[] = []
      if (entradaCamposExtras !== undefined) {
        const validacaoExtras = validarEntradaCamposExtras(entradaCamposExtras, pacote)
        if (!validacaoExtras.ok) return validacaoExtras.erro
        const { proximos, chavesAlteradas } = mesclarCamposExtras(
          anterior.camposExtras,
          validacaoExtras.dados,
        )
        campos.camposExtras = proximos
        chavesCamposExtrasAlteradas = chavesAlteradas
      }

      if (campos.dataNascimento) {
        const hoje = diaNoFuso(agoraFn(), fuso)
        if (campos.dataNascimento > hoje) {
          const mensagem = 'A data de nascimento não pode ser futura.'
          return {
            ok: false,
            status: 400,
            code: 'VALIDATION_FAILED',
            message: mensagem,
            details: { dataNascimento: [mensagem] },
          }
        }
      }

      // Validação de contato nos dois lados (PES.1 + PES.2):
      // 1) Se a edição deixar a própria pessoa sem telefone nem e-mail, verifica responsáveis gravados.
      // 2) Se a edição remover o telefone de um responsável, garante em 1 consulta que nenhum dependente fica sem contato.
      if (campos.telefone !== undefined || campos.email !== undefined) {
        const telefoneFinal = campos.telefone !== undefined ? campos.telefone : anterior.telefone
        const emailFinal = campos.email !== undefined ? campos.email : anterior.email
        const regraContato = obterRegraContatoPacote(pacote)

        const semContatoProprio =
          !(typeof telefoneFinal === 'string' && telefoneFinal.trim().length > 0) &&
          !(typeof emailFinal === 'string' && emailFinal.trim().length > 0)

        const relacoesGravadas =
          semContatoProprio && regraContato === 'proprio_ou_responsavel'
            ? await tx
                .select({ tipo: relacoes.tipo, telefone: pessoas.telefone })
                .from(relacoes)
                .innerJoin(
                  pessoas,
                  and(eq(pessoas.espacoId, relacoes.espacoId), eq(pessoas.id, relacoes.relacionadaId)),
                )
                .where(and(eq(relacoes.espacoId, contexto.espacoId), eq(relacoes.pessoaId, anterior.id)))
            : []

        const resultadoContato = validarContato(
          { telefone: telefoneFinal, email: emailFinal },
          relacoesGravadas,
          pacote,
        )
        if (!resultadoContato.ok) {
          return {
            ok: false,
            status: 400,
            code: 'VALIDATION_FAILED',
            message: resultadoContato.mensagem,
            details: { contato: [resultadoContato.mensagem] },
          }
        }

        const removeuTelefone =
          typeof anterior.telefone === 'string' &&
          anterior.telefone.trim().length > 0 &&
          !(typeof telefoneFinal === 'string' && telefoneFinal.trim().length > 0)

        if (removeuTelefone && regraContato === 'proprio_ou_responsavel') {
          const dependentesSemOutroContato = await tx.execute<{ id: string }>(sql`
            select c.id::text as id
            from public.relacoes r
            inner join public.pessoas c
              on c.espaco_id = r.espaco_id
              and c.id = r.pessoa_id
            where r.espaco_id = ${contexto.espacoId}::uuid
              and r.relacionada_id = ${anterior.id}::uuid
              and (c.telefone is null or btrim(c.telefone) = '')
              and (c.email is null or btrim(c.email) = '')
              and not exists (
                select 1
                from public.relacoes r2
                inner join public.pessoas outro
                  on outro.espaco_id = r2.espaco_id
                  and outro.id = r2.relacionada_id
                where r2.espaco_id = c.espaco_id
                  and r2.pessoa_id = c.id
                  and r2.relacionada_id <> ${anterior.id}::uuid
                  and outro.telefone is not null
                  and btrim(outro.telefone) <> ''
              )
            limit 1
            for share of c
          `)

          if (dependentesSemOutroContato.rows.length > 0) {
            return {
              ok: false,
              status: 400,
              code: 'VALIDATION_FAILED',
              message: MENSAGEM_TELEFONE_DEPENDENTE,
              details: { telefone: [MENSAGEM_TELEFONE_DEPENDENTE] },
            }
          }
        }
      }

      const linhas = await tx
        .update(pessoas)
        .set(campos)
        .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.id, idValidado.data.id), sql`(privado.pode_acessar_pessoa(${pessoas.id}) or ${pessoas}.xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text)`))
        .returning(COLUNAS_PESSOA)
      const pessoa = linhas[0]!
      const camposAlterados = CAMPOS_EVENTO_PESSOA.filter((campo) =>
        campo === 'camposExtras'
          ? chavesCamposExtrasAlteradas.length > 0
          : campos[campo] !== undefined && campos[campo] !== anterior[campo],
      )
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_PESSOA.atualizada,
        pessoaId: pessoa.id,
        alvoTipo: 'pessoa',
        alvoId: pessoa.id,
        dados: {
          camposAlterados,
          ...(chavesCamposExtrasAlteradas.length > 0
            ? { chavesCamposExtras: chavesCamposExtrasAlteradas }
            : {}),
        },
      })
      return { ok: true, dados: pessoa }
    })
  } catch (erro) {
    const erroRelacao = mapearErroRelacaoBanco(erro)
    if (erroRelacao) return erroRelacao
    if (extrairCodigoErroBanco(erro) === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Organização não encontrada neste espaço.',
      }
    }
    const erroCheck = mapearErroCheckBanco(erro)
    if (erroCheck) return erroCheck
    throw erro
  }
}

export async function atualizarCamposExtras(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  id: string,
  entrada: unknown,
  opcoes?: Pick<OpcoesServicoPessoas, 'pacoteId'>,
): Promise<ResultadoServicoPessoas<{ camposExtras: ValoresCamposExtras }>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: MENSAGEM_CAMPOS_EXTRAS_SO_DONO,
    }
  }

  const idValidado = esquemaParametroIdPessoa.safeParse({ id })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  try {
    return await executar(
      contexto,
      async (tx): Promise<ResultadoServicoPessoas<{ camposExtras: ValoresCamposExtras }>> => {
        const [registro] = await tx
          .select({
            id: pessoas.id,
            camposExtras: pessoas.camposExtras,
            pacoteId: espacos.pacoteId,
          })
          .from(pessoas)
          .innerJoin(espacos, eq(espacos.id, pessoas.espacoId))
          .where(
            and(
              eq(pessoas.espacoId, contexto.espacoId),
              eq(pessoas.id, idValidado.data.id),
              sql`(privado.pode_acessar_pessoa(${pessoas.id}) or ${pessoas}.xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text)`,
            ),
          )
          .limit(1)
          .for('update', { of: pessoas })

        if (!registro) {
          return {
            ok: false,
            status: 404,
            code: 'NOT_FOUND',
            message: 'Pessoa não encontrada neste espaço.',
          }
        }

        const pacote = obterPacote(opcoes?.pacoteId ?? registro.pacoteId)
        const validacaoExtras = validarEntradaCamposExtras(entrada, pacote)
        if (!validacaoExtras.ok) return validacaoExtras.erro

        const { proximos, chavesAlteradas } = mesclarCamposExtras(
          registro.camposExtras,
          validacaoExtras.dados,
        )

        if (chavesAlteradas.length === 0) {
          return { ok: true, dados: { camposExtras: proximos } }
        }

        const [atualizada] = await tx
          .update(pessoas)
          .set({ camposExtras: proximos })
          .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.id, registro.id)))
          .returning({ camposExtras: pessoas.camposExtras })

        await registrarEvento(tx, contexto, {
          tipo: TIPOS_EVENTO_PESSOA.atualizada,
          pessoaId: registro.id,
          alvoTipo: 'pessoa',
          alvoId: registro.id,
          dados: {
            camposAlterados: ['camposExtras'],
            chavesCamposExtras: chavesAlteradas,
          },
        })

        return { ok: true, dados: { camposExtras: atualizada!.camposExtras } }
      },
    )
  } catch (erro) {
    const erroCheck = mapearErroCheckBanco(erro)
    if (erroCheck) return erroCheck
    throw erro
  }
}

export async function obter(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  id: string,
): Promise<ResultadoServicoPessoas<PessoaPublica>> {
  const idValidado = esquemaParametroIdPessoa.safeParse({ id })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  const encontrada = await executar(contexto, async (tx) => {
    const linhas = await tx
      .select(COLUNAS_PESSOA)
      .from(pessoas)
      .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.id, idValidado.data.id), sql`(privado.pode_acessar_pessoa(${pessoas.id}) or ${pessoas}.xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text)`))
      .limit(1)
    return linhas[0] ?? null
  })

  if (!encontrada) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  return { ok: true, dados: encontrada }
}

export async function buscarPorTelefone(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  telefone: string,
  limite = LIMITE_PADRAO_LISTA,
): Promise<ResultadoServicoPessoas<PessoaPublica[]>> {
  const telefoneE164 = normalizarTelefoneE164(telefone)
  if (!telefoneE164) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Informe um telefone válido.',
      details: { telefone: ['Informe um telefone válido.'] },
    }
  }

  const teto = Math.min(Math.max(Math.trunc(limite), 1), LIMITE_PADRAO_LISTA)
  const lista = await executar(contexto, async (tx) =>
    tx
      .select(COLUNAS_PESSOA)
      .from(pessoas)
      .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.telefone, telefoneE164)))
      .orderBy(asc(pessoas.nome), asc(pessoas.id))
      .limit(teto),
  )

  return { ok: true, dados: lista }
}

export async function listar(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  limite = LIMITE_PADRAO_LISTA,
): Promise<PessoaPublica[]> {
  const teto = Math.min(Math.max(Math.trunc(limite), 1), LIMITE_PADRAO_LISTA)
  return executar(contexto, async (tx) =>
    tx
      .select(COLUNAS_PESSOA)
      .from(pessoas)
      .where(eq(pessoas.espacoId, contexto.espacoId))
      .orderBy(asc(pessoas.nome), asc(pessoas.id))
      .limit(teto),
  )
}

export async function listarOrganizacoesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<Array<{ id: string; nome: string }>> {
  return tx
    .select({
      id: organizacoes.id,
      nome: organizacoes.nome,
    })
    .from(organizacoes)
    .where(eq(organizacoes.espacoId, espacoId))
    .orderBy(asc(organizacoes.nome), asc(organizacoes.id))
}

export async function pessoaExisteNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<boolean> {
  const linhas = await tx
    .select({ id: pessoas.id })
    .from(pessoas)
    .where(and(eq(pessoas.espacoId, espacoId), eq(pessoas.id, pessoaId)))
    .limit(1)
  return linhas.length > 0
}

// Consulta em lote os nomes das pessoas solicitadas no espaço ativo (uma consulta só, sem N+1).
export async function listarNomesPessoasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoasIds: readonly string[],
): Promise<Map<string, string>> {
  const unicos = [...new Set(pessoasIds.filter((id) => id.length > 0))]
  const nomes = new Map<string, string>()
  if (unicos.length === 0) return nomes

  const linhas = await tx
    .select({ id: pessoas.id, nome: pessoas.nome })
    .from(pessoas)
    .where(and(eq(pessoas.espacoId, espacoId), inArray(pessoas.id, unicos)))

  for (const linha of linhas) {
    nomes.set(linha.id, linha.nome)
  }
  return nomes
}

export interface ContatoPessoaBanco {
  id: string
  nome: string
  telefone: string | null
}

// Consulta estreita usada por comunicacao para preparar envio assistido sem ler a tabela pessoas diretamente.
export async function obterContatoPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<ContatoPessoaBanco | null> {
  const [linha] = await tx
    .select({ id: pessoas.id, nome: pessoas.nome, telefone: pessoas.telefone })
    .from(pessoas)
    .where(and(eq(pessoas.espacoId, espacoId), eq(pessoas.id, pessoaId)))
    .limit(1)
  return linha ?? null
}

// Consulta em lote contatos do espaço ativo sob app_sistema pela função estreita
// privado.contatos_pessoas_sistema(uuid[]), sem conceder SELECT em public.pessoas para app_sistema (DIN.15).
export async function listarContatosPessoasSistemaNoBanco(
  tx: TransacaoNodePg,
  pessoasIds: readonly string[],
): Promise<Map<string, ContatoPessoaBanco>> {
  const unicos = [...new Set(pessoasIds.filter((id) => id.length > 0))]
  const resultado = new Map<string, ContatoPessoaBanco>()
  if (unicos.length === 0) return resultado

  const idsSql = sql.join(
    unicos.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const res = await tx.execute<{ id: string; nome: string; telefone: string | null }>(sql`
    select id::text as id, nome, telefone
    from privado.contatos_pessoas_sistema(array[${idsSql}]::uuid[])
  `)

  for (const linha of res.rows) {
    resultado.set(linha.id, {
      id: linha.id,
      nome: linha.nome,
      telefone: linha.telefone,
    })
  }
  return resultado
}

export async function obterContatoPessoaSistemaNoBanco(
  tx: TransacaoNodePg,
  pessoaId: string,
): Promise<ContatoPessoaBanco | null> {
  const contatos = await listarContatosPessoasSistemaNoBanco(tx, [pessoaId])
  return contatos.get(pessoaId) ?? null
}

export interface CandidatoReconhecimentoTelefone {
  pessoaId: string
  temVinculoAtivo: boolean
  temVinculoEncerrado: boolean
  temDependenteAtivo: boolean
  temDependenteEncerrado: boolean
  temDependenteQualquer: boolean
  criadoEm: Date
}

// Consulta estreita sob app_sistema para reconhecer quem escreveu no WhatsApp (ATD.1),
// sem conceder SELECT direto em public.pessoas, public.relacoes ou public.vinculos.
export async function reconhecerPessoasPorTelefoneSistemaNoBanco(
  tx: TransacaoNodePg,
  telefoneCanonico: string,
  momento: Date,
): Promise<CandidatoReconhecimentoTelefone[]> {
  if (!/^\+[0-9]{8,20}$/.test(telefoneCanonico) || Number.isNaN(momento.getTime())) {
    return []
  }

  const res = await tx.execute<{
    pessoa_id: string
    tem_vinculo_ativo: boolean
    tem_vinculo_encerrado: boolean
    tem_dependente_ativo: boolean
    tem_dependente_encerrado: boolean
    tem_dependente_qualquer: boolean
    criado_em: string | Date
  }>(sql`
    select
      pessoa_id::text as pessoa_id,
      tem_vinculo_ativo,
      tem_vinculo_encerrado,
      tem_dependente_ativo,
      tem_dependente_encerrado,
      tem_dependente_qualquer,
      criado_em
    from privado.reconhecer_pessoas_por_telefone_sistema(
      ${telefoneCanonico},
      ${momento.toISOString()}::timestamptz
    )
  `)

  return res.rows.map((linha) => ({
    pessoaId: linha.pessoa_id,
    temVinculoAtivo: Boolean(linha.tem_vinculo_ativo),
    temVinculoEncerrado: Boolean(linha.tem_vinculo_encerrado),
    temDependenteAtivo: Boolean(linha.tem_dependente_ativo),
    temDependenteEncerrado: Boolean(linha.tem_dependente_encerrado),
    temDependenteQualquer: Boolean(linha.tem_dependente_qualquer),
    criadoEm: linha.criado_em instanceof Date ? linha.criado_em : new Date(linha.criado_em),
  }))
}

// Lista contatos com telefone no espaço ativo para a rota de demonstração do envio assistido.
export async function listarContatosComTelefoneNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  limite = 5,
): Promise<ContatoPessoaBanco[]> {
  const linhas = await tx
    .select({ id: pessoas.id, nome: pessoas.nome, telefone: pessoas.telefone })
    .from(pessoas)
    .where(and(eq(pessoas.espacoId, espacoId), sql`${pessoas.telefone} is not null and btrim(${pessoas.telefone}) <> ''`))
    .orderBy(asc(pessoas.nome), asc(pessoas.id))
    .limit(Math.max(1, Math.min(20, limite)))
  return linhas
}

export async function organizacaoExisteNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  organizacaoId: string,
): Promise<boolean> {
  const linhas = await tx
    .select({ id: organizacoes.id })
    .from(organizacoes)
    .where(and(eq(organizacoes.espacoId, espacoId), eq(organizacoes.id, organizacaoId)))
    .limit(1)
  return linhas.length > 0
}

export async function listarOrganizacoes(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
): Promise<OrganizacaoResumo[]> {
  const linhas = await executar(contexto, async (tx) =>
    tx
      .select({
        ...COLUNAS_ORGANIZACAO,
        totalContatos: sql<number>`count(${pessoas.id})::int`,
      })
      .from(organizacoes)
      .leftJoin(
        pessoas,
        and(eq(pessoas.espacoId, organizacoes.espacoId), eq(pessoas.organizacaoId, organizacoes.id)),
      )
      .where(eq(organizacoes.espacoId, contexto.espacoId))
      .groupBy(organizacoes.id)
      .orderBy(asc(organizacoes.nome), asc(organizacoes.id)),
  )

  return linhas.map((linha) => ({
    ...linha,
    tipo: linha.tipo as TipoOrganizacao,
    totalContatos: Number(linha.totalContatos ?? 0),
  }))
}

export async function obterOrganizacao(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  id: string,
): Promise<ResultadoServicoPessoas<OrganizacaoDetalhe>> {
  const idValidado = esquemaParametroIdOrganizacao.safeParse({ id })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de organização inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  const encontrada = await executar(contexto, async (tx) => {
    const [org] = await tx
      .select(COLUNAS_ORGANIZACAO)
      .from(organizacoes)
      .where(and(eq(organizacoes.espacoId, contexto.espacoId), eq(organizacoes.id, idValidado.data.id)))
      .limit(1)
    if (!org) return null

    const contatos = await tx
      .select({
        id: pessoas.id,
        nome: pessoas.nome,
        telefone: pessoas.telefone,
        email: pessoas.email,
        origem: pessoas.origem,
        dataNascimento: pessoas.dataNascimento,
        veioDe: pessoas.veioDe,
      })
      .from(pessoas)
      .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.organizacaoId, org.id)))
      .orderBy(asc(pessoas.nome), asc(pessoas.id))

    return {
      ...org,
      tipo: org.tipo as TipoOrganizacao,
      contatos,
    }
  })

  if (!encontrada) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Organização não encontrada neste espaço.',
    }
  }

  return { ok: true, dados: encontrada }
}

export async function criarOrganizacao(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  entrada: EntradaCriarOrganizacao,
  opcoes?: Pick<OpcoesServicoPessoas, 'pacoteId'>,
): Promise<ResultadoServicoPessoas<OrganizacaoResumo>> {
  const validado = esquemaCriarOrganizacao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoPessoas<OrganizacaoResumo>> => {
      let pacoteId = opcoes?.pacoteId
      if (!pacoteId) {
        const [espaco] = await tx
          .select({ pacoteId: espacos.pacoteId })
          .from(espacos)
          .where(eq(espacos.id, contexto.espacoId))
          .limit(1)
        pacoteId = espaco?.pacoteId
      }

      const tiposPermitidos = obterTiposOrganizacaoPacote(obterPacote(pacoteId))
      if (!tiposPermitidos.includes(validado.data.tipo)) {
        const mensagem = 'Selecione um tipo válido.'
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: mensagem,
          details: { tipo: [mensagem] },
        }
      }

      const [criada] = await tx
        .insert(organizacoes)
        .values({
          espacoId: contexto.espacoId,
          nome: validado.data.nome,
          tipo: validado.data.tipo,
          observacao: validado.data.observacao ?? null,
        })
        .returning(COLUNAS_ORGANIZACAO)

      const org = criada!
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_ORGANIZACAO.criada,
        pessoaId: null,
        alvoTipo: 'organizacao',
        alvoId: org.id,
        dados: {
          camposAlterados: CAMPOS_EVENTO_ORGANIZACAO.filter(
            (campo) => validado.data[campo] !== undefined,
          ),
        },
      })

      return {
        ok: true,
        dados: {
          ...org,
          tipo: org.tipo as TipoOrganizacao,
          totalContatos: 0,
        },
      }
    })
  } catch (erro) {
    const erroCheck = mapearErroCheckBanco(erro)
    if (erroCheck) return erroCheck
    throw erro
  }
}

export async function atualizarOrganizacao(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  id: string,
  entrada: EntradaAtualizarOrganizacao,
  opcoes?: Pick<OpcoesServicoPessoas, 'pacoteId'>,
): Promise<ResultadoServicoPessoas<OrganizacaoResumo>> {
  const idValidado = esquemaParametroIdOrganizacao.safeParse({ id })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de organização inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  const validado = esquemaAtualizarOrganizacao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const campos: Partial<typeof organizacoes.$inferInsert> = {}
  if (validado.data.nome !== undefined) campos.nome = validado.data.nome
  if (validado.data.tipo !== undefined) campos.tipo = validado.data.tipo
  if (validado.data.observacao !== undefined) campos.observacao = validado.data.observacao

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoPessoas<OrganizacaoResumo>> => {
      const [registro] = await tx
        .select({
          anterior: COLUNAS_ORGANIZACAO,
          pacoteId: espacos.pacoteId,
        })
        .from(organizacoes)
        .innerJoin(espacos, eq(espacos.id, organizacoes.espacoId))
        .where(
          and(eq(organizacoes.espacoId, contexto.espacoId), eq(organizacoes.id, idValidado.data.id)),
        )
        .limit(1)
        .for('update', { of: organizacoes })

      if (!registro) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Organização não encontrada neste espaço.',
        }
      }

      if (campos.tipo !== undefined) {
        const pacoteId = opcoes?.pacoteId ?? registro.pacoteId
        const tiposPermitidos = obterTiposOrganizacaoPacote(obterPacote(pacoteId))
        if (!tiposPermitidos.includes(campos.tipo as TipoOrganizacao)) {
          const mensagem = 'Selecione um tipo válido.'
          return {
            ok: false,
            status: 400,
            code: 'VALIDATION_FAILED',
            message: mensagem,
            details: { tipo: [mensagem] },
          }
        }
      }

      const [atualizada] = await tx
        .update(organizacoes)
        .set(campos)
        .where(
          and(eq(organizacoes.espacoId, contexto.espacoId), eq(organizacoes.id, idValidado.data.id)),
        )
        .returning(COLUNAS_ORGANIZACAO)

      const org = atualizada!
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_ORGANIZACAO.atualizada,
        pessoaId: null,
        alvoTipo: 'organizacao',
        alvoId: org.id,
        dados: {
          camposAlterados: CAMPOS_EVENTO_ORGANIZACAO.filter(
            (campo) => campos[campo] !== undefined && campos[campo] !== registro.anterior[campo],
          ),
        },
      })

      const [contagem] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(pessoas)
        .where(and(eq(pessoas.espacoId, contexto.espacoId), eq(pessoas.organizacaoId, org.id)))

      return {
        ok: true,
        dados: {
          ...org,
          tipo: org.tipo as TipoOrganizacao,
          totalContatos: Number(contagem?.total ?? 0),
        },
      }
    })
  } catch (erro) {
    const erroCheck = mapearErroCheckBanco(erro)
    if (erroCheck) return erroCheck
    throw erro
  }
}

export async function criarContatoOrganizacao(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  organizacaoId: string,
  entrada: EntradaCriarContatoOrganizacao,
  opcoes?: OpcoesServicoPessoas,
): Promise<ResultadoServicoPessoas<PessoaPublica>> {
  const idValidado = esquemaParametroIdOrganizacao.safeParse({ id: organizacaoId })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de organização inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  const validado = esquemaCriarContatoOrganizacao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoPessoas<PessoaPublica>> => {
      const [org] = await tx
        .select({ id: organizacoes.id })
        .from(organizacoes)
        .where(
          and(eq(organizacoes.espacoId, contexto.espacoId), eq(organizacoes.id, idValidado.data.id)),
        )
        .limit(1)
      if (!org) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Organização não encontrada neste espaço.',
        }
      }

      return criarPessoaNaTransacao(
        tx,
        contexto,
        {
          ...validado.data,
          organizacaoId: org.id,
        },
        opcoes,
      )
    })
  } catch (erro) {
    const erroRelacao = mapearErroRelacaoBanco(erro)
    if (erroRelacao) return erroRelacao
    if (extrairCodigoErroBanco(erro) === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Organização não encontrada neste espaço.',
      }
    }
    const erroCheck = mapearErroCheckBanco(erro)
    if (erroCheck) return erroCheck
    throw erro
  }
}
