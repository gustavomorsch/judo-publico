-- RLS e gatilhos de public.descontos (DIN.2).
-- PR-11 ajustada (05/12): usa exclusivamente privado.pode_ver_dinheiro() (criada na 0082),
-- junto de espaco_id = app.espaco_id e privado.e_membro(espaco_id).
ALTER TABLE public.descontos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY descontos_select ON public.descontos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY descontos_insert ON public.descontos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY descontos_update ON public.descontos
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
REVOKE ALL ON TABLE public.descontos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- UPDATE existe apenas para desativar/reativar descontos (campo ativo, limitado no serviço).
GRANT SELECT, INSERT, UPDATE ON TABLE public.descontos TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER descontos_espaco_fixo
  BEFORE UPDATE ON public.descontos
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER descontos_atualizado_em
  BEFORE UPDATE ON public.descontos
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
