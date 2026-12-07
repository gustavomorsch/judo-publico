-- RLS em compromissos, permissões mínimas de app_sistema em espacos/grupos/compromissos
-- e listagem de espaços com blocos ligados para o agendador (AGD.4).
-- compromissos.dia e compromissos.hora_inicio representam data e horário locais no fuso espacos.fuso.
ALTER TABLE public.compromissos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY compromissos_select ON public.compromissos
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY compromissos_insert ON public.compromissos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY compromissos_update ON public.compromissos
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY compromissos_delete ON public.compromissos
  FOR DELETE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
    AND situacao = 'prevista'
    AND tipo = 'grupo'
  );
--> statement-breakpoint
CREATE POLICY compromissos_select_sistema ON public.compromissos
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY compromissos_insert_sistema ON public.compromissos
  FOR INSERT TO app_sistema
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY compromissos_update_sistema ON public.compromissos
  FOR UPDATE TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.compromissos FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.compromissos TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.compromissos TO app_sistema;
--> statement-breakpoint
CREATE POLICY espacos_select_sistema ON public.espacos
  FOR SELECT TO app_sistema
  USING (
    id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.espacos TO app_sistema;
--> statement-breakpoint
CREATE POLICY grupos_select_sistema ON public.grupos
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.grupos TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER compromissos_atualizado_em
  BEFORE UPDATE ON public.compromissos
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER compromissos_espaco_fixo
  BEFORE UPDATE ON public.compromissos
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Nova função para o agendador conhecer os blocos ligados de cada espaço sem quebrar privado.listar_espacos_agendador().
CREATE OR REPLACE FUNCTION privado.listar_espacos_agendador_com_blocos()
RETURNS TABLE (id uuid, fuso text, blocos_ligados text[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT e.id, e.fuso, e.blocos_ligados
  FROM public.espacos e
  ORDER BY e.criado_em, e.id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.listar_espacos_agendador_com_blocos() FROM PUBLIC, app_usuario, app_auth, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.listar_espacos_agendador_com_blocos() TO app_sistema;
