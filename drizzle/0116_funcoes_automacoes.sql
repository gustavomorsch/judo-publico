-- Funções estreitas do bloco automacoes (AUT.1):
-- leitura entre espaços e reenvio de tarefas para operadores da Rahz (app_usuario),
-- leitura de tarefas desistidas e reserva filtrada de alertas operacionais para app_sistema,
-- e restrição de leitura do evento automacoes.tarefa_reenfileirada para dono e rahz.

CREATE FUNCTION privado.listar_espacos_rotinas_operador()
RETURNS TABLE (
  id uuid,
  nome text,
  fuso text,
  pacote_id text,
  blocos_ligados text[],
  dicionario jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT privado.e_operador_rahz() THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT e.id, e.nome, e.fuso, e.pacote_id, e.blocos_ligados, e.dicionario
    FROM public.espacos AS e
    ORDER BY e.nome ASC, e.id ASC
    LIMIT 200;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.listar_espacos_rotinas_operador()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.listar_espacos_rotinas_operador()
  TO app_usuario;
--> statement-breakpoint
CREATE FUNCTION privado.resumo_tarefas_operador(
  p_agora timestamptz DEFAULT pg_catalog.now()
)
RETURNS TABLE (
  espaco_id uuid,
  tipo text,
  ultima_feita_em timestamptz,
  ultima_tarefa_em timestamptz,
  ultima_situacao text,
  falhas_semana integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agora timestamptz;
BEGIN
  IF NOT privado.e_operador_rahz() THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  v_agora := COALESCE(p_agora, pg_catalog.now());

  RETURN QUERY
  WITH espacos_alvo AS (
    SELECT
      e.id,
      CASE
        WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS tz WHERE tz.name = e.fuso)
          THEN e.fuso
        ELSE 'America/Sao_Paulo'
      END AS fuso_valido
    FROM public.espacos AS e
    ORDER BY e.nome ASC, e.id ASC
    LIMIT 200
  ),
  espacos_janela AS (
    SELECT
      ea.id,
      (((v_agora AT TIME ZONE ea.fuso_valido)::date - 6)::timestamp AT TIME ZONE ea.fuso_valido) AS inicio_semana
    FROM espacos_alvo AS ea
  ),
  ultimas AS (
    SELECT DISTINCT ON (t.espaco_id, t.tipo)
      t.espaco_id,
      t.tipo,
      COALESCE(t.concluida_em, t.iniciada_em, t.atualizado_em, t.criado_em) AS ultima_tarefa_em,
      t.situacao AS ultima_situacao
    FROM public.tarefas AS t
    JOIN espacos_janela AS ej ON ej.id = t.espaco_id
    ORDER BY
      t.espaco_id,
      t.tipo,
      COALESCE(t.concluida_em, t.iniciada_em, t.atualizado_em, t.criado_em) DESC,
      t.id DESC
  ),
  agregados AS (
    SELECT
      t.espaco_id,
      t.tipo,
      MAX(COALESCE(t.concluida_em, t.atualizado_em)) FILTER (WHERE t.situacao = 'feita') AS ultima_feita_em,
      COUNT(*) FILTER (
        WHERE t.situacao IN ('falhou', 'desistiu')
          AND COALESCE(t.concluida_em, t.atualizado_em, t.criado_em) >= ej.inicio_semana
          AND COALESCE(t.concluida_em, t.atualizado_em, t.criado_em) <= v_agora
      )::integer AS falhas_semana
    FROM public.tarefas AS t
    JOIN espacos_janela AS ej ON ej.id = t.espaco_id
    GROUP BY t.espaco_id, t.tipo
  )
  SELECT
    a.espaco_id,
    a.tipo,
    a.ultima_feita_em,
    u.ultima_tarefa_em,
    u.ultima_situacao,
    a.falhas_semana
  FROM agregados AS a
  JOIN ultimas AS u
    ON u.espaco_id = a.espaco_id
   AND u.tipo = a.tipo
  ORDER BY a.espaco_id ASC, a.tipo ASC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.resumo_tarefas_operador(timestamptz)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.resumo_tarefas_operador(timestamptz)
  TO app_usuario;
--> statement-breakpoint
CREATE FUNCTION privado.listar_tarefas_falhas_operador(
  p_limite integer DEFAULT 200
)
RETURNS TABLE (
  id uuid,
  espaco_id uuid,
  tipo text,
  chave_idempotencia text,
  situacao text,
  tentativas integer,
  ultimo_erro text,
  criado_em timestamptz,
  atualizado_em timestamptz,
  concluida_em timestamptz,
  proxima_tentativa_em timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limite integer;
BEGIN
  IF NOT privado.e_operador_rahz() THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  v_limite := LEAST(GREATEST(COALESCE(p_limite, 200), 1), 200);

  RETURN QUERY
    SELECT
      t.id,
      t.espaco_id,
      t.tipo,
      t.chave_idempotencia,
      t.situacao,
      t.tentativas,
      t.ultimo_erro,
      t.criado_em,
      t.atualizado_em,
      t.concluida_em,
      t.proxima_tentativa_em
    FROM public.tarefas AS t
    WHERE t.situacao IN ('desistiu', 'falhou')
    ORDER BY
      CASE WHEN t.situacao = 'desistiu' THEN 0 ELSE 1 END ASC,
      COALESCE(t.concluida_em, t.atualizado_em, t.criado_em) DESC,
      t.id DESC
    LIMIT v_limite;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.listar_tarefas_falhas_operador(integer)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.listar_tarefas_falhas_operador(integer)
  TO app_usuario;
--> statement-breakpoint
-- Volta tarefa em desistiu/falhou para pendente mantendo chave_idempotencia e grava evento de auditoria sem dados pessoais.
CREATE FUNCTION privado.reenfileirar_tarefa_operador(
  p_tarefa_id uuid,
  p_evento_id uuid,
  p_agora timestamptz DEFAULT pg_catalog.now()
)
RETURNS TABLE (
  id uuid,
  espaco_id uuid,
  tipo text,
  chave_idempotencia text,
  situacao text,
  tentativas integer,
  proxima_tentativa_em timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operador_id uuid;
  v_agora timestamptz;
  v_tarefa record;
  v_eh_membro_espaco boolean;
BEGIN
  BEGIN
    v_operador_id := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END;

  IF v_operador_id IS NULL OR NOT privado.e_operador_rahz() THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF p_tarefa_id IS NULL OR p_evento_id IS NULL THEN
    RAISE EXCEPTION 'Identificadores obrigatórios ausentes.' USING ERRCODE = '22023';
  END IF;

  v_agora := COALESCE(p_agora, pg_catalog.now());

  SELECT t.id, t.espaco_id, t.tipo, t.chave_idempotencia, t.situacao
  INTO v_tarefa
  FROM public.tarefas AS t
  WHERE t.id = p_tarefa_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tarefa não encontrada.' USING ERRCODE = 'P0002';
  END IF;

  IF v_tarefa.situacao NOT IN ('desistiu', 'falhou') THEN
    RAISE EXCEPTION 'Somente tarefas com falha podem ser tentadas novamente.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.tarefas AS t
  SET situacao = 'pendente',
      tentativas = 0,
      proxima_tentativa_em = v_agora,
      iniciada_em = NULL,
      ultimo_erro = NULL,
      concluida_em = NULL
  WHERE t.id = v_tarefa.id
    AND t.espaco_id = v_tarefa.espaco_id;

  v_eh_membro_espaco := EXISTS (
    SELECT 1
    FROM public.membros AS m
    WHERE m.espaco_id = v_tarefa.espaco_id
      AND m.usuario_id = v_operador_id
  );

  IF NOT v_eh_membro_espaco THEN
    PERFORM pg_catalog.set_config('app.usuario_id', '', true);
  END IF;

  INSERT INTO public.eventos (id, espaco_id, tipo, pessoa_id, alvo_tipo, alvo_id, dados)
  VALUES (
    p_evento_id,
    v_tarefa.espaco_id,
    'automacoes.tarefa_reenfileirada',
    NULL,
    'tarefa',
    v_tarefa.id,
    pg_catalog.jsonb_build_object(
      'operadorId', v_operador_id,
      'tipoTarefa', v_tarefa.tipo,
      'situacaoAnterior', v_tarefa.situacao,
      'chaveIdempotencia', v_tarefa.chave_idempotencia
    )
  );

  IF NOT v_eh_membro_espaco THEN
    PERFORM pg_catalog.set_config('app.usuario_id', v_operador_id::text, true);
  END IF;

  RETURN QUERY
    SELECT
      t.id,
      t.espaco_id,
      t.tipo,
      t.chave_idempotencia,
      t.situacao,
      t.tentativas,
      t.proxima_tentativa_em
    FROM public.tarefas AS t
    WHERE t.id = v_tarefa.id
      AND t.espaco_id = v_tarefa.espaco_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.reenfileirar_tarefa_operador(uuid, uuid, timestamptz)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.reenfileirar_tarefa_operador(uuid, uuid, timestamptz)
  TO app_usuario;
--> statement-breakpoint
-- Equipe não vê eventos internos de reenvio de tarefas; somente dono e rahz.
CREATE POLICY eventos_aut1_leitura_restrita ON public.eventos
  AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo <> 'automacoes.tarefa_reenfileirada'
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
-- Leitura estreita para app_sistema montar o resumo diário de tarefas que chegaram a desistiu.
CREATE FUNCTION privado.listar_tarefas_desistiram_sistema(
  p_limite integer DEFAULT 200
)
RETURNS TABLE (
  id uuid,
  espaco_id uuid,
  espaco_nome text,
  espaco_fuso text,
  espaco_pacote_id text,
  espaco_dicionario jsonb,
  tipo text,
  chave_idempotencia text,
  tentativas integer,
  ultimo_erro text,
  concluida_em timestamptz,
  atualizado_em timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limite integer;
BEGIN
  v_limite := LEAST(GREATEST(COALESCE(p_limite, 200), 1), 200);

  RETURN QUERY
    SELECT
      t.id,
      t.espaco_id,
      e.nome AS espaco_nome,
      e.fuso AS espaco_fuso,
      e.pacote_id AS espaco_pacote_id,
      e.dicionario AS espaco_dicionario,
      t.tipo,
      t.chave_idempotencia,
      t.tentativas,
      t.ultimo_erro,
      t.concluida_em,
      t.atualizado_em
    FROM public.tarefas AS t
    JOIN public.espacos AS e ON e.id = t.espaco_id
    WHERE t.situacao = 'desistiu'
    ORDER BY COALESCE(t.concluida_em, t.atualizado_em, t.criado_em) DESC, t.id DESC
    LIMIT v_limite;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.listar_tarefas_desistiram_sistema(integer)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.listar_tarefas_desistiram_sistema(integer)
  TO app_sistema;
--> statement-breakpoint
-- Reserva atômica filtrada por medida para permitir múltiplos tipos de alerta em privado.alertas_operacao.
CREATE FUNCTION privado.reservar_alertas_operacao_por_medida(
  p_medida text,
  p_agora timestamptz,
  p_limite integer DEFAULT 10,
  p_expiracao interval DEFAULT interval '15 minutes'
)
RETURNS TABLE (
  id uuid,
  conta_id text,
  medida text,
  dia_utc date,
  chave_idempotencia text,
  percentual integer,
  valor_medido bigint,
  limite_referencia bigint,
  tentativas integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limite integer;
  v_expiracao interval;
  v_medida text;
BEGIN
  v_medida := pg_catalog.btrim(COALESCE(p_medida, ''));
  IF pg_catalog.char_length(v_medida) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Medida de alerta operacional inválida.' USING ERRCODE = '22023';
  END IF;

  v_limite := LEAST(GREATEST(COALESCE(p_limite, 10), 1), 20);
  v_expiracao := COALESCE(p_expiracao, interval '15 minutes');

  UPDATE privado.alertas_operacao a
  SET situacao = CASE WHEN a.tentativas + 1 >= 4 THEN 'desistiu' ELSE 'pendente' END,
      tentativas = a.tentativas + 1,
      iniciada_em = NULL,
      ultimo_erro = 'ENVIO_INTERROMPIDO',
      proxima_tentativa_em = CASE
        WHEN a.tentativas + 1 >= 4 THEN a.proxima_tentativa_em
        ELSE LEAST(a.proxima_tentativa_em, p_agora)
      END
  WHERE a.medida = v_medida
    AND a.situacao = 'enviando'
    AND a.iniciada_em IS NOT NULL
    AND a.iniciada_em <= p_agora - v_expiracao;

  RETURN QUERY
  WITH selecionados AS (
    SELECT a.id
    FROM privado.alertas_operacao a
    WHERE a.medida = v_medida
      AND a.situacao IN ('pendente', 'falhou')
      AND a.proxima_tentativa_em <= p_agora
    ORDER BY a.proxima_tentativa_em ASC, a.criado_em ASC, a.id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT v_limite
  )
  UPDATE privado.alertas_operacao a
  SET situacao = 'enviando',
      iniciada_em = p_agora
  FROM selecionados s
  WHERE a.id = s.id
  RETURNING
    a.id,
    a.conta_id,
    a.medida,
    a.dia_utc,
    a.chave_idempotencia,
    a.percentual,
    a.valor_medido,
    a.limite_referencia,
    a.tentativas;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.reservar_alertas_operacao_por_medida(text, timestamptz, integer, interval)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.reservar_alertas_operacao_por_medida(text, timestamptz, integer, interval)
  TO app_sistema;
--> statement-breakpoint
-- Mantém a função original da FUN.11 restrita à medida de consumo Cloudflare, preservando compatibilidade.
CREATE OR REPLACE FUNCTION privado.reservar_alertas_operacao_pendentes(
  p_agora timestamptz,
  p_limite integer DEFAULT 10,
  p_expiracao interval DEFAULT interval '15 minutes'
)
RETURNS TABLE (
  id uuid,
  conta_id text,
  medida text,
  dia_utc date,
  chave_idempotencia text,
  percentual integer,
  valor_medido bigint,
  limite_referencia bigint,
  tentativas integer
)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT *
  FROM privado.reservar_alertas_operacao_por_medida(
    'cloudflare_workers_requisicoes_dia',
    p_agora,
    p_limite,
    p_expiracao
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.reservar_alertas_operacao_pendentes(timestamptz, integer, interval)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.reservar_alertas_operacao_pendentes(timestamptz, integer, interval)
  TO app_sistema;
