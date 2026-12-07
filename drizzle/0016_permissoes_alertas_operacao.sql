-- Permissões mínimas e reserva atômica em privado.alertas_operacao (FUN.11).
-- Tabela global de operação no schema privado (funciona mesmo sem espaços cadastrados):
-- app_sistema lê, cria e atualiza; app_usuario e app_auth não têm nenhum acesso; DELETE e TRUNCATE dão 42501.
REVOKE ALL ON TABLE privado.alertas_operacao FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE privado.alertas_operacao TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER alertas_operacao_atualizado_em
  BEFORE UPDATE ON privado.alertas_operacao
  FOR EACH ROW
  EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Função estreita para recuperar alertas presos em enviando e reservar atomicamente pendentes vencidos (FOR UPDATE SKIP LOCKED).
CREATE OR REPLACE FUNCTION privado.reservar_alertas_operacao_pendentes(
  p_agora timestamptz,
  p_limite integer DEFAULT 10,
  p_expiracao interval DEFAULT interval '15 minutes'
)
RETURNS TABLE (
  id uuid,
  conta_id text,
  medida text,
  dia_utc date,
  chave_idempotencia text,
  percentual integer,
  valor_medido bigint,
  limite_referencia bigint,
  tentativas integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limite integer;
  v_expiracao interval;
BEGIN
  v_limite := LEAST(GREATEST(COALESCE(p_limite, 10), 1), 20);
  v_expiracao := COALESCE(p_expiracao, interval '15 minutes');

  -- Recupera alertas presos em enviando além da janela de expiração (ex.: queda do Worker no meio).
  UPDATE privado.alertas_operacao a
  SET situacao = CASE WHEN a.tentativas + 1 >= 4 THEN 'desistiu' ELSE 'pendente' END,
      tentativas = a.tentativas + 1,
      iniciada_em = NULL,
      ultimo_erro = 'ENVIO_INTERROMPIDO',
      proxima_tentativa_em = CASE
        WHEN a.tentativas + 1 >= 4 THEN a.proxima_tentativa_em
        ELSE LEAST(a.proxima_tentativa_em, p_agora)
      END
  WHERE a.situacao = 'enviando'
    AND a.iniciada_em IS NOT NULL
    AND a.iniciada_em <= p_agora - v_expiracao;

  RETURN QUERY
  WITH selecionados AS (
    SELECT a.id
    FROM privado.alertas_operacao a
    WHERE a.situacao IN ('pendente', 'falhou')
      AND a.proxima_tentativa_em <= p_agora
    ORDER BY a.proxima_tentativa_em ASC, a.criado_em ASC, a.id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT v_limite
  )
  UPDATE privado.alertas_operacao a
  SET situacao = 'enviando',
      iniciada_em = p_agora
  FROM selecionados s
  WHERE a.id = s.id
  RETURNING
    a.id,
    a.conta_id,
    a.medida,
    a.dia_utc,
    a.chave_idempotencia,
    a.percentual,
    a.valor_medido,
    a.limite_referencia,
    a.tentativas;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.reservar_alertas_operacao_pendentes(timestamptz, integer, interval) FROM PUBLIC, app_usuario, app_auth, app_sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.reservar_alertas_operacao_pendentes(timestamptz, integer, interval) TO app_sistema;
