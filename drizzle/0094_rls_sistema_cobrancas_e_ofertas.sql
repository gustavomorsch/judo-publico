-- Permissões mínimas e políticas de RLS de app_sistema para a rotina diária de geração de cobranças (DIN.7).
-- app_sistema recebe:
--   - SELECT em public.ofertas (para ler nome, tipo e periodicidade da oferta);
--   - SELECT, INSERT e UPDATE em public.cobrancas (sem DELETE nem TRUNCATE);
--   - SELECT e INSERT em public.cobranca_itens (sem UPDATE, DELETE nem TRUNCATE);
--   - ZERO privilégios em public.recebimentos;
--   - EXECUTE na função estreita privado.cobranca_tem_recebimento(uuid), restrita ao espaço ativo da sessão.
-- Nenhuma permissão nova é concedida a app_usuario, app_auth ou app_publico.
CREATE POLICY ofertas_select_sistema ON public.ofertas
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY cobrancas_select_sistema ON public.cobrancas
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY cobrancas_insert_sistema ON public.cobrancas
  FOR INSERT TO app_sistema
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY cobrancas_update_sistema ON public.cobrancas
  FOR UPDATE TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY cobranca_itens_select_sistema ON public.cobranca_itens
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY cobranca_itens_insert_sistema ON public.cobranca_itens
  FOR INSERT TO app_sistema
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.ofertas TO app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.cobrancas TO app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.cobranca_itens TO app_sistema;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.cobranca_tem_recebimento(p_cobranca_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
BEGIN
  IF p_cobranca_id IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;

  IF v_espaco IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.recebimentos r
    WHERE r.espaco_id = v_espaco
      AND r.cobranca_id = p_cobranca_id
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.cobranca_tem_recebimento(uuid)
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.cobranca_tem_recebimento(uuid) TO app_sistema;
