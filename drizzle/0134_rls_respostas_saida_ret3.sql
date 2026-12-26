-- RET.3: RLS, permissões mínimas, gatilhos, funções estreitas (app_publico e app_sistema) e inclusão de respostas_saida no fluxo LGPD.
-- respostas_saida: somente dono e rahz leem pela sessão (comentário pode falar de professor);
-- app_publico lê e insere apenas quando a finalidade do link ativo é pesquisa_saida e o vínculo pertence ao portador do link;
-- app_sistema sem acesso direto à tabela.
ALTER TABLE public.respostas_saida ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.respostas_saida FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Gatilho BEFORE INSERT: garante coerência entre vínculo e pessoa, vínculo encerrado fora de troca_de_grupo e relógio confiável.
CREATE FUNCTION privado.validar_e_fixar_resposta_saida()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.vinculos v
    WHERE v.espaco_id = NEW.espaco_id
      AND v.id = NEW.vinculo_id
      AND v.pessoa_id = NEW.pessoa_id
      AND v.fim_em IS NOT NULL
      AND v.motivo_saida <> 'troca_de_grupo'
  ) THEN
    RAISE EXCEPTION 'Vínculo inválido para resposta de pesquisa de saída.'
      USING ERRCODE = '23514';
  END IF;

  NEW.respondido_em := pg_catalog.clock_timestamp();
  NEW.criado_em := NEW.respondido_em;
  NEW.atualizado_em := NEW.respondido_em;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.validar_e_fixar_resposta_saida()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER respostas_saida_validar_e_fixar
  BEFORE INSERT ON public.respostas_saida
  FOR EACH ROW EXECUTE FUNCTION privado.validar_e_fixar_resposta_saida();
--> statement-breakpoint
CREATE TRIGGER respostas_saida_espaco_fixo
  BEFORE UPDATE ON public.respostas_saida
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER respostas_saida_atualizado_em
  BEFORE UPDATE ON public.respostas_saida
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Confere se o link ativo tem finalidade pesquisa_saida e se (p_vinculo_id, p_pessoa_id) pertence ao portador do link no espaço ativo.
CREATE FUNCTION privado.e_vinculo_pesquisa_do_link(p_vinculo_id uuid, p_pessoa_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_link_pessoa uuid;
  v_finalidade text;
BEGIN
  IF p_vinculo_id IS NULL OR p_pessoa_id IS NULL THEN
    RETURN false;
  END IF;

  v_finalidade := NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '');
  IF v_finalidade IS DISTINCT FROM 'pesquisa_saida' THEN
    RETURN false;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
    v_link_pessoa := NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;

  IF v_espaco IS NULL OR v_link_pessoa IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.vinculos v
    WHERE v.espaco_id = v_espaco
      AND v.id = p_vinculo_id
      AND v.pessoa_id = p_pessoa_id
      AND v.fim_em IS NOT NULL
      AND v.motivo_saida <> 'troca_de_grupo'
      AND (
        v.pessoa_id = v_link_pessoa
        OR EXISTS (
          SELECT 1
          FROM public.relacoes r
          WHERE r.espaco_id = v_espaco
            AND r.pessoa_id = v.pessoa_id
            AND r.relacionada_id = v_link_pessoa
        )
      )
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.e_vinculo_pesquisa_do_link(uuid, uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.e_vinculo_pesquisa_do_link(uuid, uuid) TO app_publico;
--> statement-breakpoint
-- Contexto mínimo da página pública da pesquisa de saída: só escola, pacote, primeiro nome e se já foi respondida.
-- app_publico continua sem nenhum acesso às tabelas pessoas, relacoes, vinculos ou espacos.
CREATE FUNCTION privado.contexto_pesquisa_saida_link(p_vinculo_id uuid)
RETURNS TABLE (
  escola_nome text,
  pacote_id text,
  pessoas_ligado boolean,
  pessoa_id uuid,
  primeiro_nome text,
  ja_respondida boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_link_pessoa uuid;
  v_finalidade text;
BEGIN
  IF p_vinculo_id IS NULL THEN
    RETURN;
  END IF;

  v_finalidade := NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '');
  IF v_finalidade IS DISTINCT FROM 'pesquisa_saida' THEN
    RETURN;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
    v_link_pessoa := NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_espaco IS NULL OR v_link_pessoa IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    e.nome AS escola_nome,
    e.pacote_id AS pacote_id,
    'pessoas' = ANY (e.blocos_ligados) AS pessoas_ligado,
    p.id AS pessoa_id,
    pg_catalog.split_part(pg_catalog.btrim(p.nome), ' ', 1) AS primeiro_nome,
    EXISTS (
      SELECT 1
      FROM public.respostas_saida rs
      WHERE rs.espaco_id = v_espaco
        AND rs.vinculo_id = v.id
    ) AS ja_respondida
  FROM public.espacos e
  INNER JOIN public.vinculos v
    ON v.espaco_id = e.id
   AND v.id = p_vinculo_id
  INNER JOIN public.pessoas p
    ON p.espaco_id = v.espaco_id
   AND p.id = v.pessoa_id
  WHERE e.id = v_espaco
    AND v.fim_em IS NOT NULL
    AND v.motivo_saida <> 'troca_de_grupo'
    AND (
      v.pessoa_id = v_link_pessoa
      OR EXISTS (
        SELECT 1
        FROM public.relacoes r
        WHERE r.espaco_id = v_espaco
          AND r.pessoa_id = v.pessoa_id
          AND r.relacionada_id = v_link_pessoa
      )
    )
  LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.contexto_pesquisa_saida_link(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.contexto_pesquisa_saida_link(uuid) TO app_publico;
--> statement-breakpoint
CREATE POLICY respostas_saida_select ON public.respostas_saida
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.respostas_saida TO app_usuario;
--> statement-breakpoint
CREATE POLICY respostas_saida_select_publico ON public.respostas_saida
  FOR SELECT TO app_publico
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '') = 'pesquisa_saida'
    AND privado.e_vinculo_pesquisa_do_link(vinculo_id, pessoa_id)
  );
