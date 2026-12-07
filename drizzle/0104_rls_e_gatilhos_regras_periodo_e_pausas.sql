-- RLS, permissões mínimas, gatilhos de public.regras_periodo e public.pausas, e função estreita
-- privado.locais_dos_vinculos(uuid[]) para a rotina dinheiro.gerar_cobrancas (DIN.11).
-- app_usuario: SELECT, INSERT, UPDATE restritos a dono/rahz (privado.pode_ver_dinheiro()), sem DELETE nem TRUNCATE.
-- app_sistema: apenas SELECT restrito a app.espaco_id (sem escrita, DELETE nem TRUNCATE).
-- app_auth e app_publico: zero privilégios nas duas tabelas e na função.
ALTER TABLE public.regras_periodo ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY regras_periodo_select ON public.regras_periodo
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY regras_periodo_insert ON public.regras_periodo
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY regras_periodo_update ON public.regras_periodo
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
CREATE POLICY regras_periodo_select_sistema ON public.regras_periodo
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.regras_periodo
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.regras_periodo TO app_usuario;
--> statement-breakpoint
GRANT SELECT ON TABLE public.regras_periodo TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER regras_periodo_espaco_fixo
  BEFORE UPDATE ON public.regras_periodo
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER regras_periodo_atualizado_em
  BEFORE UPDATE ON public.regras_periodo
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
ALTER TABLE public.pausas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pausas_select ON public.pausas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY pausas_insert ON public.pausas
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY pausas_update ON public.pausas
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
CREATE POLICY pausas_select_sistema ON public.pausas
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.pausas
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.pausas TO app_usuario;
--> statement-breakpoint
GRANT SELECT ON TABLE public.pausas TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER pausas_espaco_fixo
  BEFORE UPDATE ON public.pausas
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER pausas_atualizado_em
  BEFORE UPDATE ON public.pausas
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Função estreita para a rotina dinheiro.gerar_cobrancas (app_sistema) resolver local_id
-- dos vínculos do espaço ativo sem conceder acesso à tabela public.vinculos para app_sistema.
CREATE OR REPLACE FUNCTION privado.locais_dos_vinculos(p_vinculos_ids uuid[])
RETURNS TABLE (vinculo_id uuid, local_id uuid)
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
  SELECT v.id AS vinculo_id, v.local_id
  FROM public.vinculos v
  WHERE v.espaco_id = v_espaco
    AND v.id = ANY(p_vinculos_ids);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.locais_dos_vinculos(uuid[])
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.locais_dos_vinculos(uuid[]) TO app_sistema;
