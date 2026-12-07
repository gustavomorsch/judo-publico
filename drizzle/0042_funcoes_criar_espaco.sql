-- Tabela global privado.operadores_rahz: nenhum papel do app tem leitura ou escrita direta (NUC.5).
REVOKE ALL ON TABLE privado.operadores_rahz FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Função estreita que verifica se o usuário da transação (app.usuario_id) é operador global da Rahz.
CREATE FUNCTION privado.e_operador_rahz()
RETURNS boolean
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
    RETURN false;
  END;
  IF v_usuario IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM privado.operadores_rahz AS o
    WHERE o.usuario_id = v_usuario
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.e_operador_rahz() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.e_operador_rahz() TO app_usuario;
--> statement-breakpoint
-- Permite que operadores globais da Rahz entrem por código mesmo antes de existir a primeira escola em public.membros.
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
-- Lista global de espaços somente para operadores da Rahz, sem dados de pessoas nem marca.
CREATE FUNCTION privado.listar_espacos_operador()
RETURNS TABLE (
  id uuid,
  nome text,
  pacote_id text,
  pacote_versao text,
  fuso text,
  criado_em timestamptz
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
    SELECT e.id, e.nome, e.pacote_id, e.pacote_versao, e.fuso, e.criado_em
    FROM public.espacos AS e
    ORDER BY e.criado_em DESC, e.id DESC;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.listar_espacos_operador() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.listar_espacos_operador() TO app_usuario;
--> statement-breakpoint
-- Cria espaço, usuário do dono (se ainda não existir) e vínculos iniciais em membros, somente para operador da Rahz.
CREATE FUNCTION privado.criar_espaco(
  p_espaco_id uuid,
  p_nome text,
  p_pacote_id text,
  p_pacote_versao text,
  p_blocos_ligados text[],
  p_fuso text,
  p_cor_principal text,
  p_telefone text,
  p_dono_email text,
  p_dono_usuario_id uuid,
  p_dono_nome text
)
RETURNS TABLE (
  espaco_id uuid,
  dono_usuario_id uuid,
  dono_criado boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operador_id uuid;
  v_operador_nome text;
  v_dono_id uuid;
  v_dono_nome text;
  v_dono_criado boolean := false;
  v_cor text;
  v_marca jsonb;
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

  IF p_espaco_id IS NULL OR p_dono_usuario_id IS NULL THEN
    RAISE EXCEPTION 'Identificadores obrigatórios ausentes.' USING ERRCODE = '22023';
  END IF;

  IF p_nome IS NULL
    OR pg_catalog.btrim(p_nome) <> p_nome
    OR pg_catalog.char_length(p_nome) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Nome do espaço inválido.' USING ERRCODE = '22023';
  END IF;

  IF p_pacote_id IS NULL
    OR pg_catalog.btrim(p_pacote_id) <> p_pacote_id
    OR pg_catalog.char_length(p_pacote_id) NOT BETWEEN 1 AND 60
    OR p_pacote_id !~ '^[a-z0-9-]+$' THEN
    RAISE EXCEPTION 'Pacote inválido.' USING ERRCODE = '22023';
  END IF;

  IF p_pacote_versao IS NULL OR p_pacote_versao !~ '^\d+\.\d+\.\d+$' THEN
    RAISE EXCEPTION 'Versão de pacote inválida.' USING ERRCODE = '22023';
  END IF;

  IF p_blocos_ligados IS NULL THEN
    RAISE EXCEPTION 'Lista de blocos inválida.' USING ERRCODE = '22023';
  END IF;

  IF p_fuso IS NULL OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_timezone_names AS tz
    WHERE tz.name = p_fuso
  ) THEN
    RAISE EXCEPTION 'Fuso horário inválido.' USING ERRCODE = '22023';
  END IF;

  IF p_cor_principal IS NOT NULL THEN
    IF p_cor_principal !~ '^#[0-9A-Fa-f]{6}$' THEN
      RAISE EXCEPTION 'Cor principal inválida.' USING ERRCODE = '22023';
    END IF;
    v_cor := pg_catalog.upper(p_cor_principal);
  ELSE
    v_cor := NULL;
  END IF;

  IF p_telefone IS NOT NULL AND p_telefone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Telefone inválido.' USING ERRCODE = '22023';
  END IF;

  IF p_dono_email IS NULL
    OR pg_catalog.btrim(pg_catalog.lower(p_dono_email)) <> p_dono_email
    OR pg_catalog.char_length(p_dono_email) NOT BETWEEN 3 AND 254
    OR p_dono_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'E-mail do dono inválido.' USING ERRCODE = '22023';
  END IF;

  IF p_dono_nome IS NULL
    OR pg_catalog.btrim(p_dono_nome) <> p_dono_nome
    OR pg_catalog.char_length(p_dono_nome) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Nome do dono inválido.' USING ERRCODE = '22023';
  END IF;

  SELECT u.id, u.name INTO v_dono_id, v_dono_nome
  FROM auth."user" AS u
  WHERE pg_catalog.lower(u.email) = p_dono_email
  LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO auth."user" (id, name, email, email_verified)
    VALUES (p_dono_usuario_id, p_dono_nome, p_dono_email, true)
    ON CONFLICT (email) DO NOTHING
    RETURNING id, name INTO v_dono_id, v_dono_nome;

    IF FOUND THEN
      v_dono_criado := true;
    ELSE
      SELECT u.id, u.name INTO v_dono_id, v_dono_nome
      FROM auth."user" AS u
      WHERE pg_catalog.lower(u.email) = p_dono_email
      LIMIT 1;
      v_dono_criado := false;
    END IF;
  END IF;

  v_marca := pg_catalog.jsonb_strip_nulls(
    pg_catalog.jsonb_build_object(
      'corPrincipal', v_cor,
      'telefone', p_telefone
    )
  );

  INSERT INTO public.espacos (
    id,
    nome,
    fuso,
    pacote_id,
    pacote_versao,
    blocos_ligados,
    marca,
    dicionario
  ) VALUES (
    p_espaco_id,
    p_nome,
    p_fuso,
    p_pacote_id,
    p_pacote_versao,
    p_blocos_ligados,
    v_marca,
    '{}'::jsonb
  );

  INSERT INTO public.membros (espaco_id, usuario_id, nome, papel)
  VALUES (p_espaco_id, v_operador_id, v_operador_nome, 'rahz');

  IF v_dono_id <> v_operador_id THEN
    INSERT INTO public.membros (espaco_id, usuario_id, nome, papel)
    VALUES (p_espaco_id, v_dono_id, v_dono_nome, 'dono');
  END IF;

  RETURN QUERY SELECT p_espaco_id, v_dono_id, v_dono_criado;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.criar_espaco(uuid, text, text, text, text[], text, text, text, text, uuid, text)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.criar_espaco(uuid, text, text, text, text[], text, text, text, text, uuid, text)
  TO app_usuario;
