-- REP.1: RLS, permissões mínimas, gatilhos separados (validação SECURITY DEFINER e fixação SECURITY INVOKER),
-- funções estreitas (app_publico e Rahz) e inclusão de reputação no fluxo LGPD (sobre NIV.3 / 0138).
ALTER TABLE public.pedidos_avaliacao ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.pedidos_avaliacao FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
ALTER TABLE public.avaliacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.avaliacoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Validação de vínculo do link de avaliação (SECURITY DEFINER apenas para conferir public.links_acesso).
CREATE FUNCTION privado.validar_pedido_avaliacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.link_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.links_acesso l
      WHERE l.espaco_id = NEW.espaco_id
        AND l.id = NEW.link_id
        AND l.pessoa_id = NEW.pessoa_id
        AND l.finalidade = 'avaliacao'
    ) THEN
      RAISE EXCEPTION 'Link inválido para pedido de avaliação.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.validar_pedido_avaliacao()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Fixação de datas em pedidos_avaliacao (SECURITY INVOKER para enxergar o papel real em current_user).
CREATE FUNCTION privado.fixar_pedido_avaliacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('app_usuario', 'app_sistema') THEN
    NEW.enviado_em := pg_catalog.clock_timestamp();
    NEW.criado_em := NEW.enviado_em;
    NEW.atualizado_em := NEW.enviado_em;
  ELSE
    NEW.enviado_em := COALESCE(NEW.enviado_em, pg_catalog.clock_timestamp());
    NEW.criado_em := COALESCE(NEW.criado_em, NEW.enviado_em);
    NEW.atualizado_em := COALESCE(NEW.atualizado_em, NEW.criado_em);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.fixar_pedido_avaliacao()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER pedidos_avaliacao_validar
  BEFORE INSERT ON public.pedidos_avaliacao
  FOR EACH ROW EXECUTE FUNCTION privado.validar_pedido_avaliacao();
--> statement-breakpoint
CREATE TRIGGER pedidos_avaliacao_fixar
  BEFORE INSERT ON public.pedidos_avaliacao
  FOR EACH ROW EXECUTE FUNCTION privado.fixar_pedido_avaliacao();
--> statement-breakpoint
CREATE TRIGGER pedidos_avaliacao_espaco_fixo
  BEFORE UPDATE ON public.pedidos_avaliacao
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER pedidos_avaliacao_atualizado_em
  BEFORE UPDATE ON public.pedidos_avaliacao
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Validação de coerência entre pedido e pessoa em avaliacoes (SECURITY DEFINER apenas para conferir public.pedidos_avaliacao).
CREATE FUNCTION privado.validar_avaliacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.pedido_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.pedidos_avaliacao pa
      WHERE pa.espaco_id = NEW.espaco_id
        AND pa.id = NEW.pedido_id
        AND pa.pessoa_id = NEW.pessoa_id
    ) THEN
      RAISE EXCEPTION 'Pedido inválido para avaliação.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.validar_avaliacao()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Fixação de datas e estado inicial do clique em avaliacoes (SECURITY INVOKER para enxergar o papel real em current_user).
-- Mantém o caminho do dono do banco usado pelo seed e por privado.registrar_avaliacao_geral.
CREATE FUNCTION privado.fixar_avaliacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('app_usuario', 'app_publico', 'app_sistema') THEN
    NEW.clicou_google := false;
    NEW.clicou_google_em := NULL;
    NEW.respondido_em := pg_catalog.clock_timestamp();
    NEW.criado_em := NEW.respondido_em;
    NEW.atualizado_em := NEW.respondido_em;
  ELSE
    NEW.respondido_em := COALESCE(NEW.respondido_em, pg_catalog.clock_timestamp());
    NEW.criado_em := COALESCE(NEW.criado_em, NEW.respondido_em);
    NEW.atualizado_em := COALESCE(NEW.atualizado_em, NEW.criado_em);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.fixar_avaliacao()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER avaliacoes_validar
  BEFORE INSERT ON public.avaliacoes
  FOR EACH ROW EXECUTE FUNCTION privado.validar_avaliacao();
--> statement-breakpoint
CREATE TRIGGER avaliacoes_fixar
  BEFORE INSERT ON public.avaliacoes
  FOR EACH ROW EXECUTE FUNCTION privado.fixar_avaliacao();
