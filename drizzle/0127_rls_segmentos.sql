-- PES.10: RLS e permissões de segmentos. Todo membro do espaço lê; só dono e rahz criam e apagam; ninguém edita.
ALTER TABLE public.segmentos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.segmentos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE POLICY segmentos_select ON public.segmentos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY segmentos_insert ON public.segmentos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
    AND criado_por = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY segmentos_delete ON public.segmentos
  FOR DELETE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE public.segmentos TO app_usuario;
--> statement-breakpoint
-- Sem GRANT de UPDATE; o gatilho protege o espaço também de quem rodar como dono do banco.
CREATE TRIGGER segmentos_espaco_fixo
  BEFORE UPDATE ON public.segmentos
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
