-- RET.1: funções estreitas SECURITY DEFINER para a receita retencao.cuidado (app_sistema)
-- e atualização do fluxo LGPD (privado.previa_titular e privado.apagar_dados_titular_bloco)
-- para incluir mensagens de automações ligadas à pessoa alvo (clienteId).
-- Consultam apenas uma pessoa do espaço ativo (app.espaco_id), sem conceder SELECT direto a app_sistema
-- em public.vinculos, public.presencas, public.pessoas ou public.relacoes.

-- 1) Vínculos da pessoa no espaço ativo com suas pausas ativas (só IDs e datas, sem motivo nem valor).
CREATE FUNCTION privado.vinculos_e_pausas_pessoa_sistema(p_pessoa_id uuid)
RETURNS TABLE (
  vinculo_id uuid,
  grupo_id uuid,
  inicio_em date,
  fim_em date,
  pausas jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_pessoa_id IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_espaco IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    v.id AS vinculo_id,
    v.grupo_id,
    v.inicio_em,
    v.fim_em,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'inicio', pg_catalog.to_char(pa.inicio, 'YYYY-MM-DD'),
            'fim', pg_catalog.to_char(pa.fim, 'YYYY-MM-DD')
          )
          ORDER BY pa.inicio, pa.fim
        )
        FROM public.assinaturas a
        INNER JOIN public.pausas pa
          ON pa.espaco_id = a.espaco_id
         AND pa.assinatura_id = a.id
        WHERE a.espaco_id = v.espaco_id
          AND a.vinculo_id = v.id
          AND pa.ativa
      ),
      '[]'::jsonb
    ) AS pausas
  FROM public.vinculos v
  WHERE v.espaco_id = v_espaco
    AND v.pessoa_id = p_pessoa_id
  ORDER BY v.inicio_em, v.id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.vinculos_e_pausas_pessoa_sistema(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.vinculos_e_pausas_pessoa_sistema(uuid) TO app_sistema;
--> statement-breakpoint
-- 2) Marcações da pessoa nos compromissos informados (mesma regra da PRE.7, incluindo experimentais/visitantes).
-- Nunca devolve nome de visitante, observação ou dados de outras pessoas.
CREATE FUNCTION privado.marcacoes_pessoa_sistema(
  p_pessoa_id uuid,
  p_compromissos_ids uuid[]
)
RETURNS TABLE (
  compromisso_id uuid,
  situacao text,
  so_nao_regulares boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_pessoa_id IS NULL OR p_compromissos_ids IS NULL OR pg_catalog.cardinality(p_compromissos_ids) = 0 THEN
    RETURN;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_espaco IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH marcacoes AS (
    SELECT pa.compromisso_id, pa.pessoa_id, pa.situacao::text AS situacao
    FROM public.presenca_atual pa
    WHERE pa.espaco_id = v_espaco
      AND pa.compromisso_id = ANY(p_compromissos_ids)
    UNION ALL
    SELECT p.compromisso_id, pl.pessoa_id, 'experimental'::text AS situacao
    FROM public.presencas p
    LEFT JOIN public.presencas_ligacoes pl
      ON pl.espaco_id = p.espaco_id
     AND pl.presenca_id = p.id
    WHERE p.espaco_id = v_espaco
      AND p.compromisso_id = ANY(p_compromissos_ids)
      AND p.oportunidade_id IS NOT NULL
      AND p.situacao = 'falta'
  ),
  da_pessoa AS (
    SELECT DISTINCT ON (m.compromisso_id)
      m.compromisso_id,
      m.situacao
    FROM marcacoes m
    WHERE m.pessoa_id = p_pessoa_id
    -- Marcação regular vence sobre experimental, como no PRE.7.
    ORDER BY m.compromisso_id, (m.situacao = 'experimental') ASC
  ),
  resumo_compromisso AS (
    SELECT
      m.compromisso_id,
      (
        pg_catalog.count(*) > 0
        AND pg_catalog.count(*) FILTER (WHERE m.situacao IN ('presente', 'falta', 'falta_justificada')) = 0
      ) AS so_nao_regulares
    FROM marcacoes m
    GROUP BY m.compromisso_id
  )
  SELECT
    c.id AS compromisso_id,
    dp.situacao,
    COALESCE(rc.so_nao_regulares, false) AS so_nao_regulares
  FROM pg_catalog.unnest(p_compromissos_ids) AS c(id)
  LEFT JOIN da_pessoa dp ON dp.compromisso_id = c.id
  LEFT JOIN resumo_compromisso rc ON rc.compromisso_id = c.id
  WHERE dp.situacao IS NOT NULL OR COALESCE(rc.so_nao_regulares, false);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.marcacoes_pessoa_sistema(uuid, uuid[])
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.marcacoes_pessoa_sistema(uuid, uuid[]) TO app_sistema;
--> statement-breakpoint
-- 3) Contato principal da pessoa no espaço ativo (só IDs, nomes, telefones e data de nascimento necessários para prévia e preparo).
CREATE FUNCTION privado.contato_principal_pessoa_sistema(p_pessoa_id uuid)
RETURNS TABLE (
  pessoa_id uuid,
  pessoa_nome text,
  pessoa_telefone text,
  pessoa_data_nascimento date,
  tem_responsaveis boolean,
  contato_id uuid,
  contato_nome text,
  contato_telefone text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_pessoa_id IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_espaco IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id AS pessoa_id,
    p.nome AS pessoa_nome,
    p.telefone AS pessoa_telefone,
    p.data_nascimento AS pessoa_data_nascimento,
    EXISTS (
      SELECT 1
      FROM public.relacoes r_any
      WHERE r_any.espaco_id = v_espaco
        AND r_any.pessoa_id = p.id
    ) AS tem_responsaveis,
    resp.id AS contato_id,
    resp.nome AS contato_nome,
    resp.telefone AS contato_telefone
  FROM public.pessoas p
  LEFT JOIN LATERAL (
    SELECT rp.id, rp.nome, rp.telefone
    FROM public.relacoes r
    INNER JOIN public.pessoas rp
      ON rp.espaco_id = r.espaco_id
     AND rp.id = r.relacionada_id
    WHERE r.espaco_id = v_espaco
      AND r.pessoa_id = p.id
      AND r.contato_principal
    ORDER BY r.criado_em ASC, r.id ASC
    LIMIT 1
  ) resp ON true
  WHERE p.espaco_id = v_espaco
    AND p.id = p_pessoa_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.contato_principal_pessoa_sistema(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.contato_principal_pessoa_sistema(uuid) TO app_sistema;
--> statement-breakpoint
-- 4) Descarta mensagens de cuidado anteriores ainda preparadas da mesma criança no espaço ativo,
-- na mesma transação em que uma nova mensagem de cuidado é preparada (sem tocar em irmãos).
CREATE FUNCTION privado.descartar_cuidado_preparado_anterior_sistema(
  p_pessoa_id uuid,
  p_exceto_execucao_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_descartadas integer := 0;
BEGIN
  IF p_pessoa_id IS NULL OR p_exceto_execucao_id IS NULL THEN
    RETURN 0;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN 0;
  END;

  IF v_espaco IS NULL THEN
    RETURN 0;
  END IF;

  UPDATE public.mensagens m
  SET situacao = 'descartada',
      motivo_regra = 'Substituída por nova mensagem de cuidado.'
  WHERE m.espaco_id = v_espaco
    AND m.origem_bloco = 'automacoes'
    AND m.modelo_chave = 'cuidado'
    AND m.canal = 'whatsapp_assistido'
    AND m.situacao = 'preparada'
    AND m.origem_id <> p_exceto_execucao_id
    AND EXISTS (
      SELECT 1
      FROM public.execucoes ex
      WHERE ex.espaco_id = m.espaco_id
        AND ex.id = m.origem_id
        AND ex.resultado ->> 'clienteId' = p_pessoa_id::text
    );

  GET DIAGNOSTICS v_descartadas = ROW_COUNT;
  RETURN v_descartadas;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.descartar_cuidado_preparado_anterior_sistema(uuid, uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.descartar_cuidado_preparado_anterior_sistema(uuid, uuid) TO app_sistema;
--> statement-breakpoint
-- 5) LGPD sobre COM.7 (0164): preserva tudo o que previa_titular e apagar_dados_titular_bloco já fazem
-- e inclui mensagens de 'automacoes' cuja execução aponta para a pessoa apagada (resultado ->> 'clienteId'),
-- sem contar duas vezes quando a própria pessoa é o destinatário (aluno adulto).
CREATE OR REPLACE FUNCTION privado.previa_titular(p uuid, nome_confirmado text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := privado.espaco_titular(); n text; dia date; impedimento text; contagens jsonb;
BEGIN
  IF nome_confirmado IS NOT NULL THEN
    SELECT nome INTO n FROM public.pessoas WHERE espaco_id = e AND id = p FOR UPDATE;
  ELSE
    SELECT nome INTO n FROM public.pessoas WHERE espaco_id = e AND id = p;
  END IF;
  IF n IS NULL THEN RETURN NULL; END IF;
  IF nome_confirmado IS NOT NULL AND nome_confirmado IS DISTINCT FROM n THEN
    RETURN pg_catalog.jsonb_build_object('erro', 'NOME_DIVERGENTE');
  END IF;
  IF nome_confirmado IS NOT NULL THEN
    PERFORM 1 FROM public.pessoas filho WHERE filho.espaco_id = e AND filho.id IN (
      SELECT r.pessoa_id FROM public.relacoes r WHERE r.espaco_id = e AND r.relacionada_id = p
    ) ORDER BY filho.id FOR UPDATE;
    PERFORM 1 FROM public.assinaturas a WHERE a.espaco_id = e AND a.pagador_id = p ORDER BY a.id FOR UPDATE;
    PERFORM 1
    FROM public.cobrancas c
    WHERE c.espaco_id = e
      AND (
        c.pagador_id = p
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE ci.espaco_id = e
            AND ci.cobranca_id = c.id
            AND v.pessoa_id = p
        )
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
          WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
        )
      )
    ORDER BY c.id
    FOR UPDATE;
  END IF;
  SELECT (pg_catalog.now() AT TIME ZONE fuso)::date INTO dia FROM public.espacos WHERE id = e;
  IF EXISTS (SELECT 1 FROM public.relacoes r JOIN public.vinculos v ON v.espaco_id = r.espaco_id AND v.pessoa_id = r.pessoa_id
    WHERE r.espaco_id = e AND r.relacionada_id = p AND v.inicio_em <= dia AND (v.fim_em IS NULL OR v.fim_em > dia)) THEN
    impedimento := 'Primeiro troque o responsável dos filhos ou apague os filhos';
  ELSIF EXISTS (
    SELECT 1
    FROM public.assinaturas a
    JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
    WHERE a.espaco_id = e
      AND a.pagador_id = p
      AND v.pessoa_id <> p
      AND (a.fim_em IS NULL OR a.fim_em > dia)
  ) THEN
    impedimento := 'Primeiro troque o pagador das assinaturas';
  ELSIF EXISTS (
    SELECT 1
    FROM public.cobrancas c
    WHERE c.espaco_id = e
      AND c.situacao IN ('aberta', 'parcial')
      AND (
        c.pagador_id = p
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE ci.espaco_id = e
            AND ci.cobranca_id = c.id
            AND v.pessoa_id = p
        )
        OR EXISTS (
          SELECT 1
          FROM public.cobranca_itens ci
          JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
          WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
        )
      )
  ) THEN
    impedimento := 'Primeiro resolva as cobranças em aberto';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
    'cadastro', 1,
    'relacoes', (SELECT count(*) FROM public.relacoes WHERE espaco_id = e AND (pessoa_id = p OR relacionada_id = p)),
    'vinculos', (SELECT count(*) FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p),
    'observacoes', (SELECT count(*) FROM public.observacoes WHERE espaco_id = e AND pessoa_id = p),
    'leituras_saude', (SELECT count(*) FROM public.leituras_saude l JOIN public.observacoes o ON o.espaco_id = l.espaco_id AND o.id = l.observacao_id WHERE o.espaco_id = e AND o.pessoa_id = p),
    'presencas', (
      SELECT count(*) FROM public.presencas pr
      WHERE pr.espaco_id = e
        AND (
          pr.pessoa_id = p
          OR EXISTS (
            SELECT 1 FROM public.presencas_ligacoes pl
            WHERE pl.espaco_id = e AND pl.presenca_id = pr.id AND pl.pessoa_id = p
          )
        )
    ),
    'progressoes', (SELECT count(*) FROM public.progressoes WHERE espaco_id = e AND pessoa_id = p),
    'itens_elegibilidade', (SELECT count(*) FROM public.listas_elegibilidade_itens WHERE espaco_id = e AND pessoa_id = p),
    'aceites', (SELECT count(*) FROM public.aceites WHERE espaco_id = e AND (em_nome_de = p OR aceito_por = p)),
    'contratos_equipe', (SELECT count(*) FROM public.contratos_equipe WHERE espaco_id = e AND pessoa_id = p),
    'alocacoes', (SELECT count(*) FROM public.alocacoes WHERE espaco_id = e AND pessoa_id = p),
    'assinaturas', (SELECT count(*) FROM public.assinaturas a WHERE a.espaco_id = e AND (a.pagador_id = p OR a.vinculo_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p))),
    'pausas', (
      SELECT count(*)
      FROM public.pausas pa
      JOIN public.assinaturas a ON a.espaco_id = pa.espaco_id AND a.id = pa.assinatura_id
      WHERE pa.espaco_id = e
        AND (
          a.pagador_id = p
          OR a.vinculo_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p)
        )
    ),
    'cobrancas', (
      SELECT count(*)
      FROM public.cobrancas c
      WHERE c.espaco_id = e
        AND (
          c.pagador_id = p
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND v.pessoa_id = p
          )
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
          )
        )
    ),
    'cobranca_itens', (
      SELECT count(*)
      FROM public.cobranca_itens ci
      JOIN public.cobrancas c ON c.espaco_id = ci.espaco_id AND c.id = ci.cobranca_id
      WHERE ci.espaco_id = e
        AND (
          c.pagador_id = p
          OR ci.assinatura_id IN (
            SELECT a.id
            FROM public.assinaturas a
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE a.espaco_id = e AND v.pessoa_id = p
          )
          OR (
            ci.referencia_tipo = 'inscricao_evento'
            AND ci.referencia_id IN (SELECT i.id FROM public.inscricoes i WHERE i.espaco_id = e AND i.pessoa_id = p)
          )
        )
    ),
    'recebimentos', (
      SELECT count(*)
      FROM public.recebimentos r
      JOIN public.cobrancas c ON c.espaco_id = r.espaco_id AND c.id = r.cobranca_id
      WHERE r.espaco_id = e
        AND (
          c.pagador_id = p
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND v.pessoa_id = p
          )
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
          )
        )
    ),
    'acordos', (
      SELECT count(*)
      FROM public.acordos ac
      JOIN public.cobrancas c ON c.espaco_id = ac.espaco_id AND c.id = ac.cobranca_id
      WHERE ac.espaco_id = e
        AND (
          ac.pagador_id = p
          OR c.pagador_id = p
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.assinaturas a ON a.espaco_id = ci.espaco_id AND a.id = ci.assinatura_id
            JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND v.pessoa_id = p
          )
          OR EXISTS (
            SELECT 1
            FROM public.cobranca_itens ci
            JOIN public.inscricoes i ON i.espaco_id = ci.espaco_id AND i.id = ci.referencia_id
            WHERE ci.espaco_id = e AND ci.cobranca_id = c.id AND ci.referencia_tipo = 'inscricao_evento' AND i.pessoa_id = p
          )
        )
    ),
    'contas_pagar', (SELECT count(*) FROM public.contas_pagar WHERE espaco_id = e AND favorecido_pessoa_id = p),
    'pagamentos', (SELECT count(*) FROM public.pagamentos pg JOIN public.contas_pagar cp ON cp.espaco_id = pg.espaco_id AND cp.id = pg.conta_id WHERE cp.espaco_id = e AND cp.favorecido_pessoa_id = p),
    'mensagens', (
      SELECT count(*)
      FROM public.mensagens m
      WHERE m.espaco_id = e
        AND (
          m.pessoa_id = p
          OR (
            m.origem_bloco = 'retencao'
            AND m.origem_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p)
          )
          OR (
            m.origem_bloco = 'automacoes'
            AND EXISTS (
              SELECT 1
              FROM public.execucoes ex
              WHERE ex.espaco_id = e
                AND ex.id = m.origem_id
                AND ex.resultado ->> 'clienteId' = p::text
            )
          )
        )
    ),
    'janelas_whatsapp', (
      SELECT count(*)
      FROM public.janelas_whatsapp j
      JOIN public.pessoas ps ON ps.espaco_id = j.espaco_id AND privado.telefone_whatsapp(ps.telefone) = j.telefone
      WHERE j.espaco_id = e AND ps.id = p
    ),
    'preferencias_envio', (SELECT count(*) FROM public.preferencias_envio WHERE espaco_id = e AND pessoa_id = p),
    'contatos_recebidos', (
      SELECT count(*)
      FROM public.contatos_recebidos cr
      WHERE cr.espaco_id = e
        AND (
          cr.pessoa_id = p
          OR (
            cr.pessoa_id IS NULL
            AND cr.telefone = (
              SELECT privado.telefone_whatsapp(ps.telefone)
              FROM public.pessoas ps
              WHERE ps.espaco_id = e AND ps.id = p
            )
          )
        )
    ),
    'riscos', (SELECT count(*) FROM public.riscos WHERE espaco_id = e AND pessoa_id = p),
    'riscos_financeiros', (SELECT count(*) FROM public.riscos_financeiros WHERE espaco_id = e AND pessoa_id = p),
    'inscricoes', (SELECT count(*) FROM public.inscricoes WHERE espaco_id = e AND pessoa_id = p),
    'respostas_saida', (SELECT count(*) FROM public.respostas_saida WHERE espaco_id = e AND pessoa_id = p),
    'pedidos_avaliacao', (SELECT count(*) FROM public.pedidos_avaliacao WHERE espaco_id = e AND pessoa_id = p),
    'avaliacoes', (
      SELECT count(*)
      FROM public.avaliacoes a
      WHERE a.espaco_id = e
        AND (
          a.pessoa_id = p
          OR a.pedido_id IN (
            SELECT pa.id FROM public.pedidos_avaliacao pa WHERE pa.espaco_id = e AND pa.pessoa_id = p
          )
        )
    ),
    'oportunidades', (SELECT count(*) FROM privado.oportunidades_titular(p)),
    'eventos', (SELECT count(*) FROM public.eventos WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)))),
    'links', (
      SELECT count(*)
      FROM public.links_acesso l
      WHERE l.espaco_id = e
        AND (
          l.pessoa_id = p
          OR (
            l.finalidade = 'pesquisa_saida'
            AND l.alvo_id IN (SELECT v.id FROM public.vinculos v WHERE v.espaco_id = e AND v.pessoa_id = p)
          )
          OR (
            l.finalidade = 'avaliacao'
            AND l.alvo_id IN (SELECT pa.id FROM public.pedidos_avaliacao pa WHERE pa.espaco_id = e AND pa.pessoa_id = p)
          )
        )
    ),
    'linhas_importacao', (SELECT count(*) FROM privado.linhas_importacao_titular(p))
  ) INTO contagens;
  IF nome_confirmado IS NOT NULL AND impedimento IS NULL THEN
    PERFORM pg_catalog.set_config('app.titular_confirmado', p::text, true);
  END IF;
  RETURN pg_catalog.jsonb_build_object('nome', n, 'contagens', contagens, 'impedimento', impedimento);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.previa_titular(uuid, text)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.previa_titular(uuid, text) TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.apagar_dados_titular_bloco(p uuid, bloco text, pedido uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e uuid := privado.espaco_titular();
  dia date;
  v_presencas_ligadas uuid[];
  v_pedidos_avaliacao uuid[];
  v_oportunidades uuid[];
BEGIN
  IF NULLIF(pg_catalog.current_setting('app.titular_confirmado', true), '')::uuid IS DISTINCT FROM p
    OR NOT EXISTS (SELECT 1 FROM public.pedidos_titular WHERE espaco_id = e AND id = pedido AND tipo = 'exclusao'
      AND feito_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid AND feito_em = pg_catalog.now()) THEN
    RAISE EXCEPTION 'Confirmação necessária' USING ERRCODE = '42501';
  END IF;
  CASE bloco
  WHEN 'reputacao' THEN
    SELECT COALESCE(array_agg(id), ARRAY[]::uuid[])
      INTO v_pedidos_avaliacao
    FROM public.pedidos_avaliacao
    WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.avaliacoes
      WHERE espaco_id = e
        AND (
          pessoa_id = p
          OR pedido_id = ANY(v_pedidos_avaliacao)
        );
    DELETE FROM public.pedidos_avaliacao
      WHERE espaco_id = e
        AND (
          pessoa_id = p
          OR id = ANY(v_pedidos_avaliacao)
        );
    DELETE FROM public.links_acesso
      WHERE espaco_id = e
        AND finalidade = 'avaliacao'
        AND (
          pessoa_id = p
          OR alvo_id = ANY(v_pedidos_avaliacao)
        );
  WHEN 'nucleo' THEN
    UPDATE public.eventos SET pessoa_id = NULL, dados = '{}'::jsonb, alvo_id = pedido, alvo_tipo = 'pedido_titular'
      WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)));
    DELETE FROM public.links_acesso WHERE espaco_id = e AND pessoa_id = p;
    UPDATE public.importacoes SET linhas = '[]'::jsonb, arquivo = 'Dados removidos a pedido do titular', situacao = 'concluida', resumo = '{}'::jsonb
      WHERE espaco_id = e AND id IN (SELECT importacao_id FROM privado.linhas_importacao_titular(p));
  WHEN 'comunicacao' THEN
    DELETE FROM public.preferencias_envio WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.mensagens m
      WHERE m.espaco_id = e
        AND (
          m.pessoa_id = p
          OR (
            m.origem_bloco = 'automacoes'
            AND EXISTS (
              SELECT 1
              FROM public.execucoes ex
              WHERE ex.espaco_id = e
                AND ex.id = m.origem_id
                AND ex.resultado ->> 'clienteId' = p::text
            )
          )
        );
    DELETE FROM public.janelas_whatsapp WHERE espaco_id = e
      AND telefone = (SELECT privado.telefone_whatsapp(ps.telefone) FROM public.pessoas ps WHERE ps.espaco_id = e AND ps.id = p);
  WHEN 'retencao' THEN
    DELETE FROM public.respostas_saida
      WHERE espaco_id = e
        AND (pessoa_id = p OR vinculo_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p));
    DELETE FROM public.links_acesso
      WHERE espaco_id = e
        AND finalidade = 'pesquisa_saida'
        AND alvo_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.mensagens
      WHERE espaco_id = e
        AND origem_bloco = 'retencao'
        AND origem_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.riscos WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.riscos_financeiros WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'documentos' THEN
    DELETE FROM public.aceites WHERE espaco_id = e AND (em_nome_de = p OR aceito_por = p);
  WHEN 'presenca' THEN
    SELECT COALESCE(array_agg(presenca_id), ARRAY[]::uuid[])
      INTO v_presencas_ligadas
    FROM public.presencas_ligacoes
    WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.presencas_ligacoes WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.presencas
    WHERE espaco_id = e
      AND (pessoa_id = p OR id = ANY(v_presencas_ligadas));
  WHEN 'niveis' THEN
    DELETE FROM public.listas_elegibilidade_itens WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.progressoes WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'equipe' THEN
    DELETE FROM public.alocacoes WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.contratos_equipe WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'dinheiro' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(e::text, 1313));
    UPDATE public.contas_pagar SET favorecido_pessoa_id = NULL,
      favorecido_texto = 'Dados removidos a pedido do titular', descricao = NULL, recorrente = false
      WHERE espaco_id = e AND favorecido_pessoa_id = p;
    SELECT (pg_catalog.now() AT TIME ZONE fuso)::date INTO dia FROM public.espacos WHERE id = e;
    UPDATE public.acordos
      SET pagador_id = NULL
      WHERE espaco_id = e
        AND pagador_id = p;
    UPDATE public.cobrancas
      SET pagador_id = NULL
      WHERE espaco_id = e
        AND pagador_id = p
        AND situacao IN ('paga', 'cancelada');
    UPDATE public.cobranca_itens
      SET assinatura_id = NULL
      WHERE espaco_id = e
        AND assinatura_id IN (
          SELECT a.id
          FROM public.assinaturas a
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE a.espaco_id = e
            AND v.pessoa_id = p
        );
    UPDATE public.pausas
      SET motivo = NULL,
          ativa = false,
          assinatura_id = NULL
      WHERE espaco_id = e
        AND assinatura_id IN (
          SELECT a.id
          FROM public.assinaturas a
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE a.espaco_id = e
            AND v.pessoa_id = p
        );
    UPDATE public.assinaturas
      SET assinatura_anterior_id = NULL
      WHERE espaco_id = e
        AND assinatura_anterior_id IN (
          SELECT a.id
          FROM public.assinaturas a
          JOIN public.vinculos v ON v.espaco_id = a.espaco_id AND v.id = a.vinculo_id
          WHERE a.espaco_id = e
            AND v.pessoa_id = p
        );
    DELETE FROM public.assinaturas
      WHERE espaco_id = e
        AND vinculo_id IN (SELECT id FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p);
    UPDATE public.assinaturas
      SET pagador_id = NULL
      WHERE espaco_id = e
        AND pagador_id = p
        AND fim_em IS NOT NULL
        AND fim_em <= dia;
  WHEN 'eventos' THEN
    -- A cobrança fica (é registro financeiro), sem apontar para a inscrição apagada e sem o nome na descrição.
    UPDATE public.cobranca_itens
      SET descricao = 'Dados removidos a pedido do titular', referencia_tipo = NULL, referencia_id = NULL
      WHERE espaco_id = e
        AND referencia_tipo = 'inscricao_evento'
        AND referencia_id IN (SELECT id FROM public.inscricoes WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.inscricoes WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'atendimento' THEN
    DELETE FROM public.contatos_recebidos cr
    WHERE cr.espaco_id = e
      AND (
        cr.pessoa_id = p
        OR (
          cr.pessoa_id IS NULL
          AND cr.telefone = (
            SELECT privado.telefone_whatsapp(ps.telefone)
            FROM public.pessoas ps
            WHERE ps.espaco_id = e AND ps.id = p
          )
        )
      );
  WHEN 'vendas' THEN
    SELECT COALESCE(array_agg(o.id), ARRAY[]::uuid[]) INTO v_oportunidades FROM privado.oportunidades_titular(p) o(id);
    PERFORM privado.apagar_oportunidades(e, v_oportunidades);
  WHEN 'pessoas' THEN
    DELETE FROM public.leituras_saude WHERE espaco_id = e AND observacao_id IN (SELECT id FROM public.observacoes WHERE espaco_id = e AND pessoa_id = p);
    DELETE FROM public.observacoes WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.vinculos WHERE espaco_id = e AND pessoa_id = p;
    DELETE FROM public.relacoes WHERE espaco_id = e AND (pessoa_id = p OR relacionada_id = p);
    DELETE FROM public.pessoas WHERE espaco_id = e AND id = p;
    PERFORM pg_catalog.set_config('app.titular_confirmado', '', true);
  ELSE RAISE EXCEPTION 'Bloco inválido' USING ERRCODE = '22023';
  END CASE;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.apagar_dados_titular_bloco(uuid, text, uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.apagar_dados_titular_bloco(uuid, text, uuid) TO app_usuario;
