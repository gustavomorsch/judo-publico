-- Papel do sistema (agendador e webhooks): sem BYPASSRLS, sem login, sem ser dono de tabelas e sem acesso ao schema auth.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'app_sistema') THEN
    CREATE ROLE app_sistema NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  EXECUTE pg_catalog.format('GRANT app_sistema TO %I', current_user);
END
$$;
--> statement-breakpoint
-- Revoga tudo em auth e privado para app_sistema, mantendo apenas permissões mínimas explícitas.
REVOKE ALL ON SCHEMA auth FROM app_sistema;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM app_sistema;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA auth FROM app_sistema;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA auth REVOKE ALL ON TABLES FROM app_sistema;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA auth REVOKE ALL ON FUNCTIONS FROM app_sistema;
--> statement-breakpoint
REVOKE ALL ON SCHEMA privado FROM app_sistema;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA privado FROM app_sistema;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA privado FROM app_sistema;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON TABLES FROM app_sistema;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA privado REVOKE ALL ON FUNCTIONS FROM app_sistema;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM app_sistema;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO app_sistema;
--> statement-breakpoint
GRANT USAGE ON SCHEMA privado TO app_sistema;
--> statement-breakpoint
-- Função estreita para o agendador listar apenas id e fuso dos espaços, sem afrouxar a RLS de espacos.
CREATE OR REPLACE FUNCTION privado.listar_espacos_agendador()
RETURNS TABLE (id uuid, fuso text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT e.id, e.fuso
  FROM public.espacos e
  ORDER BY e.id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.listar_espacos_agendador() FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.listar_espacos_agendador() TO app_sistema;
--> statement-breakpoint
-- Função estreita para recuperar tarefas presas em rodando e reservar atomicamente até 50 tarefas vencidas.
CREATE OR REPLACE FUNCTION privado.reservar_tarefas_pendentes(
  p_agora timestamptz,
  p_limite integer DEFAULT 50,
  p_expiracao_rodando interval DEFAULT interval '15 minutes'
)
RETURNS TABLE (id uuid, espaco_id uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limite integer;
  v_expiracao interval;
BEGIN
  v_limite := LEAST(GREATEST(COALESCE(p_limite, 50), 1), 50);
  v_expiracao := COALESCE(p_expiracao_rodando, interval '15 minutes');

  -- Recupera tarefas presas em rodando além da janela de expiração (ex.: queda do Worker no meio).
  UPDATE public.tarefas t
  SET situacao = CASE WHEN t.tentativas + 1 >= 4 THEN 'desistiu' ELSE 'pendente' END,
      tentativas = t.tentativas + 1,
      iniciada_em = NULL,
      ultimo_erro = 'EXECUCAO_INTERROMPIDA',
      proxima_tentativa_em = CASE
        WHEN t.tentativas + 1 >= 4 THEN t.proxima_tentativa_em
        ELSE LEAST(t.proxima_tentativa_em, p_agora)
      END,
      concluida_em = CASE
        WHEN t.tentativas + 1 >= 4 THEN p_agora
        ELSE t.concluida_em
      END
  WHERE t.situacao = 'rodando'
    AND t.iniciada_em IS NOT NULL
    AND t.iniciada_em <= p_agora - v_expiracao;

  RETURN QUERY
  WITH selecionadas AS (
    SELECT t.id
    FROM public.tarefas t
    WHERE t.situacao IN ('pendente', 'falhou')
      AND t.proxima_tentativa_em <= p_agora
    ORDER BY t.proxima_tentativa_em ASC, t.criado_em ASC, t.id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT v_limite
  )
  UPDATE public.tarefas t
  SET situacao = 'rodando',
      iniciada_em = p_agora
  FROM selecionadas s
  WHERE t.id = s.id
  RETURNING t.id, t.espaco_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.reservar_tarefas_pendentes(timestamptz, integer, interval) FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.reservar_tarefas_pendentes(timestamptz, integer, interval) TO app_sistema;
--> statement-breakpoint
-- RLS habilitada em public.tarefas (sem alterar políticas de espacos, membros, organizacoes ou pessoas).
ALTER TABLE public.tarefas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tarefas_sistema_espaco_ativo ON public.tarefas
  FOR ALL TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY tarefas_usuario_leitura_ativo ON public.tarefas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
-- Permissões mínimas: app_usuario só lê; app_sistema lê, cria e atualiza; DELETE e TRUNCATE dão 42501.
REVOKE ALL ON TABLE public.tarefas FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT SELECT ON TABLE public.tarefas TO app_usuario;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.tarefas TO app_sistema;
--> statement-breakpoint
-- Gatilhos de atualizado_em e imutabilidade de espaco_id.
CREATE TRIGGER tarefas_atualizado_em
  BEFORE UPDATE ON public.tarefas
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER tarefas_espaco_fixo
  BEFORE UPDATE ON public.tarefas
  FOR EACH ROW
  EXECUTE FUNCTION privado.impedir_troca_de_espaco();
