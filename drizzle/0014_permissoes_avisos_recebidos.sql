-- RLS e permissões mínimas em privado.avisos_recebidos (FUN.9).
-- app_sistema só lê, grava e atualiza avisos do espaço ativo na sessão; app_usuario e app_auth não têm nenhum acesso.
ALTER TABLE privado.avisos_recebidos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY avisos_recebidos_sistema_espaco_ativo ON privado.avisos_recebidos
  FOR ALL TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
REVOKE ALL ON TABLE privado.avisos_recebidos FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE privado.avisos_recebidos TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER avisos_recebidos_espaco_fixo
  BEFORE UPDATE ON privado.avisos_recebidos
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Função estreita para conferir existência de espaço sem afrouxar a RLS de public.espacos.
CREATE OR REPLACE FUNCTION privado.espaco_existe(p_espaco_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_espaco_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.espacos e WHERE e.id = p_espaco_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.espaco_existe(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.espaco_existe(uuid) TO app_sistema;
--> statement-breakpoint
-- Função estreita para apagar o corpo bruto após 30 dias atravessando espaços sem expor linhas nem dar DELETE a app_sistema.
CREATE OR REPLACE FUNCTION privado.limpar_corpos_avisos_antigos(
  p_agora timestamptz,
  p_retencao interval DEFAULT interval '30 days'
)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limpos integer;
BEGIN
  UPDATE privado.avisos_recebidos a
  SET corpo = NULL
  WHERE a.corpo IS NOT NULL
    AND a.recebido_em <= p_agora - COALESCE(p_retencao, interval '30 days');
  GET DIAGNOSTICS v_limpos = ROW_COUNT;
  RETURN v_limpos;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.limpar_corpos_avisos_antigos(timestamptz, interval) FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.limpar_corpos_avisos_antigos(timestamptz, interval) TO app_sistema;
