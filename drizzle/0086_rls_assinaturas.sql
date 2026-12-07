-- RLS, permissões mínimas e gatilhos de public.assinaturas (DIN.4).
-- PR-11 ajustada (05/12): app_usuario usa exclusivamente privado.pode_ver_dinheiro() (0082),
-- junto de espaco_id = app.espaco_id e privado.e_membro(espaco_id).
-- app_sistema recebe apenas SELECT, INSERT e UPDATE restritos ao espaço ativo para a rotina
-- que escuta pessoas.vinculo_encerrado e pessoas.grupo_trocado.
ALTER TABLE public.assinaturas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY assinaturas_select ON public.assinaturas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY assinaturas_insert ON public.assinaturas
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.pode_ver_dinheiro()
  );
--> statement-breakpoint
CREATE POLICY assinaturas_update ON public.assinaturas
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
CREATE POLICY assinaturas_select_sistema ON public.assinaturas
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY assinaturas_insert_sistema ON public.assinaturas
  FOR INSERT TO app_sistema
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY assinaturas_update_sistema ON public.assinaturas
  FOR UPDATE TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.assinaturas FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.assinaturas TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.assinaturas TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER assinaturas_espaco_fixo
  BEFORE UPDATE ON public.assinaturas
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER assinaturas_atualizado_em
  BEFORE UPDATE ON public.assinaturas
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
