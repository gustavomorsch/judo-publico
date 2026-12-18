-- DIN.15: permissões mínimas e RLS de app_sistema para a rotina diária dinheiro.preparar_lembretes_pagamento,
-- além de restrição de leitura do evento comunicacao.mensagem_descartada a dono e rahz:
--   - public.mensagens: SELECT e INSERT no espaço ativo da sessão (sem UPDATE, DELETE nem TRUNCATE);
--   - public.modelos_mensagem: SELECT no espaço ativo da sessão (sem INSERT, UPDATE, DELETE nem TRUNCATE);
--   - privado.contatos_pessoas_sistema(uuid[]) e privado.pessoas_dos_vinculos_sistema(uuid[]):
--     funções estreitas SECURITY DEFINER (search_path = '') com EXECUTE apenas para app_sistema,
--     evitando conceder SELECT direto em public.pessoas ou public.vinculos.
CREATE POLICY mensagens_select_sistema ON public.mensagens
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY mensagens_insert_sistema ON public.mensagens
  FOR INSERT TO app_sistema
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.mensagens TO app_sistema;
--> statement-breakpoint
CREATE POLICY modelos_mensagem_select_sistema ON public.modelos_mensagem
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.modelos_mensagem TO app_sistema;
--> statement-breakpoint
CREATE POLICY eventos_din15_leitura_restrita ON public.eventos AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo <> 'comunicacao.mensagem_descartada'
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.contatos_pessoas_sistema(p_pessoas_ids uuid[])
RETURNS TABLE (id uuid, nome text, telefone text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_pessoas_ids IS NULL OR pg_catalog.cardinality(p_pessoas_ids) = 0 THEN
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
  SELECT p.id, p.nome, p.telefone
  FROM public.pessoas p
  WHERE p.espaco_id = v_espaco
    AND p.id = ANY(p_pessoas_ids);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.contatos_pessoas_sistema(uuid[])
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.contatos_pessoas_sistema(uuid[]) TO app_sistema;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.pessoas_dos_vinculos_sistema(p_vinculos_ids uuid[])
RETURNS TABLE (vinculo_id uuid, pessoa_id uuid, pessoa_nome text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_vinculos_ids IS NULL OR pg_catalog.cardinality(p_vinculos_ids) = 0 THEN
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
  SELECT v.id AS vinculo_id, p.id AS pessoa_id, p.nome AS pessoa_nome
  FROM public.vinculos v
  INNER JOIN public.pessoas p
    ON p.espaco_id = v.espaco_id
   AND p.id = v.pessoa_id
  WHERE v.espaco_id = v_espaco
    AND v.id = ANY(p_vinculos_ids);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.pessoas_dos_vinculos_sistema(uuid[])
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.pessoas_dos_vinculos_sistema(uuid[]) TO app_sistema;
