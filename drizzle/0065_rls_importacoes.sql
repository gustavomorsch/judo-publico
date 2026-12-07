ALTER TABLE public.importacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY importacoes_select ON public.importacoes FOR SELECT TO app_usuario
USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.papel_atual() IN ('dono', 'rahz'));
--> statement-breakpoint
CREATE POLICY importacoes_insert ON public.importacoes FOR INSERT TO app_usuario
WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.papel_atual() IN ('dono', 'rahz') AND criado_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY importacoes_update ON public.importacoes FOR UPDATE TO app_usuario
USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.papel_atual() IN ('dono', 'rahz'))
WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.papel_atual() IN ('dono', 'rahz'));
--> statement-breakpoint
REVOKE ALL ON public.importacoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.importacoes TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER importacoes_espaco_fixo BEFORE UPDATE ON public.importacoes FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER importacoes_atualizado_em BEFORE UPDATE ON public.importacoes FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
