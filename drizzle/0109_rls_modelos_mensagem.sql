-- COM.1: RLS, permissões e gatilhos de modelos_mensagem (somente dono e rahz do espaço ativo).
ALTER TABLE public.modelos_mensagem ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.modelos_mensagem FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE POLICY modelos_mensagem_select ON public.modelos_mensagem
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY modelos_mensagem_insert ON public.modelos_mensagem
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY modelos_mensagem_update ON public.modelos_mensagem
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY modelos_mensagem_delete ON public.modelos_mensagem
  FOR DELETE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.modelos_mensagem TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER modelos_mensagem_espaco_fixo
  BEFORE UPDATE ON public.modelos_mensagem
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER modelos_mensagem_atualizado_em
  BEFORE UPDATE ON public.modelos_mensagem
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
