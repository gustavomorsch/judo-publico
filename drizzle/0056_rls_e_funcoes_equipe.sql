-- RLS, gatilhos e funções de equipe (EQP.1).
REVOKE ALL ON TABLE public.contratos_equipe FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.contratos_equipe TO app_usuario;
--> statement-breakpoint
ALTER TABLE public.contratos_equipe ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER contratos_equipe_atualizado_em
  BEFORE UPDATE ON public.contratos_equipe
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER contratos_equipe_espaco_fixo
  BEFORE UPDATE ON public.contratos_equipe
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Leitura e escrita em contratos_equipe restritas a dono e rahz do espaço ativo (sem DELETE).
CREATE POLICY contratos_equipe_leitura_dono_rahz ON public.contratos_equipe
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY contratos_equipe_insercao_dono_rahz ON public.contratos_equipe
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY contratos_equipe_atualizacao_dono_rahz ON public.contratos_equipe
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
-- Confere vínculo permanente ativo (NOT somente_suporte AND encerrado_em IS NULL) OU acesso de suporte vigente.
CREATE OR REPLACE FUNCTION privado.e_membro(p_espaco_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario_texto text;
  v_usuario_id uuid;
BEGIN
  v_usuario_texto := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '');
  IF v_usuario_texto IS NULL THEN
    RETURN false;
  END IF;
  BEGIN
    v_usuario_id := v_usuario_texto::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  RETURN EXISTS (
    SELECT 1
    FROM public.membros m
    WHERE m.espaco_id = p_espaco_id
      AND m.usuario_id = v_usuario_id
      AND NOT m.somente_suporte
      AND m.encerrado_em IS NULL
  ) OR EXISTS (
    SELECT 1
    FROM public.acessos_suporte a
    JOIN privado.operadores_rahz o ON o.usuario_id = a.operador_id
    WHERE a.espaco_id = p_espaco_id
      AND a.operador_id = v_usuario_id
      AND pg_catalog.now() >= a.inicio_em
      AND pg_catalog.now() < a.fim_em
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.e_membro(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.e_membro(uuid) TO app_usuario;
--> statement-breakpoint
-- Exclui apenas membros com encerrado_em preenchido; preserva operadores_rahz e comportamento de suporte.
CREATE OR REPLACE FUNCTION privado.usuario_e_membro(p_usuario_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_usuario_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.membros AS m
    WHERE m.usuario_id = p_usuario_id
      AND m.encerrado_em IS NULL
  ) OR EXISTS (
    SELECT 1
    FROM privado.operadores_rahz AS o
    WHERE o.usuario_id = p_usuario_id
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.usuario_e_membro(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.usuario_e_membro(uuid) TO app_auth;
--> statement-breakpoint
-- Deriva o papel do vínculo permanente ativo ou devolve 'rahz' durante acesso de suporte vigente.
CREATE OR REPLACE FUNCTION privado.papel_atual()
RETURNS text
LANGUAGE plpgsql
STABLE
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
    RETURN NULL;
  END;
  IF v_usuario IS NULL OR v_espaco IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT m.papel INTO v_papel
  FROM public.membros m
  WHERE m.espaco_id = v_espaco
    AND m.usuario_id = v_usuario
    AND NOT m.somente_suporte
    AND m.encerrado_em IS NULL
    AND m.papel IN ('equipe', 'dono', 'rahz');
  IF FOUND THEN
    RETURN v_papel;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.acessos_suporte a
    JOIN privado.operadores_rahz o ON o.usuario_id = a.operador_id
    WHERE a.espaco_id = v_espaco
      AND a.operador_id = v_usuario
      AND pg_catalog.now() >= a.inicio_em
      AND pg_catalog.now() < a.fim_em
  ) THEN
    RETURN 'rahz';
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.papel_atual() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.papel_atual() TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.meus_espacos()
RETURNS TABLE (id uuid, nome text, papel text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario_texto text;
  v_usuario_id uuid;
BEGIN
  v_usuario_texto := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '');
  IF v_usuario_texto IS NULL THEN
    RETURN;
  END IF;
  BEGIN
    v_usuario_id := v_usuario_texto::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;
  RETURN QUERY
    SELECT lista.id, lista.nome, lista.papel
    FROM (
      SELECT e.id, e.nome, m.papel
      FROM public.membros m
      JOIN public.espacos e ON e.id = m.espaco_id
      WHERE m.usuario_id = v_usuario_id
        AND NOT m.somente_suporte
        AND m.encerrado_em IS NULL
      UNION
      SELECT DISTINCT e.id, e.nome, 'rahz'::text AS papel
      FROM public.acessos_suporte a
      JOIN privado.operadores_rahz o ON o.usuario_id = a.operador_id
      JOIN public.espacos e ON e.id = a.espaco_id
      WHERE a.operador_id = v_usuario_id
        AND pg_catalog.now() >= a.inicio_em
        AND pg_catalog.now() < a.fim_em
        AND NOT EXISTS (
          SELECT 1
          FROM public.membros mp
          WHERE mp.espaco_id = a.espaco_id
            AND mp.usuario_id = v_usuario_id
            AND NOT mp.somente_suporte
            AND mp.encerrado_em IS NULL
        )
    ) AS lista
    ORDER BY lista.nome ASC, lista.id ASC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.meus_espacos() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.meus_espacos() TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.meus_espacos_com_pacote()
RETURNS TABLE (id uuid, nome text, papel text, pacote_id text, pacote_versao text, blocos_ligados text[])
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;
  IF v_usuario IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT lista.id, lista.nome, lista.papel, lista.pacote_id, lista.pacote_versao, lista.blocos_ligados
    FROM (
      SELECT e.id, e.nome, m.papel, e.pacote_id, e.pacote_versao, e.blocos_ligados
      FROM public.membros AS m
      JOIN public.espacos AS e ON e.id = m.espaco_id
      WHERE m.usuario_id = v_usuario
        AND NOT m.somente_suporte
        AND m.encerrado_em IS NULL
      UNION
      SELECT DISTINCT e.id, e.nome, 'rahz'::text AS papel, e.pacote_id, e.pacote_versao, e.blocos_ligados
      FROM public.acessos_suporte AS a
      JOIN privado.operadores_rahz AS o ON o.usuario_id = a.operador_id
      JOIN public.espacos AS e ON e.id = a.espaco_id
      WHERE a.operador_id = v_usuario
        AND pg_catalog.now() >= a.inicio_em
        AND pg_catalog.now() < a.fim_em
        AND NOT EXISTS (
          SELECT 1
          FROM public.membros AS mp
          WHERE mp.espaco_id = a.espaco_id
            AND mp.usuario_id = v_usuario
            AND NOT mp.somente_suporte
            AND mp.encerrado_em IS NULL
        )
    ) AS lista
    ORDER BY lista.nome ASC, lista.id ASC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.meus_espacos_com_pacote() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.meus_espacos_com_pacote() TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.meus_espacos_com_contexto()
RETURNS TABLE (
  id uuid,
  nome text,
  papel text,
  pacote_id text,
  pacote_versao text,
  blocos_ligados text[],
  dicionario jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;
  IF v_usuario IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT lista.id, lista.nome, lista.papel, lista.pacote_id, lista.pacote_versao, lista.blocos_ligados, lista.dicionario
    FROM (
      SELECT e.id, e.nome, m.papel, e.pacote_id, e.pacote_versao, e.blocos_ligados, e.dicionario
      FROM public.membros AS m
      JOIN public.espacos AS e ON e.id = m.espaco_id
      WHERE m.usuario_id = v_usuario
        AND NOT m.somente_suporte
        AND m.encerrado_em IS NULL
      UNION
      SELECT DISTINCT e.id, e.nome, 'rahz'::text AS papel, e.pacote_id, e.pacote_versao, e.blocos_ligados, e.dicionario
      FROM public.acessos_suporte AS a
      JOIN privado.operadores_rahz AS o ON o.usuario_id = a.operador_id
      JOIN public.espacos AS e ON e.id = a.espaco_id
      WHERE a.operador_id = v_usuario
        AND pg_catalog.now() >= a.inicio_em
        AND pg_catalog.now() < a.fim_em
        AND NOT EXISTS (
          SELECT 1
          FROM public.membros AS mp
          WHERE mp.espaco_id = a.espaco_id
            AND mp.usuario_id = v_usuario
            AND NOT mp.somente_suporte
            AND mp.encerrado_em IS NULL
        )
    ) AS lista
    ORDER BY lista.nome ASC, lista.id ASC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.meus_espacos_com_contexto() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.meus_espacos_com_contexto() TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.abrir_acesso_suporte(
  p_acesso_id uuid,
  p_espaco_id uuid,
  p_motivo text,
  p_evento_id uuid
)
RETURNS TABLE (
  id uuid,
  espaco_id uuid,
  espaco_nome text,
  operador_id uuid,
  inicio_em timestamptz,
  fim_em timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operador_id uuid;
  v_operador_nome text;
  v_espaco_nome text;
  v_motivo text;
  v_inicio timestamptz;
  v_fim timestamptz;
BEGIN
  BEGIN
    v_operador_id := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END;

  IF v_operador_id IS NULL OR NOT privado.e_operador_rahz() THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  SELECT u.name INTO v_operador_nome
  FROM auth."user" AS u
  WHERE u.id = v_operador_id;

  IF NOT FOUND OR v_operador_nome IS NULL THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF p_acesso_id IS NULL OR p_espaco_id IS NULL OR p_evento_id IS NULL THEN
    RAISE EXCEPTION 'Identificadores obrigatórios ausentes.' USING ERRCODE = '22023';
  END IF;

  v_motivo := pg_catalog.btrim(COALESCE(p_motivo, ''));
  IF pg_catalog.char_length(v_motivo) = 0 THEN
    RAISE EXCEPTION 'Informe o motivo do acesso' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_motivo) > 500 THEN
    RAISE EXCEPTION 'Use no máximo 500 caracteres no motivo do acesso.' USING ERRCODE = '22023';
  END IF;

  SELECT e.nome INTO v_espaco_nome
  FROM public.espacos AS e
  WHERE e.id = p_espaco_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Espaço não encontrado.' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.membros AS m
    WHERE m.espaco_id = p_espaco_id
      AND m.usuario_id = v_operador_id
      AND m.papel = 'rahz'
      AND NOT m.somente_suporte
      AND m.encerrado_em IS NULL
  ) THEN
    RAISE EXCEPTION 'Você já tem acesso permanente a este espaço.' USING ERRCODE = '23505';
  END IF;

  v_inicio := pg_catalog.now();
  v_fim := v_inicio + interval '2 hours';

  INSERT INTO public.acessos_suporte (id, espaco_id, operador_id, motivo, inicio_em, fim_em)
  VALUES (p_acesso_id, p_espaco_id, v_operador_id, v_motivo, v_inicio, v_fim);

  INSERT INTO public.membros (espaco_id, usuario_id, nome, papel, somente_suporte)
  VALUES (p_espaco_id, v_operador_id, v_operador_nome, 'rahz', true)
  ON CONFLICT ON CONSTRAINT membros_espaco_id_usuario_id_pk DO NOTHING;

  INSERT INTO public.eventos (id, espaco_id, tipo, pessoa_id, alvo_tipo, alvo_id, dados)
  VALUES (
    p_evento_id,
    p_espaco_id,
    'nucleo.suporte_iniciado',
    NULL,
    'acesso_suporte',
    p_acesso_id,
    pg_catalog.jsonb_build_object(
      'acessoSuporteId', p_acesso_id,
      'inicioEm', pg_catalog.to_char(v_inicio AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'fimEm', pg_catalog.to_char(v_fim AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    )
  );

  RETURN QUERY
    SELECT p_acesso_id, p_espaco_id, v_espaco_nome, v_operador_id, v_inicio, v_fim;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.abrir_acesso_suporte(uuid, uuid, text, uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.abrir_acesso_suporte(uuid, uuid, text, uuid)
  TO app_usuario;
--> statement-breakpoint
-- Cria/reaproveita auth."user" (formato NUC.5) e concede/reativa acesso equipe (ou reaproveita membro dono sem alterar papel).
CREATE FUNCTION privado.conceder_acesso_equipe(
  p_usuario_id_novo uuid,
  p_email text,
  p_nome text
)
RETURNS TABLE (
  usuario_id uuid,
  usuario_criado boolean,
  membro_reativado boolean,
  papel_membro text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ator_id uuid;
  v_espaco_id uuid;
  v_papel_ator text;
  v_usuario_id uuid;
  v_usuario_criado boolean := false;
  v_membro_papel text;
  v_membro_suporte boolean;
  v_membro_encerrado_em timestamptz;
BEGIN
  BEGIN
    v_ator_id := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco_id := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END;

  v_papel_ator := privado.papel_atual();
  IF v_ator_id IS NULL OR v_espaco_id IS NULL OR v_papel_ator IS NULL OR v_papel_ator NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF p_usuario_id_novo IS NULL THEN
    RAISE EXCEPTION 'Identificador de usuário obrigatório.' USING ERRCODE = '22023';
  END IF;

  IF p_email IS NULL
    OR pg_catalog.btrim(pg_catalog.lower(p_email)) <> p_email
    OR pg_catalog.char_length(p_email) NOT BETWEEN 3 AND 254
    OR p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'E-mail inválido.' USING ERRCODE = '22023';
  END IF;

  IF p_nome IS NULL
    OR pg_catalog.btrim(p_nome) <> p_nome
    OR pg_catalog.char_length(p_nome) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Nome inválido.' USING ERRCODE = '22023';
  END IF;

  SELECT u.id INTO v_usuario_id
  FROM auth."user" AS u
  WHERE pg_catalog.lower(u.email) = p_email
  LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO auth."user" (id, name, email, email_verified)
    VALUES (p_usuario_id_novo, p_nome, p_email, true)
    ON CONFLICT (email) DO NOTHING
    RETURNING id INTO v_usuario_id;

    IF FOUND THEN
      v_usuario_criado := true;
    ELSE
      SELECT u.id INTO v_usuario_id
      FROM auth."user" AS u
      WHERE pg_catalog.lower(u.email) = p_email
      LIMIT 1;
      v_usuario_criado := false;
    END IF;
  END IF;

  -- Operador global da Rahz nunca entra como membro de equipe.
  IF EXISTS (
    SELECT 1
    FROM privado.operadores_rahz AS o
    WHERE o.usuario_id = v_usuario_id
  ) THEN
    RAISE EXCEPTION 'Este e-mail não pode ser cadastrado como acesso de equipe.' USING ERRCODE = 'P0011';
  END IF;

  SELECT m.papel, m.somente_suporte, m.encerrado_em
  INTO v_membro_papel, v_membro_suporte, v_membro_encerrado_em
  FROM public.membros AS m
  WHERE m.espaco_id = v_espaco_id
    AND m.usuario_id = v_usuario_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_membro_suporte OR v_membro_papel = 'rahz' THEN
      RAISE EXCEPTION 'Este e-mail não pode ser cadastrado como acesso de equipe.' USING ERRCODE = 'P0012';
    END IF;

    IF v_membro_papel = 'dono' THEN
      IF v_membro_encerrado_em IS NOT NULL THEN
        RAISE EXCEPTION 'Este e-mail não pode ser cadastrado como acesso de equipe.' USING ERRCODE = 'P0012';
      END IF;
      -- Dono pode ter contrato de equipe ligado ao próprio membro dono, sem alterar o papel.
      RETURN QUERY SELECT v_usuario_id, v_usuario_criado, false, 'dono'::text;
      RETURN;
    END IF;

    IF v_membro_encerrado_em IS NULL THEN
      RAISE EXCEPTION 'Este e-mail já possui acesso ativo de equipe neste espaço.' USING ERRCODE = '23505';
    END IF;

    -- Recontratação de membro equipe encerrado: reativa preservando PK e histórico.
    UPDATE public.membros AS m
    SET encerrado_em = NULL,
        nome = p_nome
    WHERE m.espaco_id = v_espaco_id
      AND m.usuario_id = v_usuario_id;

    RETURN QUERY SELECT v_usuario_id, v_usuario_criado, true, 'equipe'::text;
    RETURN;
  END IF;

  INSERT INTO public.membros (espaco_id, usuario_id, nome, papel, somente_suporte, encerrado_em)
  VALUES (v_espaco_id, v_usuario_id, p_nome, 'equipe', false, NULL);

  RETURN QUERY SELECT v_usuario_id, v_usuario_criado, false, 'equipe'::text;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conceder_acesso_equipe(uuid, text, text)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.conceder_acesso_equipe(uuid, text, text)
  TO app_usuario;
--> statement-breakpoint
-- Encerra acesso de membro equipe (grava encerrado_em sem DELETE). Para dono, mantém acesso ativo e devolve NULL.
CREATE FUNCTION privado.encerrar_acesso_equipe(
  p_usuario_id uuid
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ator_id uuid;
  v_espaco_id uuid;
  v_papel_ator text;
  v_membro_papel text;
  v_membro_suporte boolean;
  v_membro_encerrado_em timestamptz;
BEGIN
  BEGIN
    v_ator_id := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco_id := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END;

  v_papel_ator := privado.papel_atual();
  IF v_ator_id IS NULL OR v_espaco_id IS NULL OR v_papel_ator IS NULL OR v_papel_ator NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF p_usuario_id IS NULL THEN
    RAISE EXCEPTION 'Identificador de usuário obrigatório.' USING ERRCODE = '22023';
  END IF;

  SELECT m.papel, m.somente_suporte, m.encerrado_em
  INTO v_membro_papel, v_membro_suporte, v_membro_encerrado_em
  FROM public.membros AS m
  WHERE m.espaco_id = v_espaco_id
    AND m.usuario_id = p_usuario_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membro não encontrado neste espaço.' USING ERRCODE = 'P0002';
  END IF;

  IF v_membro_papel = 'dono' THEN
    -- Encerrar o contrato do dono nunca encerra o membro dono.
    RETURN NULL;
  END IF;

  IF v_membro_suporte OR v_membro_papel <> 'equipe' THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF v_membro_encerrado_em IS NOT NULL THEN
    RETURN v_membro_encerrado_em;
  END IF;

  UPDATE public.membros AS m
  SET encerrado_em = pg_catalog.now()
  WHERE m.espaco_id = v_espaco_id
    AND m.usuario_id = p_usuario_id
    AND m.papel = 'equipe'
    AND NOT m.somente_suporte
    AND m.encerrado_em IS NULL
  RETURNING m.encerrado_em INTO v_membro_encerrado_em;

  RETURN v_membro_encerrado_em;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.encerrar_acesso_equipe(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.encerrar_acesso_equipe(uuid)
  TO app_usuario;