--> statement-breakpoint
CREATE POLICY respostas_saida_insert_publico ON public.respostas_saida
  FOR INSERT TO app_publico
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '') = 'pesquisa_saida'
    AND privado.e_vinculo_pesquisa_do_link(vinculo_id, pessoa_id)
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.respostas_saida TO app_publico;
--> statement-breakpoint
-- Saídas elegíveis para preparo da pesquisa pela rotina diária (app_sistema):
-- escolhe primeiro o último vínculo da pessoa (vínculo aberto ganha e bloqueia a pessoa), e só depois aplica
-- prazo (2 dias após o último encerramento, janela de 30 dias e nunca antes de p_data_inicio), motivo diferente
-- de troca_de_grupo e ausência de resposta ou mensagem já preparada para aquele vínculo.
CREATE FUNCTION privado.saidas_elegiveis_pesquisa_sistema(
  p_hoje date,
  p_data_inicio date,
  p_limite integer DEFAULT 200
)
RETURNS TABLE (
  vinculo_id uuid,
  pessoa_id uuid,
  pessoa_nome text,
  destinatario_id uuid,
  destinatario_nome text,
  destinatario_telefone text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_data_alvo date;
  v_data_minima date;
  v_limite integer;
BEGIN
  IF p_hoje IS NULL OR p_data_inicio IS NULL THEN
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

  v_data_alvo := p_hoje - 2;
  v_data_minima := GREATEST(p_data_inicio, p_hoje - 30);
  IF v_data_alvo < v_data_minima THEN
    RETURN;
  END IF;

  v_limite := LEAST(GREATEST(COALESCE(p_limite, 200), 1), 500);

  RETURN QUERY
  WITH ultimo_vinculo AS (
    SELECT DISTINCT ON (v.pessoa_id)
      v.id AS vinculo_id,
      v.pessoa_id,
      v.fim_em,
      v.motivo_saida
    FROM public.vinculos v
    WHERE v.espaco_id = v_espaco
    ORDER BY
      v.pessoa_id,
      (v.fim_em IS NULL) DESC,
      v.fim_em DESC,
      v.inicio_em DESC,
      (v.motivo_saida <> 'troca_de_grupo') DESC,
      v.id DESC
  ),
  ultimos_elegiveis AS (
    SELECT
      u.vinculo_id,
      u.pessoa_id,
      u.fim_em
    FROM ultimo_vinculo u
    WHERE u.fim_em IS NOT NULL
      AND u.fim_em BETWEEN v_data_minima AND v_data_alvo
      AND u.motivo_saida <> 'troca_de_grupo'
      AND NOT EXISTS (
        SELECT 1
        FROM public.respostas_saida rs
        WHERE rs.espaco_id = v_espaco
          AND rs.vinculo_id = u.vinculo_id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.mensagens m
        WHERE m.espaco_id = v_espaco
          AND m.chave_idempotencia = 'retencao.pesquisa_saida:' || u.vinculo_id::text
      )
  )
  SELECT
    u.vinculo_id,
    p.id AS pessoa_id,
    p.nome AS pessoa_nome,
    COALESCE(resp.id, p.id) AS destinatario_id,
    COALESCE(resp.nome, p.nome) AS destinatario_nome,
    COALESCE(resp.telefone, p.telefone) AS destinatario_telefone
  FROM ultimos_elegiveis u
  INNER JOIN public.pessoas p
    ON p.espaco_id = v_espaco
   AND p.id = u.pessoa_id
  LEFT JOIN LATERAL (
    SELECT rp.id, rp.nome, rp.telefone
    FROM public.relacoes r
    INNER JOIN public.pessoas rp
      ON rp.espaco_id = r.espaco_id
     AND rp.id = r.relacionada_id
    WHERE r.espaco_id = v_espaco
      AND r.pessoa_id = u.pessoa_id
    ORDER BY r.contato_principal DESC, r.criado_em ASC, r.id ASC
    LIMIT 1
  ) resp ON true
  ORDER BY u.fim_em ASC, u.vinculo_id ASC
  LIMIT v_limite;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.saidas_elegiveis_pesquisa_sistema(date, date, integer)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.saidas_elegiveis_pesquisa_sistema(date, date, integer) TO app_sistema;
--> statement-breakpoint
-- Emite link exclusivamente da finalidade pesquisa_saida sob app_sistema, sem conceder acesso direto a links_acesso.
CREATE FUNCTION privado.criar_link_pesquisa_saida_sistema(
  p_id uuid,
  p_pessoa_id uuid,
  p_alvo_id uuid,
  p_token_hash text,
  p_prazo_dias integer DEFAULT 30
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_prazo integer;
  v_expira_em timestamptz;
BEGIN
  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Espaço ativo inválido.' USING ERRCODE = '42501';
  END;

  IF v_espaco IS NULL OR p_id IS NULL OR p_pessoa_id IS NULL OR p_alvo_id IS NULL THEN
    RAISE EXCEPTION 'Parâmetros inválidos para link de pesquisa de saída.' USING ERRCODE = '22023';
  END IF;

  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Hash de token inválido.' USING ERRCODE = '23514';
  END IF;

  v_prazo := COALESCE(p_prazo_dias, 30);
  IF v_prazo < 1 OR v_prazo > 30 THEN
    RAISE EXCEPTION 'Prazo inválido para link de pesquisa de saída.' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.vinculos v
    WHERE v.espaco_id = v_espaco
      AND v.id = p_alvo_id
      AND v.fim_em IS NOT NULL
      AND v.motivo_saida <> 'troca_de_grupo'
      AND (
        v.pessoa_id = p_pessoa_id
        OR EXISTS (
          SELECT 1
          FROM public.relacoes r
          WHERE r.espaco_id = v_espaco
            AND r.pessoa_id = v.pessoa_id
            AND r.relacionada_id = p_pessoa_id
        )
      )
  ) THEN
    RAISE EXCEPTION 'Vínculo ou destinatário inválido para link de pesquisa de saída.' USING ERRCODE = '23503';
  END IF;

  v_expira_em := pg_catalog.clock_timestamp() + pg_catalog.make_interval(days => v_prazo) - interval '5 seconds';

  INSERT INTO public.links_acesso (id, espaco_id, pessoa_id, finalidade, alvo_id, token_hash, expira_em)
  VALUES (p_id, v_espaco, p_pessoa_id, 'pesquisa_saida', p_alvo_id, p_token_hash, v_expira_em);

  RETURN p_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.criar_link_pesquisa_saida_sistema(uuid, uuid, uuid, text, integer)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.criar_link_pesquisa_saida_sistema(uuid, uuid, uuid, text, integer) TO app_sistema;
--> statement-breakpoint
-- RET.3 sobre RET.2 (0122): respostas_saida entra na prévia, no resumo e na exclusão LGPD do titular,
-- e a prévia conta também mensagens e links de pesquisa de saída vinculados às matrículas do titular.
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
      'mensagens', 'riscos', 'riscos_financeiros', 'respostas_saida', 'eventos', 'links', 'linhas_importacao'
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
