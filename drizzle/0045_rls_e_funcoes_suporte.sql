-- fabrica: sem-atualizado public.acessos_suporte é um histórico imutável de acessos de suporte da Rahz (NUC.9).
REVOKE ALL ON TABLE public.acessos_suporte FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT ON TABLE public.acessos_suporte TO app_usuario;
--> statement-breakpoint
ALTER TABLE public.acessos_suporte ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER acessos_suporte_espaco_fixo
  BEFORE UPDATE ON public.acessos_suporte
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Confere vínculo permanente (NOT somente_suporte) OU acesso de suporte vigente pelo now() do banco.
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
-- Deriva o papel do vínculo permanente ou devolve 'rahz' durante acesso de suporte vigente (SECURITY DEFINER evita recursão de RLS).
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
-- Somente dono e rahz do espaço ativo leem o registro de acessos de suporte.
CREATE POLICY acessos_suporte_leitura_dono_rahz ON public.acessos_suporte
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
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
-- Confia em privado.papel_atual() como fonte única de papel (suporte vigente incluído; âncora vencida bloqueada).
CREATE OR REPLACE FUNCTION privado.alterar_bloco(p_bloco text, p_ligado boolean)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
  v_espaco uuid;
  v_blocos text[];
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Contexto inválido.' USING ERRCODE = '42501';
  END;
  IF v_usuario IS NULL OR v_espaco IS NULL OR privado.papel_atual() IS DISTINCT FROM 'rahz' THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;
  IF p_bloco IS NULL OR p_ligado IS NULL
    OR p_bloco NOT IN ('nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe')
    OR (p_bloco = 'nucleo' AND NOT p_ligado) THEN
    RAISE EXCEPTION 'Configuração de bloco inválida.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.espacos AS e
  SET blocos_ligados = CASE
    WHEN NOT p_ligado THEN pg_catalog.array_remove(e.blocos_ligados, p_bloco)
    WHEN p_bloco = ANY(e.blocos_ligados) THEN e.blocos_ligados
    ELSE pg_catalog.array_append(e.blocos_ligados, p_bloco)
  END
  WHERE e.id = v_espaco
  RETURNING e.blocos_ligados INTO v_blocos;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;
  RETURN v_blocos;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.alterar_bloco(text, boolean) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.alterar_bloco(text, boolean) TO app_usuario;
--> statement-breakpoint
-- Confia em privado.papel_atual() como fonte única de papel (suporte vigente incluído; âncora vencida bloqueada).
CREATE OR REPLACE FUNCTION privado.alterar_dicionario(
  p_chave text,
  p_singular text DEFAULT NULL,
  p_plural text DEFAULT NULL,
  p_genero text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_usuario uuid;
  v_espaco uuid;
  v_papel text;
  v_dicionario jsonb;
  v_restaurar boolean;
BEGIN
  BEGIN
    v_usuario := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Contexto inválido.' USING ERRCODE = '42501';
  END;

  v_papel := privado.papel_atual();
  IF v_usuario IS NULL OR v_espaco IS NULL OR v_papel IS NULL OR v_papel NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  IF p_chave IS NULL OR p_chave NOT IN (
    'espaco', 'cliente', 'contato_relacionado', 'organizacao', 'vinculo', 'grupo',
    'compromisso', 'local', 'presenca', 'nivel', 'avaliacao_progressao', 'evento',
    'documento', 'oferta', 'oportunidade', 'experiencia', 'pessoa_equipe', 'renovacao'
  ) THEN
    RAISE EXCEPTION 'Termo de dicionário inválido.' USING ERRCODE = '22023';
  END IF;

  v_restaurar := (p_singular IS NULL AND p_plural IS NULL AND p_genero IS NULL);
  IF NOT v_restaurar THEN
    IF p_singular IS NULL OR p_plural IS NULL OR p_genero IS NULL
      OR pg_catalog.char_length(p_singular) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(p_singular) <> p_singular
      OR pg_catalog.char_length(p_plural) NOT BETWEEN 1 AND 40
      OR pg_catalog.btrim(p_plural) <> p_plural
      OR p_genero NOT IN ('m', 'f') THEN
      RAISE EXCEPTION 'Definição de termo inválida.' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.espacos AS e
  SET dicionario = CASE
    WHEN v_restaurar THEN e.dicionario - p_chave
    ELSE pg_catalog.jsonb_set(
      e.dicionario,
      ARRAY[p_chave],
      pg_catalog.jsonb_build_object('singular', p_singular, 'plural', p_plural, 'genero', p_genero),
      true
    )
  END
  WHERE e.id = v_espaco
  RETURNING e.dicionario INTO v_dicionario;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Operação não permitida.' USING ERRCODE = '42501';
  END IF;

  RETURN v_dicionario;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.alterar_dicionario(text, text, text, text) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.alterar_dicionario(text, text, text, text) TO app_usuario;
--> statement-breakpoint
-- Abre acesso de suporte de 2 horas (now() do banco), garante âncora somente_suporte e grava nucleo.suporte_iniciado.
CREATE FUNCTION privado.abrir_acesso_suporte(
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
  ) THEN
    RAISE EXCEPTION 'Você já tem acesso permanente a este espaço.' USING ERRCODE = '23505';
  END IF;

  v_inicio := pg_catalog.now();
  v_fim := v_inicio + interval '2 hours';

  INSERT INTO public.acessos_suporte (id, espaco_id, operador_id, motivo, inicio_em, fim_em)
  VALUES (p_acesso_id, p_espaco_id, v_operador_id, v_motivo, v_inicio, v_fim);

  -- Âncora de autoria para eventos.ator_id (FK ON DELETE RESTRICT); nunca concede acesso fora da janela vigente.
  INSERT INTO public.membros (espaco_id, usuario_id, nome, papel, somente_suporte)
  VALUES (p_espaco_id, v_operador_id, v_operador_nome, 'rahz', true)
  ON CONFLICT ON CONSTRAINT membros_espaco_id_usuario_id_pk DO NOTHING;

  -- Grava o evento na mesma transação; eventos_autoria_confiavel fixa ator_id = app.usuario_id.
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
