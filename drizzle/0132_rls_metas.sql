-- RLS, privilégios mínimos e gatilhos de public.metas (GES.4).
-- Apenas dono e rahz leem, criam e editam metas (equipe recebe 0 linhas; há metas financeiras, PR-11).
-- Sem DELETE nem TRUNCATE para app_usuario (encerramento via ativa = false).
ALTER TABLE public.metas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY metas_select ON public.metas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY metas_insert ON public.metas
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
    AND criado_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY metas_update ON public.metas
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
REVOKE ALL ON TABLE public.metas FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.metas TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER metas_espaco_fixo
  BEFORE UPDATE ON public.metas
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER metas_atualizado_em
  BEFORE UPDATE ON public.metas
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Equipe não vê eventos de metas, pois podem envolver valores financeiros.
CREATE POLICY eventos_ges4_leitura_restrita ON public.eventos
  AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo NOT IN ('gestao.meta_criada', 'gestao.meta_atualizada', 'gestao.meta_encerrada')
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