--> statement-breakpoint
CREATE TRIGGER avaliacoes_espaco_fixo
  BEFORE UPDATE ON public.avaliacoes
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER avaliacoes_atualizado_em
  BEFORE UPDATE ON public.avaliacoes
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Confere se o link ativo tem finalidade avaliacao e se (p_pedido_id, p_pessoa_id) pertence ao portador do link no espaço ativo.
CREATE FUNCTION privado.e_pedido_avaliacao_do_link(p_pedido_id uuid, p_pessoa_id uuid)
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
  IF p_pedido_id IS NULL OR p_pessoa_id IS NULL THEN
    RETURN false;
  END IF;

  v_finalidade := NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '');
  IF v_finalidade IS DISTINCT FROM 'avaliacao' THEN
    RETURN false;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
    v_link_pessoa := NULLIF(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;

  IF v_espaco IS NULL OR v_link_pessoa IS NULL OR v_link_pessoa IS DISTINCT FROM p_pessoa_id THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.pedidos_avaliacao pa
    WHERE pa.espaco_id = v_espaco
      AND pa.id = p_pedido_id
      AND pa.pessoa_id = v_link_pessoa
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.e_pedido_avaliacao_do_link(uuid, uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.e_pedido_avaliacao_do_link(uuid, uuid) TO app_publico;
--> statement-breakpoint
-- Contexto mínimo da página pública de avaliação pelo link pessoal: nome e marca do espaço, pacote, dicionário e estado.
-- app_publico continua sem nenhum acesso direto a pessoas, relacoes, pedidos_avaliacao ou espacos.
CREATE FUNCTION privado.contexto_avaliacao_link(p_pedido_id uuid)
RETURNS TABLE (
  escola_nome text,
  cor_principal text,
  logo text,
  pacote_id text,
  dicionario jsonb,
  url_avaliacao_google text,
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
  IF p_pedido_id IS NULL THEN
    RETURN;
  END IF;

  v_finalidade := NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '');
  IF v_finalidade IS DISTINCT FROM 'avaliacao' THEN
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
    NULLIF(pg_catalog.btrim(e.marca->>'corPrincipal'), '') AS cor_principal,
    NULLIF(pg_catalog.btrim(e.marca->>'logo'), '') AS logo,
    e.pacote_id AS pacote_id,
    e.dicionario AS dicionario,
    e.url_avaliacao_google AS url_avaliacao_google,
    EXISTS (
      SELECT 1
      FROM public.avaliacoes a
      WHERE a.espaco_id = v_espaco
        AND a.pedido_id = pa.id
    ) AS ja_respondida
  FROM public.espacos e
  INNER JOIN public.pedidos_avaliacao pa
    ON pa.espaco_id = e.id
   AND pa.id = p_pedido_id
   AND pa.pessoa_id = v_link_pessoa
  WHERE e.id = v_espaco
  LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.contexto_avaliacao_link(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.contexto_avaliacao_link(uuid) TO app_publico;
--> statement-breakpoint
-- Contexto mínimo da página pública geral (/e/<apelido>/avaliar): somente nome e marca do espaço, pacote e dicionário.
-- Nunca devolve espaco_id, telefone nem lista outras escolas.
CREATE FUNCTION privado.contexto_avaliacao_apelido(p_apelido text)
RETURNS TABLE (
  escola_nome text,
  cor_principal text,
  logo text,
  pacote_id text,
  dicionario jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_apelido IS NULL
    OR pg_catalog.char_length(p_apelido) < 3
    OR pg_catalog.char_length(p_apelido) > 60
    OR p_apelido !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    e.nome AS escola_nome,
    NULLIF(pg_catalog.btrim(e.marca->>'corPrincipal'), '') AS cor_principal,
    NULLIF(pg_catalog.btrim(e.marca->>'logo'), '') AS logo,
    e.pacote_id AS pacote_id,
    e.dicionario AS dicionario
  FROM public.espacos e
  WHERE e.apelido = p_apelido
  LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.contexto_avaliacao_apelido(text)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.contexto_avaliacao_apelido(text) TO app_publico;
--> statement-breakpoint
-- Registra avaliação geral (sem pessoa) sob app_publico a partir do apelido do espaço.
-- Não expõe espaco_id nem avaliacao_id; grava clique_token_hash apenas quando há endereço do Google configurado.
CREATE FUNCTION privado.registrar_avaliacao_geral(
  p_id uuid,
  p_apelido text,
  p_nota smallint,
  p_comentario text,
  p_clique_token_hash text
)
RETURNS TABLE (
  respondido_em_iso text,
  url_avaliacao_google text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco_id uuid;
  v_url_google text;
  v_agora timestamptz;
  v_token_hash text;
BEGIN
  IF p_id IS NULL
    OR p_apelido IS NULL
    OR pg_catalog.char_length(p_apelido) < 3
    OR pg_catalog.char_length(p_apelido) > 60
    OR p_apelido !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RETURN;
  END IF;

  IF p_nota IS NULL OR p_nota < 1 OR p_nota > 5 THEN
    RAISE EXCEPTION 'Nota inválida.' USING ERRCODE = '23514';
  END IF;

  IF p_clique_token_hash IS NOT NULL AND p_clique_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Hash de clique inválido.' USING ERRCODE = '23514';
  END IF;

  SELECT e.id, e.url_avaliacao_google
    INTO v_espaco_id, v_url_google
  FROM public.espacos e
  WHERE e.apelido = p_apelido
  LIMIT 1;

  IF v_espaco_id IS NULL THEN
    RETURN;
  END IF;

  v_agora := pg_catalog.clock_timestamp();
  v_token_hash := CASE WHEN v_url_google IS NOT NULL THEN p_clique_token_hash ELSE NULL END;

  INSERT INTO public.avaliacoes (
    id,
    espaco_id,
    pedido_id,
    pessoa_id,
    nota,
    comentario,
    clicou_google,
    clicou_google_em,
    clique_token_hash,
    respondido_em,
    criado_em,
    atualizado_em
  )
  VALUES (
    p_id,
    v_espaco_id,
    NULL,
    NULL,
    p_nota,
    p_comentario,
    false,
    NULL,
    v_token_hash,
    v_agora,
    v_agora,
    v_agora
  );

  RETURN QUERY
  SELECT
    pg_catalog.to_char(v_agora AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS respondido_em_iso,
    v_url_google AS url_avaliacao_google;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.registrar_avaliacao_geral(uuid, text, smallint, text, text)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.registrar_avaliacao_geral(uuid, text, smallint, text, text) TO app_publico;
--> statement-breakpoint
-- Registra clique no botão "Avaliar no Google" exclusivamente para quem recebeu o clique_token daquela avaliação.
-- Nunca expõe nem recebe ID de avaliação; idempotente em cliques repetidos.
CREATE FUNCTION privado.registrar_clique_google_avaliacao(p_clique_token_hash text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agora timestamptz;
BEGIN
  IF p_clique_token_hash IS NULL OR p_clique_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;

  v_agora := pg_catalog.clock_timestamp();

  UPDATE public.avaliacoes AS a
  SET
    clicou_google = true,
    clicou_google_em = COALESCE(a.clicou_google_em, v_agora),
    atualizado_em = v_agora
  FROM public.espacos AS e
  WHERE a.clique_token_hash = p_clique_token_hash
    AND e.id = a.espaco_id
    AND e.url_avaliacao_google IS NOT NULL;

  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.registrar_clique_google_avaliacao(text)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.registrar_clique_google_avaliacao(text) TO app_publico;
--> statement-breakpoint
-- Configuração do apelido público e do endereço de avaliação do Google do espaço ativo: somente papel rahz.
CREATE FUNCTION privado.definir_config_reputacao_espaco(
  p_definir_apelido boolean,
  p_apelido text,
  p_definir_url_google boolean,
  p_url_avaliacao_google text
)
RETURNS TABLE (
  apelido text,
  url_avaliacao_google text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
  v_espaco uuid;
  v_papel text;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Contexto inválido.' USING ERRCODE = '42501';
  END;

  v_papel := privado.papel_atual();
  IF v_usuario IS NULL OR v_espaco IS NULL OR v_papel IS DISTINCT FROM 'rahz' THEN
    RAISE EXCEPTION 'Operação restrita à Rahz.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  UPDATE public.espacos AS e
  SET
    apelido = CASE WHEN p_definir_apelido THEN p_apelido ELSE e.apelido END,
    url_avaliacao_google = CASE WHEN p_definir_url_google THEN p_url_avaliacao_google ELSE e.url_avaliacao_google END
  WHERE e.id = v_espaco
  RETURNING e.apelido, e.url_avaliacao_google;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Espaço ativo não encontrado.' USING ERRCODE = '42501';
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.definir_config_reputacao_espaco(boolean, text, boolean, text)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.definir_config_reputacao_espaco(boolean, text, boolean, text) TO app_usuario;
--> statement-breakpoint
-- Políticas RLS de pedidos_avaliacao (dono e rahz).
CREATE POLICY pedidos_avaliacao_select ON public.pedidos_avaliacao
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY pedidos_avaliacao_insert ON public.pedidos_avaliacao
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.pedidos_avaliacao TO app_usuario;
--> statement-breakpoint
-- Políticas RLS de avaliacoes: dono e rahz leem; app_publico lê/insere apenas para link pessoal da finalidade 'avaliacao'.
CREATE POLICY avaliacoes_select ON public.avaliacoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.avaliacoes TO app_usuario;
--> statement-breakpoint
CREATE POLICY avaliacoes_select_publico ON public.avaliacoes
  FOR SELECT TO app_publico
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '') = 'avaliacao'
    AND pedido_id IS NOT NULL
    AND pessoa_id IS NOT NULL
    AND privado.e_pedido_avaliacao_do_link(pedido_id, pessoa_id)
  );
--> statement-breakpoint
CREATE POLICY avaliacoes_insert_publico ON public.avaliacoes
  FOR INSERT TO app_publico
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND NULLIF(pg_catalog.current_setting('app.link_finalidade', true), '') = 'avaliacao'
    AND pedido_id IS NOT NULL
    AND pessoa_id IS NOT NULL
    AND privado.e_pedido_avaliacao_do_link(pedido_id, pessoa_id)
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.avaliacoes TO app_publico;
--> statement-breakpoint
-- REP.1 sobre NIV.3 (0138): preserva itens_elegibilidade e inclui pedidos_avaliacao e avaliacoes no fluxo LGPD do titular.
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
      'itens_elegibilidade', 'pedidos_avaliacao', 'avaliacoes',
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
