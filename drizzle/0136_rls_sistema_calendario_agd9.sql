-- AGD.9: a rotina diária roda como app_sistema e precisa ler o calendário para não criar compromisso em dia fechado.
-- Só leitura, e só do espaço ativo. feriados é global e não tem RLS (AGD.8).
GRANT SELECT ON TABLE public.feriados TO app_sistema;
--> statement-breakpoint
CREATE POLICY excecoes_local_select_sistema ON public.excecoes_local
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.excecoes_local TO app_sistema;
--> statement-breakpoint
CREATE POLICY feriados_ignorados_select_sistema ON public.feriados_ignorados
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT ON TABLE public.feriados_ignorados TO app_sistema;
