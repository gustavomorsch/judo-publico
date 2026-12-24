-- RET.2: RLS, permissões mínimas, funções estreitas da rotina e inclusão dos riscos no fluxo LGPD do titular.
-- riscos (frequência): dono e rahz leem tudo; a equipe lê só pessoas das turmas em que é titular.
-- riscos_financeiros (atraso): só quem pode ver dinheiro. Ninguém grava pela sessão; só a rotina (app_sistema).
ALTER TABLE public.riscos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.riscos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE POLICY riscos_select ON public.riscos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_acessar_pessoa(pessoa_id, true)
  );
--> statement-breakpoint
CREATE POLICY riscos_sistema_select ON public.riscos
  FOR SELECT TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY riscos_sistema_insert ON public.riscos
  FOR INSERT TO app_sistema
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY riscos_sistema_update ON public.riscos
  FOR UPDATE TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid)
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT ON TABLE public.riscos TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.riscos TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER riscos_espaco_fixo
  BEFORE UPDATE ON public.riscos
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER riscos_atualizado_em
  BEFORE UPDATE ON public.riscos
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
ALTER TABLE public.riscos_financeiros ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.riscos_financeiros FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE POLICY riscos_financeiros_select ON public.riscos_financeiros
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY riscos_financeiros_sistema_select ON public.riscos_financeiros
  FOR SELECT TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY riscos_financeiros_sistema_insert ON public.riscos_financeiros
  FOR INSERT TO app_sistema
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY riscos_financeiros_sistema_update ON public.riscos_financeiros
  FOR UPDATE TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid)
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT ON TABLE public.riscos_financeiros TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.riscos_financeiros TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER riscos_financeiros_espaco_fixo
  BEFORE UPDATE ON public.riscos_financeiros
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER riscos_financeiros_atualizado_em
  BEFORE UPDATE ON public.riscos_financeiros
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- obterReferenciasEmAtrasoNoBanco (DIN.9) segue parcelas até a cobrança original. A rotina recebe só as colunas usadas,
-- sem pagador, autor nem datas do acordo.
CREATE POLICY acordos_select_sistema ON public.acordos
  FOR SELECT TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT (espaco_id, cobranca_id, tipo, detalhes) ON TABLE public.acordos TO app_sistema;
--> statement-breakpoint
-- Períodos de vínculo, desde p_desde, de quem tem vínculo ativo em p_hoje: só IDs e datas, sem nome nem motivo de saída.
CREATE FUNCTION privado.vinculos_ativos_retencao_sistema(p_hoje date, p_desde date)
RETURNS TABLE (vinculo_id uuid, pessoa_id uuid, grupo_id uuid, inicio_em date, fim_em date)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT v.id, v.pessoa_id, v.grupo_id, v.inicio_em, v.fim_em
  FROM public.vinculos v
  WHERE v.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND (v.fim_em IS NULL OR v.fim_em > p_desde)
    AND EXISTS (
      SELECT 1 FROM public.vinculos a
      WHERE a.espaco_id = v.espaco_id
        AND a.pessoa_id = v.pessoa_id
        AND a.inicio_em <= p_hoje
        AND (a.fim_em IS NULL OR a.fim_em > p_hoje)
    )
  ORDER BY v.pessoa_id, v.inicio_em, v.id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.vinculos_ativos_retencao_sistema(date, date)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.vinculos_ativos_retencao_sistema(date, date) TO app_sistema;
