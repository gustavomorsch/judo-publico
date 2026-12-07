-- PR-11 ajustada (05/12): função única para controlar acesso a dinheiro nas políticas de RLS do bloco dinheiro.
-- Hoje libera dono e rahz; um perfil financeiro futuro (sócio, secretária) mudará só esta função.
CREATE OR REPLACE FUNCTION privado.pode_ver_dinheiro()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(privado.papel_atual() IN ('dono', 'rahz'), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.pode_ver_dinheiro() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.pode_ver_dinheiro() TO app_usuario;
--> statement-breakpoint
ALTER TABLE public.ofertas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ofertas_select ON public.ofertas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY ofertas_insert ON public.ofertas
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY ofertas_update ON public.ofertas
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.ofertas FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.ofertas TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER ofertas_espaco_fixo
  BEFORE UPDATE ON public.ofertas
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER ofertas_atualizado_em
  BEFORE UPDATE ON public.ofertas
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
ALTER TABLE public.precos_oferta ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY precos_oferta_select ON public.precos_oferta
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY precos_oferta_insert ON public.precos_oferta
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY precos_oferta_update ON public.precos_oferta
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.precos_oferta FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.precos_oferta TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER precos_oferta_espaco_fixo
  BEFORE UPDATE ON public.precos_oferta
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER precos_oferta_atualizado_em
  BEFORE UPDATE ON public.precos_oferta
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Atualiza a lista de blocos válidos em privado.alterar_bloco para incluir o bloco dinheiro (DIN.1).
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
    OR p_bloco NOT IN ('nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe', 'dinheiro')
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
-- Liga o bloco dinheiro nos espaços existentes do pacote artes-marciais de forma idempotente.
UPDATE public.espacos
SET blocos_ligados = pg_catalog.array_append(blocos_ligados, 'dinheiro')
WHERE pacote_id = 'artes-marciais'
  AND NOT ('dinheiro' = ANY(blocos_ligados));
