import { sql } from 'drizzle-orm'
import type {
  CadastroRapidoDto,
  ResponsavelPorTelefoneDto,
} from '../../lib/cadastro-rapido.ts'
import { TIPOS_RELACAO, type TipoRelacao } from '../../pacotes/tipos.ts'
import type { ContextoSessao } from '../../servidor/transacao.ts'
import { mapearErroRelacaoBanco } from './relacoes.ts'
import {
  criarPessoaNaTransacao,
  mapearErroCheckBanco,
  type ExecutorTransacaoPessoas,
  type OpcoesServicoPessoas,
  type ResultadoServicoPessoas,
} from './servico.ts'
import {
  esquemaAbrirVinculo,
  esquemaBuscaResponsavelTelefone,
  esquemaCadastroRapido,
  esquemaCriarPessoa,
  type EntradaCadastroRapido,
} from './validacao.ts'
import { abrirVinculoNaTransacao, mapearErroVinculoBanco } from './vinculos.ts'

const LIMITE_RESPONSAVEIS_POR_TELEFONE = 5

function formatarErrosZod(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    detalhes[campo] = [...(detalhes[campo] ?? []), issue.message]
  }
  return detalhes
}

// Desfaz a transação inteira quando uma etapa recusa (critério 3: nenhum dos quatro registros fica gravado).
class ErroRollbackCadastro extends Error {
  readonly resultado: ResultadoServicoPessoas<never>

  constructor(resultado: ResultadoServicoPessoas<never>) {
    super('Cadastro desfeito.')
    this.resultado = resultado
  }
}

function recusar(resultado: ResultadoServicoPessoas<unknown>): never {
  if (resultado.ok) throw new Error('Recusa sem erro.')
  throw new ErroRollbackCadastro(resultado)
}