--> statement-breakpoint
-- Marcações atuais no período, uma linha por pessoa ({compromisso: situação}). A linha sem pessoa lista os compromissos que só têm visitante ou experimental. Nunca devolve nome de visitante.
CREATE FUNCTION privado.marcacoes_retencao_sistema(p_inicio date, p_fim date)
RETURNS TABLE (pessoa_id uuid, marcacoes jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH marcas AS (
    SELECT m.compromisso_id, m.pessoa_id, m.situacao
    FROM public.presenca_atual m
    JOIN public.compromissos c ON c.espaco_id = m.espaco_id AND c.id = m.compromisso_id
    WHERE m.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND c.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
      AND c.dia BETWEEN p_inicio AND p_fim
  )
  SELECT m.pessoa_id, pg_catalog.jsonb_object_agg(m.compromisso_id, m.situacao)
  FROM marcas m
  WHERE m.pessoa_id IS NOT NULL
  GROUP BY m.pessoa_id
  UNION ALL
  SELECT NULL::uuid, pg_catalog.jsonb_object_agg(s.compromisso_id, 'visitante')
  FROM (
    SELECT m.compromisso_id
    FROM marcas m
    GROUP BY m.compromisso_id
    HAVING pg_catalog.bool_and(m.situacao IN ('visitante', 'experimental'))
  ) s
  HAVING count(*) > 0
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.marcacoes_retencao_sistema(date, date)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.marcacoes_retencao_sistema(date, date) TO app_sistema;
--> statement-breakpoint
-- Pausas ativas (DIN.11) por vínculo no período: só datas, sem motivo nem valor.
CREATE FUNCTION privado.pausas_retencao_sistema(p_inicio date, p_fim date)
RETURNS TABLE (vinculo_id uuid, inicio date, fim date)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT a.vinculo_id, p.inicio, p.fim
  FROM public.pausas p
  JOIN public.assinaturas a ON a.espaco_id = p.espaco_id AND a.id = p.assinatura_id
  WHERE p.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND p.ativa
    AND p.inicio <= p_fim
    AND p.fim >= p_inicio
  ORDER BY a.vinculo_id, p.inicio
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.pausas_retencao_sistema(date, date)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.pausas_retencao_sistema(date, date) TO app_sistema;
--> statement-breakpoint
-- RET.2 sobre COM.2 (0113): riscos entram na prévia, no resumo e na exclusão LGPD do titular.
CREATE OR REPLACE FUNCTION privado.fixar_pedido_titular() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'app_usuario' THEN
    NEW.feito_por := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  END IF;
  NEW.feito_em := pg_catalog.now();
  NEW.criado_em := NEW.feito_em;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(NEW.resumo) r
    WHERE r.key NOT IN (
      'cadastro', 'relacoes', 'vinculos', 'observacoes', 'leituras_saude', 'presencas',
      'progressoes', 'aceites', 'contratos_equipe', 'alocacoes', 'assinaturas', 'pausas',
      'cobrancas', 'cobranca_itens', 'recebimentos', 'acordos', 'contas_pagar', 'pagamentos',
      'mensagens', 'riscos', 'riscos_financeiros', 'eventos', 'links', 'linhas_importacao'
    )
    OR pg_catalog.jsonb_typeof(r.value) <> 'number' OR r.value::text !~ '^[0-9]+$') THEN
    RAISE EXCEPTION 'Resumo de pedido inválido' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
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
        )
    ),
    'contas_pagar', (SELECT count(*) FROM public.contas_pagar WHERE espaco_id = e AND favorecido_pessoa_id = p),
    'pagamentos', (SELECT count(*) FROM public.pagamentos pg JOIN public.contas_pagar cp ON cp.espaco_id = pg.espaco_id AND cp.id = pg.conta_id WHERE cp.espaco_id = e AND cp.favorecido_pessoa_id = p),
    'mensagens', (SELECT count(*) FROM public.mensagens WHERE espaco_id = e AND pessoa_id = p),
    'riscos', (SELECT count(*) FROM public.riscos WHERE espaco_id = e AND pessoa_id = p),
    'riscos_financeiros', (SELECT count(*) FROM public.riscos_financeiros WHERE espaco_id = e AND pessoa_id = p),
    'eventos', (SELECT count(*) FROM public.eventos WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)))),
    'links', (SELECT count(*) FROM public.links_acesso WHERE espaco_id = e AND pessoa_id = p),
    'linhas_importacao', (SELECT count(*) FROM privado.linhas_importacao_titular(p))
  ) INTO contagens;
  IF nome_confirmado IS NOT NULL AND impedimento IS NULL THEN
    PERFORM pg_catalog.set_config('app.titular_confirmado', p::text, true);
  END IF;
  RETURN pg_catalog.jsonb_build_object('nome', n, 'contagens', contagens, 'impedimento', impedimento);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.apagar_dados_titular_bloco(p uuid, bloco text, pedido uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e uuid := privado.espaco_titular();
  dia date;
  v_presencas_ligadas uuid[];
BEGIN
  IF NULLIF(pg_catalog.current_setting('app.titular_confirmado', true), '')::uuid IS DISTINCT FROM p
    OR NOT EXISTS (SELECT 1 FROM public.pedidos_titular WHERE espaco_id = e AND id = pedido AND tipo = 'exclusao'
      AND feito_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid AND feito_em = pg_catalog.now()) THEN
    RAISE EXCEPTION 'Confirmação necessária' USING ERRCODE = '42501';
  END IF;
  CASE bloco
  WHEN 'nucleo' THEN
    UPDATE public.eventos SET pessoa_id = NULL, dados = '{}'::jsonb, alvo_id = pedido, alvo_tipo = 'pedido_titular'
      WHERE espaco_id = e AND (pessoa_id = p OR alvo_id = p OR pg_catalog.jsonb_path_exists(dados, '$.** ? (@ == $id)', pg_catalog.jsonb_build_object('id', p::text)));
    DELETE FROM public.links_acesso WHERE espaco_id = e AND pessoa_id = p;
    UPDATE public.importacoes SET linhas = '[]'::jsonb, arquivo = 'Dados removidos a pedido do titular', situacao = 'concluida', resumo = '{}'::jsonb
      WHERE espaco_id = e AND id IN (SELECT importacao_id FROM privado.linhas_importacao_titular(p));
  WHEN 'comunicacao' THEN
    DELETE FROM public.mensagens WHERE espaco_id = e AND pessoa_id = p;
  WHEN 'retencao' THEN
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
