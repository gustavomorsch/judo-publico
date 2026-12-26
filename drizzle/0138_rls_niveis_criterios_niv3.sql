-- NIV.3: RLS, permissões mínimas, gatilhos e inclusão da lista de elegibilidade no fluxo LGPD.
-- criterios_nivel: membros leem (a lista precisa do critério); só dono e rahz criam e alteram; sem DELETE.
ALTER TABLE public.criterios_nivel ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY criterios_nivel_select ON public.criterios_nivel
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY criterios_nivel_insert ON public.criterios_nivel
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY criterios_nivel_update ON public.criterios_nivel
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.criterios_nivel FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.criterios_nivel TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER criterios_nivel_atualizado_em
  BEFORE UPDATE ON public.criterios_nivel
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER criterios_nivel_espaco_fixo
  BEFORE UPDATE ON public.criterios_nivel
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- fabrica: sem-atualizado public.listas_elegibilidade é um registro somente de acréscimo; confirmada_em é o carimbo de gravação.
-- A equipe só confirma e só relê as próprias listas, e apenas se for titular de algum grupo.
ALTER TABLE public.listas_elegibilidade ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY listas_elegibilidade_select ON public.listas_elegibilidade
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND (
      privado.papel_atual() IN ('dono', 'rahz')
      OR confirmada_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
    )
  );
--> statement-breakpoint
CREATE POLICY listas_elegibilidade_insert ON public.listas_elegibilidade
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND confirmada_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
    AND (
      privado.papel_atual() IN ('dono', 'rahz')
      OR EXISTS (SELECT 1 FROM privado.grupos_do_usuario() g WHERE g.papel = 'titular')
    )
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.listas_elegibilidade FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.listas_elegibilidade TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER listas_elegibilidade_espaco_fixo
  BEFORE UPDATE ON public.listas_elegibilidade
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- fabrica: sem-atualizado public.listas_elegibilidade_itens é um registro somente de acréscimo; criado_em é o carimbo de gravação.
-- O item segue a lista (a subconsulta passa pela RLS dela) e a pessoa: a equipe só alcança quem é dos grupos em que é titular.
ALTER TABLE public.listas_elegibilidade_itens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY listas_elegibilidade_itens_select ON public.listas_elegibilidade_itens
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND (
      privado.papel_atual() IN ('dono', 'rahz')
      OR (
        privado.pode_acessar_pessoa(pessoa_id, true)
        AND EXISTS (
          SELECT 1 FROM public.listas_elegibilidade l
          WHERE l.espaco_id = listas_elegibilidade_itens.espaco_id
            AND l.id = listas_elegibilidade_itens.lista_id
        )
      )
    )
  );
--> statement-breakpoint
CREATE POLICY listas_elegibilidade_itens_insert ON public.listas_elegibilidade_itens
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_acessar_pessoa(pessoa_id, true)
    AND EXISTS (
      SELECT 1 FROM public.listas_elegibilidade l
      WHERE l.espaco_id = listas_elegibilidade_itens.espaco_id
        AND l.id = listas_elegibilidade_itens.lista_id
        AND l.confirmada_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
    )
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.listas_elegibilidade_itens FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.listas_elegibilidade_itens TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER listas_elegibilidade_itens_espaco_fixo
  BEFORE UPDATE ON public.listas_elegibilidade_itens
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- NIV.3 sobre RET.3 (0134): os itens da lista de elegibilidade entram na prévia, no resumo e na exclusão LGPD do titular.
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
      'mensagens', 'riscos', 'riscos_financeiros', 'respostas_saida',
      'itens_elegibilidade', 'eventos', 'links', 'linhas_importacao'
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
        )
    ),
    'riscos', (SELECT count(*) FROM public.riscos WHERE espaco_id = e AND pessoa_id = p),
    'riscos_financeiros', (SELECT count(*) FROM public.riscos_financeiros WHERE espaco_id = e AND pessoa_id = p),
    'respostas_saida', (SELECT count(*) FROM public.respostas_saida WHERE espaco_id = e AND pessoa_id = p),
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
