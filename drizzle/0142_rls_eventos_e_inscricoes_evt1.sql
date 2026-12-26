-- EVT.1: RLS, permissões mínimas, gatilhos e inclusão das inscrições no fluxo LGPD.
-- eventos_espaco são os eventos que o espaço organiza; o histórico do sistema (public.eventos) não muda aqui.
-- eventos_espaco: membros leem; só dono e rahz criam e alteram; sem DELETE.
ALTER TABLE public.eventos_espaco ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY eventos_espaco_select ON public.eventos_espaco
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY eventos_espaco_insert ON public.eventos_espaco
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY eventos_espaco_update ON public.eventos_espaco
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
REVOKE ALL ON TABLE public.eventos_espaco FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.eventos_espaco TO app_usuario;
--> statement-breakpoint
GRANT UPDATE ON TABLE public.eventos_espaco TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER eventos_espaco_atualizado_em
  BEFORE UPDATE ON public.eventos_espaco
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER eventos_espaco_espaco_fixo
  BEFORE UPDATE ON public.eventos_espaco
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- inscricoes: a equipe só lê quem é dos grupos dela; só dono e rahz gravam; sem DELETE. Evento e pessoa não mudam depois de gravados.
ALTER TABLE public.inscricoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY inscricoes_select ON public.inscricoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_acessar_pessoa(pessoa_id)
  );
--> statement-breakpoint
CREATE POLICY inscricoes_insert ON public.inscricoes
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY inscricoes_update ON public.inscricoes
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
REVOKE ALL ON TABLE public.inscricoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.inscricoes TO app_usuario;
--> statement-breakpoint
GRANT UPDATE (situacao, resultado, campos_extras) ON TABLE public.inscricoes TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER inscricoes_atualizado_em
  BEFORE UPDATE ON public.inscricoes
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER inscricoes_espaco_fixo
  BEFORE UPDATE ON public.inscricoes
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- "confirmado" só com a autorização e a taxa em dia, seja qual for o caminho da gravação.
-- Autorização: aceite da versão vigente do termo exigido, dado por qualquer responsável em nome da pessoa inscrita.
-- Taxa: cobrança paga, sem estorno pendente, com um item ligado à inscrição (referencia_tipo 'inscricao_evento', DIN.10).
-- SECURITY DEFINER porque quem confirma pode não ler aceites nem cobranças; o DETAIL leva só o que falta, sem dado de pessoa.
CREATE FUNCTION privado.conferir_confirmacao_inscricao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_termo uuid; v_taxa uuid; v_faltas text[] := ARRAY[]::text[];
BEGIN
  IF NEW.situacao <> 'confirmado' THEN RETURN NEW; END IF;
  -- Editar uma inscrição que já estava confirmada não refaz a conferência.
  IF TG_OP = 'UPDATE' AND OLD.situacao = 'confirmado' AND OLD.evento_id = NEW.evento_id AND OLD.pessoa_id = NEW.pessoa_id THEN
    RETURN NEW;
  END IF;
  SELECT termo_exigido_id, oferta_taxa_id INTO v_termo, v_taxa
  FROM public.eventos_espaco WHERE espaco_id = NEW.espaco_id AND id = NEW.evento_id;
  IF v_termo IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.aceites a
    WHERE a.espaco_id = NEW.espaco_id AND a.em_nome_de = NEW.pessoa_id
      AND a.termo_versao_id = (
        SELECT v.id FROM public.termo_versoes v
        WHERE v.espaco_id = NEW.espaco_id AND v.termo_id = v_termo
        ORDER BY v.versao DESC LIMIT 1
      )
  ) THEN
    v_faltas := v_faltas || 'autorizacao'::text;
  END IF;
  IF v_taxa IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cobranca_itens ci
    JOIN public.cobrancas c ON c.espaco_id = ci.espaco_id AND c.id = ci.cobranca_id
    WHERE ci.espaco_id = NEW.espaco_id AND ci.referencia_tipo = 'inscricao_evento' AND ci.referencia_id = NEW.id
      AND c.situacao = 'paga' AND c.pendencia_provedor IS DISTINCT FROM 'estorno'
  ) THEN
    v_faltas := v_faltas || 'pagamento'::text;
  END IF;
  IF pg_catalog.cardinality(v_faltas) > 0 THEN
    RAISE EXCEPTION 'Inscrição com pendências.'
      USING ERRCODE = '23514', CONSTRAINT = 'inscricoes_confirmacao_em_dia', DETAIL = pg_catalog.array_to_string(v_faltas, ',');
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conferir_confirmacao_inscricao() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER inscricoes_confirmacao
  BEFORE INSERT OR UPDATE ON public.inscricoes
  FOR EACH ROW EXECUTE FUNCTION privado.conferir_confirmacao_inscricao();
--> statement-breakpoint
-- EVT.1 sobre REP.1 (0140): preserva tudo o que já estava nas três funções e inclui as inscrições na prévia, no resumo e na exclusão.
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
      'itens_elegibilidade', 'pedidos_avaliacao', 'avaliacoes', 'inscricoes',
      'eventos', 'links', 'linhas_importacao'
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
CREATE OR REPLACE FUNCTION privado.apagar_dados_titular_bloco(p uuid, bloco text, pedido uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e uuid := privado.espaco_titular();
  dia date;
  v_presencas_ligadas uuid[];
  v_pedidos_avaliacao uuid[];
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
  WHEN 'eventos' THEN
    DELETE FROM public.inscricoes WHERE espaco_id = e AND pessoa_id = p;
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