// Cadastro rápido (PES.4): criança, responsável (novo ou já cadastrado), relação e matrícula numa transação só.
// O primeiro responsável nasce como contato principal e financeiro. Dono, equipe e rahz usam.
export async function cadastrarCliente(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  entrada: EntradaCadastroRapido,
  opcoes: OpcoesServicoPessoas = {},
): Promise<ResultadoServicoPessoas<CadastroRapidoDto>> {
  const validado = esquemaCadastroRapido.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }
  const dados = validado.data
  const agoraIso = (opcoes.agora ? opcoes.agora() : new Date()).toISOString()

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoPessoas<CadastroRapidoDto>> => {
      // Quando veio de um interessado (VND.1), trava e confere antes: um pedido repetido para aqui, sem criar ninguém.
      const ligarOportunidade = async (pessoas: { pessoaId: string; responsavelId: string } | null) => {
        if (!dados.oportunidadeId) return
        if (!opcoes.aoLigarOportunidade) throw new Error('LIGACAO_OPORTUNIDADE_AUSENTE')
        const ligacao = await opcoes.aoLigarOportunidade(tx, contexto, dados.oportunidadeId, pessoas)
        if (!ligacao.ok) recusar(ligacao)
      }
      await ligarOportunidade(null)

      // 1. Responsável: já cadastrado (pelo id) ou novo (recusa telefone que já existe no espaço).
      let responsavelId: string
      let responsavelNome: string
      let responsavelCriado = false
      let tipoRelacao: TipoRelacao | undefined = dados.responsavel.tipo

      if ('pessoaId' in dados.responsavel) {
        const existente = await tx.execute<{ id: string; nome: string; tipo: string | null }>(sql`
          select
            p.id::text as id,
            p.nome,
            (
              select r.tipo
              from public.relacoes r
              where r.espaco_id = p.espaco_id
                and r.relacionada_id = p.id
              order by r.contato_principal desc, r.criado_em asc, r.id asc
              limit 1
            ) as tipo
          from public.pessoas p
          where p.espaco_id = ${contexto.espacoId}::uuid
            and p.id = ${dados.responsavel.pessoaId}::uuid
        `)
        const linha = existente.rows[0]
        if (!linha) {
          recusar({ ok: false, status: 404, code: 'NOT_FOUND', message: 'Responsável não encontrado neste espaço.' })
        }
        responsavelId = linha.id
        responsavelNome = linha.nome
        if (!tipoRelacao && linha.tipo && (TIPOS_RELACAO as readonly string[]).includes(linha.tipo)) {
          tipoRelacao = linha.tipo as TipoRelacao
        }
        if (!tipoRelacao) {
          recusar({
            ok: false,
            status: 400,
            code: 'VALIDATION_FAILED',
            message: 'Informe o tipo de relação com o responsável.',
            details: { 'responsavel.tipo': ['Informe o tipo de relação com o responsável.'] },
          })
        }
      } else {
        const mesmoTelefone = await tx.execute<{ id: string }>(sql`
          select p.id::text as id
          from public.pessoas p
          where p.espaco_id = ${contexto.espacoId}::uuid
            and p.telefone = ${dados.responsavel.telefone}
          limit 1
        `)
        if (mesmoTelefone.rows[0]) {
          recusar({
            ok: false,
            status: 409,
            code: 'CONFLICT',
            message: 'Este telefone já está cadastrado. Ligue o novo cadastro a essa pessoa.',
            details: { 'responsavel.telefone': ['Este telefone já está cadastrado.'] },
          })
        }
        const dadosResponsavel = esquemaCriarPessoa.parse({
          nome: dados.responsavel.nome,
          telefone: dados.responsavel.telefone,
        })
        const criado = await criarPessoaNaTransacao(tx, contexto, dadosResponsavel, opcoes)
        if (!criado.ok) recusar(criado)
        responsavelId = criado.dados.id
        responsavelNome = criado.dados.nome
        responsavelCriado = true
      }

      // 2. Criança com a relação: o primeiro responsável é contato principal e financeiro.
      const dadosCrianca = esquemaCriarPessoa.parse({
        nome: dados.nome,
        dataNascimento: dados.dataNascimento,
        veioDe: dados.veioDe ?? null,
        ...(dados.camposExtras !== undefined ? { camposExtras: dados.camposExtras } : {}),
        responsaveis: [
          {
            pessoaId: responsavelId,
            tipo: tipoRelacao,
            financeiro: true,
            contatoPrincipal: true,
            podeBuscar: false,
          },
        ],
      })
      const crianca = await criarPessoaNaTransacao(tx, contexto, dadosCrianca, opcoes)
      if (!crianca.ok) recusar(crianca)

      // 3. Matrícula no grupo, com as mesmas regras do PES.3 (grupo ativo, conflito de período, aviso de capacidade).
      const abertura = await abrirVinculoNaTransacao(
        tx,
        contexto,
        crianca.dados.id,
        esquemaAbrirVinculo.parse({ grupoId: dados.grupoId }),
        agoraIso,
      )
      if (!abertura.ok) recusar(abertura)

      // 4. Quando veio do cartão "Completar cadastro" (PRE.4), liga a presença do visitante na mesma transação.
      if (dados.presencaId) {
        if (!opcoes.aoVincularPresenca) {
          recusar({
            ok: false,
            status: 400,
            code: 'VALIDATION_FAILED',
            message: 'O recurso de presença não está ativo neste espaço.',
          })
        }
        const ligacao = await opcoes.aoVincularPresenca(
          tx,
          contexto,
          dados.presencaId,
          crianca.dados.id,
        )
        if (!ligacao.ok) recusar(ligacao)
      }
      await ligarOportunidade({ pessoaId: crianca.dados.id, responsavelId })

      return {
        ok: true,
        dados: {
          pessoa: { id: crianca.dados.id, nome: crianca.dados.nome },
          responsavel: { id: responsavelId, nome: responsavelNome, criado: responsavelCriado },
          vinculo: abertura.dados.vinculo,
          avisoCapacidade: abertura.dados.avisoCapacidade,
          ...(dados.presencaId ? { presencaLigadaId: dados.presencaId } : {}),
          ...(dados.oportunidadeId ? { oportunidadeId: dados.oportunidadeId } : {}),
        },
      }
    })
  } catch (erro) {
    if (erro instanceof ErroRollbackCadastro) return erro.resultado
    const mapeado = mapearErroRelacaoBanco(erro) ?? mapearErroVinculoBanco(erro) ?? mapearErroCheckBanco(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

// Busca pelo telefone para o cadastro rápido: quem já tem esse telefone no espaço e de quem é responsável (1 consulta).
export async function buscarResponsavelPorTelefone(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  telefoneBruto: string,
): Promise<ResultadoServicoPessoas<ResponsavelPorTelefoneDto[]>> {
  const validado = esquemaBuscaResponsavelTelefone.safeParse({ telefone: telefoneBruto })
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Informe um telefone válido.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const linhas = await executar(contexto, async (tx) => {
    const res = await tx.execute<{ id: string; nome: string; dependentes: unknown }>(sql`
      select
        p.id::text as id,
        p.nome,
        coalesce(
          (
            select jsonb_agg(
              jsonb_build_object('id', c.id::text, 'nome', c.nome, 'tipo', r.tipo)
              order by c.nome asc, c.id asc
            )
            from public.relacoes r
            inner join public.pessoas c
              on c.espaco_id = r.espaco_id
             and c.id = r.pessoa_id
            where r.espaco_id = p.espaco_id
              and r.relacionada_id = p.id
          ),
          '[]'::jsonb
        ) as dependentes
      from public.pessoas p
      where p.espaco_id = ${contexto.espacoId}::uuid
        and p.telefone = ${validado.data.telefone}
      order by p.nome asc, p.id asc
      limit ${LIMITE_RESPONSAVEIS_POR_TELEFONE}
    `)
    return res.rows
  })

  return {
    ok: true,
    dados: linhas.map((linha) => ({
      id: linha.id,
      nome: linha.nome,
      dependentes: Array.isArray(linha.dependentes)
        ? (linha.dependentes as ResponsavelPorTelefoneDto['dependentes'])
        : [],
    })),
  }
}
