import type { Env, MiddlewareHandler } from 'hono'
import { routePath } from 'hono/route'
import {
  exigirBloco,
  exigirPapel,
  PAPEIS_MEMBRO,
  verificarOperadorRahzNoBanco,
  type PapelMembro,
} from '../blocos/nucleo/index.ts'
import { BLOCOS, type BlocoId } from '../pacotes/tipos.ts'
import type { Bindings } from './bindings.ts'
import { obterAutorizacaoTipoFila } from './fila.ts'
import { limitarLinkPublico } from './limitar-link.ts'
import { limitarWebhook } from './limitar-webhook.ts'
import { comTransacaoUsuario, type TransacaoNodePg } from './transacao.ts'

type ClassificacaoRota =
  | { publica: true; motivo: string }
  | { autenticadaSemEspaco: true; motivo: string }
  | { operadorRahz: true; motivo: string; ambientes?: readonly string[] }
  | { bloco: BlocoId; papelMinimo: PapelMembro; ambientes?: readonly string[]; porTipoFila?: true }

export type ExecutorTransacaoUsuarioAutorizacao = <T>(
  env: Bindings | undefined,
  usuarioId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export const CLASSIFICACAO_ROTAS: Readonly<Record<string, ClassificacaoRota>> = {
  'GET /api/equipe/alocacoes': { bloco: 'equipe', papelMinimo: 'equipe' },
  'POST /api/equipe/alocacoes': { bloco: 'equipe', papelMinimo: 'dono' },
  'PATCH /api/equipe/alocacoes/:id': { bloco: 'equipe', papelMinimo: 'dono' },
  'GET /api/dados-titular/pedidos': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/dados-titular/:id': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/dados-titular/:id/exportar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/dados-titular/:id/apagar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/importacoes/referencias': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/importacoes/gravar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/importacoes/previa': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/saude': { publica: true, motivo: 'Disponibilidade sem dados; limite de saúde obrigatório.' },
  'GET /api/saude/banco': { publica: true, motivo: 'Diagnóstico limitado, somente desenvolvimento/teste.' },
  'POST /api/auth/pedir-codigo': { publica: true, motivo: 'Início do login, limites por IP/e-mail e resposta indistinguível.' },
  'POST /api/auth/verificar-codigo': { publica: true, motivo: 'Valida código com limite por IP e por código.' },
  'POST /api/auth/segundo-fator/verificar': { publica: true, motivo: 'Conclui o login validando TOTP ou código de recuperação sobre o cookie assinado two_factor, sob limite em auth.limites_login e bloqueio por conta.' },
  'POST /api/publico/aceite': { publica: true, motivo: 'Aceite de termos pelo link pessoal (DOC.2): token no corpo, mesmo limite por IP do link e resposta 404 igual à de link inválido.' },
  'POST /api/publico/pesquisa-saida': { publica: true, motivo: 'Registra resposta única da pesquisa de saída pelo link pessoal (RET.3): token no corpo, mesmo limite por IP do link e resposta 404 igual à de link inválido.' },
  'POST /api/publico/avaliacao': { publica: true, motivo: 'Registra avaliação única pelo link pessoal (REP.1): token no corpo, mesmo limite por IP do link e resposta 404 igual à de link inválido.' },
  'POST /api/publico/avaliacao/contexto': { publica: true, motivo: 'Consulta marca mínima do espaço pelo apelido para /e/<apelido>/avaliar (REP.1), sob limite por IP antes do banco e 404 uniforme.' },
  'POST /api/publico/avaliacao/geral': { publica: true, motivo: 'Registra avaliação sem pessoa pelo link geral /e/<apelido>/avaliar (REP.1), sob limite por IP antes do banco.' },
  'POST /api/publico/avaliacao/clique-google': { publica: true, motivo: 'Registra clique no botão do Google exclusivamente pelo token efêmero de quem respondeu (REP.1), sob limite por IP antes do banco.' },
  'POST /api/publico/link': { publica: true, motivo: 'Resolve link pessoal sem senha por token no corpo, com limite de 30 tentativas/min por IP antes do banco e resposta indistinguível.' },
  'POST /api/publico/responsavel/preferencias': { publica: true, motivo: 'COM.10: preferência do titular do link, com limite por IP antes do banco.' },
  'GET /webhooks/:origem': { publica: true, motivo: 'Verificação do endereço pela Meta com token próprio e limite por origem (COM.3).' },
  'POST /webhooks/:origem': { publica: true, motivo: 'Autenticado por HMAC sobre corpo bruto e limite próprio por origem.' },
  'GET /api/auth/sessao': { autenticadaSemEspaco: true, motivo: 'Sessão validada antes de selecionar espaço.' },
  'POST /api/auth/sair': { autenticadaSemEspaco: true, motivo: 'Permite encerrar sessão sem vínculo ativo.' },
  'GET /api/auth/segundo-fator/estado': { autenticadaSemEspaco: true, motivo: 'Consulta estado do segundo fator da própria conta sem exigir espaço ativo.' },
  'POST /api/auth/segundo-fator/iniciar': { autenticadaSemEspaco: true, motivo: 'Inicia configuração do segundo fator TOTP para o usuário autenticado.' },
  'POST /api/auth/segundo-fator/confirmar': { autenticadaSemEspaco: true, motivo: 'Confirma o primeiro código TOTP e marca a sessão como verificada no servidor.' },
  'POST /api/auth/segundo-fator/codigos-recuperacao': { autenticadaSemEspaco: true, motivo: 'Regenera os 10 códigos de recuperação após confirmar TOTP atual.' },
  'POST /api/auth/segundo-fator/desativar': { autenticadaSemEspaco: true, motivo: 'Desativa o segundo fator opcional do dono após confirmar TOTP; recusado para operadores da Rahz.' },
  'GET /api/espacos': { autenticadaSemEspaco: true, motivo: 'Lista só vínculos do usuário autenticado.' },
  'POST /api/espacos/ativo': { autenticadaSemEspaco: true, motivo: 'Valida vínculo antes de definir espaço.' },
  'GET /api/rahz/acesso': { operadorRahz: true, motivo: 'Confere permissão global de operador da Rahz sem consultar dados.' },
  'GET /api/rahz/espacos': { operadorRahz: true, motivo: 'Lista global de espaços restrita a operadores da Rahz.' },
  'POST /api/rahz/espacos': { operadorRahz: true, motivo: 'Criação de espaço restrita a operadores da Rahz.' },
  'POST /api/rahz/espacos/:id/suporte': { operadorRahz: true, motivo: 'Abertura de acesso de suporte restrita a operadores da Rahz.' },
  'GET /api/rahz/espacos/:id/conexoes': { operadorRahz: true, motivo: 'Conexões do espaço restritas a operadores da Rahz com vínculo ou acesso de suporte vigente (COM.3).' },
  'PUT /api/rahz/espacos/:id/conexoes/whatsapp': { operadorRahz: true, motivo: 'Ligação do WhatsApp restrita a operadores da Rahz com vínculo ou acesso de suporte vigente (COM.3).' },
  'POST /api/rahz/espacos/:id/conexoes/whatsapp/mensagem-teste': { operadorRahz: true, motivo: 'Mensagem de teste restrita a operadores da Rahz com vínculo ou acesso de suporte vigente (COM.3).' },
  'GET /api/rahz/rotinas': { operadorRahz: true, motivo: 'Visão entre espaços de rotinas e falhas restrita a operadores da Rahz.' },
  'POST /api/rahz/rotinas/tarefas/:id/tentar-novamente': { operadorRahz: true, motivo: 'Reenvio de tarefa com falha restrito a operadores da Rahz.' },
  'POST /api/rahz/rotinas/resumo-diario': { operadorRahz: true, motivo: 'Disparo manual idempotente do resumo diário de falhas restrito a operadores da Rahz.' },
  'POST /api/rahz/teste/cobrancas': { operadorRahz: true, ambientes: ['desenvolvimento', 'teste'], motivo: 'Criação de cobrança de teste no provedor falso restrita a operadores da Rahz fora da produção (INT.1).' },
  'POST /api/rahz/teste/pagar/:id': { operadorRahz: true, ambientes: ['desenvolvimento', 'teste'], motivo: 'Simulação de pagamento do provedor falso via webhook restrita a operadores da Rahz fora da produção (INT.1).' },
  'GET /api/automacoes/receitas': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/automacoes/aprovacoes': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/automacoes/aprovacoes': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/automacoes/aprovacoes/resultado': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/automacoes/registro': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/automacoes/registro/reprocessar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'PATCH /api/automacoes/receitas/:chave': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/automacoes/rotinas': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/espacos/ativo': { bloco: 'nucleo', papelMinimo: 'equipe' },
  'GET /api/hoje': { bloco: 'nucleo', papelMinimo: 'equipe' },
  'GET /api/indicadores': { bloco: 'nucleo', papelMinimo: 'equipe' },
  'GET /api/painel/financeiro': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/painel/clientes': { bloco: 'pessoas', papelMinimo: 'dono' },
  'GET /api/painel/cartoes': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/painel/cartoes/toques': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/resumo/semana/:semana': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/demo/painel/toques': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/metas': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/metas': { bloco: 'nucleo', papelMinimo: 'dono' },
  'PATCH /api/metas/:id': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/demo/hoje': { bloco: 'nucleo', papelMinimo: 'equipe', ambientes: ['desenvolvimento', 'teste'] },
  'PATCH /api/nucleo/blocos/:bloco': { bloco: 'nucleo', papelMinimo: 'rahz' },
  'PATCH /api/nucleo/dicionario/:chave': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/nucleo/app-instalado': { bloco: 'nucleo', papelMinimo: 'equipe' },
  'GET /api/nucleo/acessos-suporte': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/nucleo/implantacao': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/nucleo/implantacao/concluir': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/comunicacao/regras-envio': { bloco: 'nucleo', papelMinimo: 'dono' },
  'PUT /api/comunicacao/regras-envio': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/comunicacao/pessoas/:pessoaId/preferencias': { bloco: 'nucleo', papelMinimo: 'dono' },
  'PUT /api/comunicacao/pessoas/:pessoaId/preferencias': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/comunicacao/modelos': { bloco: 'nucleo', papelMinimo: 'dono' },
  'PUT /api/comunicacao/modelos/:chave': { bloco: 'nucleo', papelMinimo: 'dono' },
  'DELETE /api/comunicacao/modelos/:chave': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/comunicacao/mensagens': { bloco: 'nucleo', papelMinimo: 'dono' },
  'PATCH /api/comunicacao/mensagens/:id': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/comunicacao/mensagens/:id/enviar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/comunicacao/mensagens/:id/desfazer': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/demo/mensagens/preparar': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/mensagens/enviar-api': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/automacoes/receita': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/automacoes/evento': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/automacoes/execucoes': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/pessoas': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'POST /api/pessoas': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/ativos': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/lista': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/segmentos': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'POST /api/pessoas/segmentos': { bloco: 'pessoas', papelMinimo: 'dono' },
  'DELETE /api/pessoas/segmentos/:id': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/pessoas/cadastro-rapido': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/responsavel-por-telefone': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/:id': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'PATCH /api/pessoas/:id': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'PATCH /api/pessoas/:id/campos-extras': { bloco: 'pessoas', papelMinimo: 'dono' },
  'GET /api/pessoas/:id/familia': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/:id/ficha': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/:id/observacoes': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'POST /api/pessoas/:id/observacoes': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'PATCH /api/pessoas/:id/observacoes/:observacaoId': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'PUT /api/pessoas/:id/observacoes/:observacaoId': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'DELETE /api/pessoas/:id/observacoes/:observacaoId': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'POST /api/pessoas/:id/relacoes': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'PATCH /api/pessoas/:id/relacoes/:relacaoId': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/:id/vinculos': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'GET /api/pessoas/:id/onde-comecou': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'POST /api/pessoas/:id/vinculos': { bloco: 'pessoas', papelMinimo: 'equipe' },
  'POST /api/pessoas/:id/vinculos/reabrir': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/pessoas/:id/vinculos/:vinculoId/encerrar': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/pessoas/:id/vinculos/:vinculoId/trocar-grupo': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/demo/familia': { bloco: 'pessoas', papelMinimo: 'equipe', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/familia/:id': { bloco: 'pessoas', papelMinimo: 'equipe', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/vinculos/abrir': { bloco: 'pessoas', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/vinculos/trocar': { bloco: 'pessoas', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/vinculos/encerrar': { bloco: 'pessoas', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/vinculos/:id/linha-do-tempo': { bloco: 'pessoas', papelMinimo: 'equipe', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/organizacoes': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/organizacoes': { bloco: 'pessoas', papelMinimo: 'dono' },
  'GET /api/organizacoes/:id': { bloco: 'pessoas', papelMinimo: 'dono' },
  'PATCH /api/organizacoes/:id': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/organizacoes/:id/contatos': { bloco: 'pessoas', papelMinimo: 'dono' },
  'GET /api/locais': { bloco: 'agenda', papelMinimo: 'equipe' },
  'GET /api/locais/organizacoes': { bloco: 'agenda', papelMinimo: 'dono' },
  'POST /api/locais': { bloco: 'agenda', papelMinimo: 'dono' },
  'PATCH /api/locais/:id': { bloco: 'agenda', papelMinimo: 'dono' },
  'GET /api/calendario': { bloco: 'agenda', papelMinimo: 'dono' },
  'PUT /api/calendario/localizacao': { bloco: 'agenda', papelMinimo: 'dono' },
  'POST /api/calendario/excecoes': { bloco: 'agenda', papelMinimo: 'dono' },
  'DELETE /api/calendario/excecoes/:id': { bloco: 'agenda', papelMinimo: 'dono' },
  'PUT /api/calendario/feriados-ignorados/:data': { bloco: 'agenda', papelMinimo: 'dono' },
  'DELETE /api/calendario/feriados-ignorados/:data': { bloco: 'agenda', papelMinimo: 'dono' },
  'GET /api/grupos': { bloco: 'agenda', papelMinimo: 'equipe' },
  'POST /api/grupos': { bloco: 'agenda', papelMinimo: 'dono' },
  'PATCH /api/grupos/:id': { bloco: 'agenda', papelMinimo: 'dono' },
  'GET /api/niveis/graduacoes': { bloco: 'niveis', papelMinimo: 'equipe' },
  'POST /api/niveis/graduacoes': { bloco: 'niveis', papelMinimo: 'dono' },
  'GET /api/niveis/pessoas/:id/progressoes': { bloco: 'niveis', papelMinimo: 'equipe' },
  'POST /api/niveis/progressoes/:id/desfazer': { bloco: 'niveis', papelMinimo: 'dono' },
  'GET /api/niveis': { bloco: 'niveis', papelMinimo: 'equipe' },
  'GET /api/niveis/elegibilidade': { bloco: 'niveis', papelMinimo: 'equipe' },
  'POST /api/niveis/elegibilidade': { bloco: 'niveis', papelMinimo: 'equipe' },
  'GET /api/niveis/criterios': { bloco: 'niveis', papelMinimo: 'dono' },
  'PUT /api/niveis/:id/criterio': { bloco: 'niveis', papelMinimo: 'dono' },
  'PUT /api/niveis/ordem': { bloco: 'niveis', papelMinimo: 'dono' },
  'PATCH /api/niveis/:id': { bloco: 'niveis', papelMinimo: 'dono' },
  'POST /api/documentos/termos': { bloco: 'documentos', papelMinimo: 'dono' },
  'GET /api/documentos/termos': { bloco: 'documentos', papelMinimo: 'equipe' },
  'POST /api/documentos/termos/:id/versoes': { bloco: 'documentos', papelMinimo: 'dono' },
  'GET /api/documentos/pessoas/:pessoaId/situacao': { bloco: 'documentos', papelMinimo: 'equipe' },
  'GET /api/documentos/pendentes': { bloco: 'documentos', papelMinimo: 'dono' },
  'POST /api/documentos/links-aceite': { bloco: 'documentos', papelMinimo: 'dono' },
  'GET /api/equipe': { bloco: 'equipe', papelMinimo: 'dono' },
  'POST /api/equipe': { bloco: 'equipe', papelMinimo: 'dono' },
  'POST /api/equipe/:id/encerrar': { bloco: 'equipe', papelMinimo: 'dono' },
  'GET /api/ofertas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/ofertas/:id': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/ofertas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'PATCH /api/ofertas/:id': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/ofertas/:id/precos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/descontos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/descontos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'PATCH /api/descontos/:id': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/assinaturas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/assinaturas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/assinaturas/:id/trocar': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/assinaturas/:id/pausas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/assinaturas/:id/pausas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/categorias': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/categorias': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'PATCH /api/categorias/:id': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'DELETE /api/categorias/:id': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/lancamentos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/lancamentos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/regras-periodo': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/regras-periodo': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'PATCH /api/regras-periodo/:id': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/pausas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'PATCH /api/pausas/:id': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/cobrancas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/cobrancas/atrasos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/cobrancas/avulsas': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/cobrancas/:id/acordos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/cobrancas/:id/acordos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/cobrancas/:id/recebimentos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/cobrancas/:id/recebimentos/:recebimentoId/desfazer': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/cobrancas/:id/conferir-pendencia': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/demo/assinaturas': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/assinaturas/trocar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/assinaturas/sincronizar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/assinaturas/a-cobrar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/assinaturas/vinculo/:vinculoId': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/contas-pagar': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/contas-pagar': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'PATCH /api/contas-pagar/:id/recorrencia': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'POST /api/contas-pagar/:id/pagamentos': { bloco: 'dinheiro', papelMinimo: 'dono' },
  'GET /api/demo/contas-pagar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/contas-pagar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'PATCH /api/demo/contas-pagar/:id/recorrencia': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/contas-pagar/:id/pagamentos': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/contas-pagar/gerar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/cobrancas': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/cobrancas/em-aberto': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/demo/cobrancas/:id': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/cobrancas': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/cobrancas/gerar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/cobrancas/lembretes': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/cobrancas/:id/recebimentos': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/cobrancas/:id/cancelar': { bloco: 'dinheiro', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/agenda/semana': { bloco: 'agenda', papelMinimo: 'equipe' },
  'POST /api/agenda/compromissos': { bloco: 'agenda', papelMinimo: 'equipe' },
  'POST /api/agenda/compromissos/:id/cancelar': { bloco: 'agenda', papelMinimo: 'equipe' },
  'POST /api/agenda/compromissos/:id/remarcar': { bloco: 'agenda', papelMinimo: 'equipe' },
  'GET /api/presencas/preparo-dia': { bloco: 'presenca', papelMinimo: 'equipe' },
  'GET /api/presencas/sem-registro': { bloco: 'presenca', papelMinimo: 'dono' },
  'GET /api/presencas/visitantes/:id': { bloco: 'presenca', papelMinimo: 'dono' },
  'GET /api/presencas/compromissos/:id': { bloco: 'presenca', papelMinimo: 'equipe' },
  'GET /api/presencas/pessoas/:id/frequencia': { bloco: 'presenca', papelMinimo: 'equipe' },
  'GET /api/presencas/grupos/frequencia': { bloco: 'presenca', papelMinimo: 'equipe' },
  'GET /api/presencas/grupos/:id/frequencia': { bloco: 'presenca', papelMinimo: 'equipe' },
  'GET /api/fila/demo-marcacao': { bloco: 'presenca', papelMinimo: 'rahz', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/fila/:tipo': { bloco: 'nucleo', papelMinimo: 'equipe', porTipoFila: true },
  'POST /api/admin/agendador/disparar': { bloco: 'nucleo', papelMinimo: 'rahz', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/admin/operacao/erro-teste': { bloco: 'nucleo', papelMinimo: 'rahz', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/admin/operacao/erro-agendador-teste': { bloco: 'nucleo', papelMinimo: 'rahz', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/teste/papeis': { bloco: 'nucleo', papelMinimo: 'equipe', ambientes: ['teste'] },
  'GET /api/teste/papeis/dono': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['teste'] },
  'GET /api/demo/links': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/links': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'POST /api/demo/links/:id/revogar': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/retencao/pessoas/:pessoaId/respostas-saida': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/demo/retencao/pesquisas-saida': { bloco: 'pessoas', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/reputacao/avaliacoes': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/reputacao/campanha': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/reputacao/pedidos': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/reputacao/configuracao': { bloco: 'nucleo', papelMinimo: 'dono' },
  'PATCH /api/reputacao/configuracao': { bloco: 'nucleo', papelMinimo: 'rahz' },
  'GET /api/eventos': { bloco: 'nucleo', papelMinimo: 'equipe' },
  'GET /api/interessados': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados': { bloco: 'pessoas', papelMinimo: 'dono' },
  'GET /api/interessados/datas': { bloco: 'pessoas', papelMinimo: 'dono' },
  'GET /api/interessados/:id': { bloco: 'pessoas', papelMinimo: 'dono' },
  'PATCH /api/interessados/:id': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/experimental': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/respondido': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/pergunta-feita': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/perder': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/nao-interessado': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/voltar': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/usar-cadastro': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/interessados/:id/apagar': { bloco: 'pessoas', papelMinimo: 'dono' },
  'POST /api/eventos': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/eventos/opcoes': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/eventos/:id': { bloco: 'nucleo', papelMinimo: 'equipe' },
  'GET /api/eventos/:id/presenca': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/eventos/:id/convidar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/eventos/:id/inscricoes': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/eventos/inscricoes/:id/confirmar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/eventos/inscricoes/:id/cancelar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/eventos/inscricoes/:id/isentar': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/demo/eventos': { bloco: 'nucleo', papelMinimo: 'dono', ambientes: ['desenvolvimento', 'teste'] },
  'GET /api/atendimento/contatos': { bloco: 'nucleo', papelMinimo: 'dono' },
  'GET /api/pendentes': { bloco: 'nucleo', papelMinimo: 'dono' },
  'POST /api/pendentes/:fonte/:id/resolver': { bloco: 'nucleo', papelMinimo: 'dono' },
}

function classificacao(metodo: string, caminho: string, registro: Readonly<Record<string, unknown>> = CLASSIFICACAO_ROTAS): ClassificacaoRota | undefined {
  const chave = `${metodo === 'HEAD' ? 'GET' : metodo} ${caminho}`
  if (!Object.hasOwn(registro, chave)) return undefined
  const rota = registro[chave]
  if (!rota || typeof rota !== 'object') return undefined
  if (
    ('publica' in rota && rota.publica === true) ||
    ('autenticadaSemEspaco' in rota && rota.autenticadaSemEspaco === true) ||
    ('operadorRahz' in rota && rota.operadorRahz === true)
  ) {
    return 'motivo' in rota && typeof rota.motivo === 'string' && rota.motivo.trim() ? rota as ClassificacaoRota : undefined
  }
  if ('bloco' in rota && BLOCOS.includes(rota.bloco as BlocoId)
    && 'papelMinimo' in rota && PAPEIS_MEMBRO.includes(rota.papelMinimo as PapelMembro)) return rota as ClassificacaoRota
  return undefined
}

export function ehRotaPublicaApi(metodo: string, caminho: string): boolean {
  const rota = classificacao(metodo, caminho)
  return !!rota && 'publica' in rota
}

export function ehRotaSemEspacoAtivo(metodo: string, caminho: string): boolean {
  const rota = classificacao(metodo, caminho)
  return !!rota && 'autenticadaSemEspaco' in rota
}

export function ehRotaOperadorRahz(metodo: string, caminho: string): boolean {
  const rota = classificacao(metodo, caminho)
  return !!rota && 'operadorRahz' in rota
}

const ROTAS_LIBERADAS_SEM_SEGUNDO_FATOR = new Set([
  'GET /api/auth/sessao',
  'POST /api/auth/sair',
  'GET /api/auth/segundo-fator/estado',
  'POST /api/auth/segundo-fator/iniciar',
  'POST /api/auth/segundo-fator/confirmar',
])

export function ehRotaLiberadaSemSegundoFator(metodo: string, caminho: string): boolean {
  const chave = `${metodo === 'HEAD' ? 'GET' : metodo} ${caminho}`
  return ROTAS_LIBERADAS_SEM_SEGUNDO_FATOR.has(chave)
}

// Identidade do handler, não o caminho curinga: uma nova app.all('*') deve falhar.
const MIDDLEWARES_GLOBAIS = new WeakSet<object>([limitarWebhook, limitarLinkPublico])
export function declararMiddleware<E extends Env>(handler: MiddlewareHandler<E>): MiddlewareHandler<E> {
  MIDDLEWARES_GLOBAIS.add(handler)
  return handler
}

function ehMiddlewareDeclarado(rota: { method: string; handler?: unknown }): boolean {
  return rota.method === 'ALL' && typeof rota.handler === 'function' && MIDDLEWARES_GLOBAIS.has(rota.handler)
}

export function conferirCoberturaAutorizacao(rotas: ReadonlyArray<{ method: string; path: string; handler?: unknown }>, registro: Readonly<Record<string, unknown>> = CLASSIFICACAO_ROTAS): string[] {
  return [...new Set(rotas.filter((r) => !ehMiddlewareDeclarado(r) && !classificacao(r.method, r.path, registro))
    .map((r) => `${r.method} ${r.path}`))].sort()
}

// Usa o caminho realmente montado no Hono, incluindo parâmetros e subrotas.
export function criarAutorizarRota(
  executarTransacaoUsuario: ExecutorTransacaoUsuarioAutorizacao = comTransacaoUsuario,
): MiddlewareHandler<{ Bindings: Bindings }> {
  return async (c, next) => {
    const rota = classificacao(c.req.method, routePath(c, -1))
    if (!rota) {
      if (c.req.matchedRoutes.every(ehMiddlewareDeclarado)) return next()
      c.header('Cache-Control', 'no-store')
      return c.json({ error: { code: 'FORBIDDEN', message: 'Rota sem autorização declarada.' } }, 403)
    }
    if ('operadorRahz' in rota) {
      c.header('Cache-Control', 'no-store')
      if (rota.ambientes && !rota.ambientes.includes(c.env?.AMBIENTE ?? '')) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
      }
      const sessao = (c as { get: (k: string) => unknown }).get('sessao') as
        | { usuario?: { id?: string } }
        | undefined
      const usuarioId = sessao?.usuario?.id
      if (!usuarioId) {
        return c.json({ error: { code: 'UNAUTHENTICATED', message: 'Sessão necessária para continuar.' } }, 401)
      }
      const ehOperador = await executarTransacaoUsuario(c.env, usuarioId, verificarOperadorRahzNoBanco)
      if (!ehOperador) {
        return c.json(
          { error: { code: 'FORBIDDEN', message: 'Acesso restrito a operadores da Rahz.' } },
          403,
        )
      }
      return next()
    }
    if (!('papelMinimo' in rota)) return next()
    let autorizacao = rota
    if (rota.porTipoFila) {
      const tipo = c.req.path.split('/').at(-1) ?? ''
      const definicao = obterAutorizacaoTipoFila(tipo)
      if (!definicao) return c.json({ error: { code: 'NOT_FOUND', message: 'Tipo de fila não encontrado.' } }, 404)
      autorizacao = definicao
    }
    if (autorizacao.ambientes && !autorizacao.ambientes.includes(c.env?.AMBIENTE ?? '')) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } }, 404)
    }
    const negacaoBloco = await exigirBloco(autorizacao.bloco)(c, async () => undefined)
    if (negacaoBloco) return negacaoBloco
    return exigirPapel(autorizacao.papelMinimo)(c, next)
  }
}

export const autorizarRota: MiddlewareHandler<{ Bindings: Bindings }> = criarAutorizarRota()
