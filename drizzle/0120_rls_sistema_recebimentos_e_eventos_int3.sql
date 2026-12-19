-- Permissões mínimas e RLS de app_sistema em public.recebimentos e restrição de eventos da baixa automática (INT.3).
-- app_sistema recebe apenas SELECT e INSERT em public.recebimentos, restritos ao espaço ativo da sessão
-- (sem UPDATE, DELETE nem TRUNCATE). app_auth e app_publico continuam sem privilégios.
CREATE POLICY recebimentos_select_sistema ON public.recebimentos
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
CREATE POLICY recebimentos_insert_sistema ON public.recebimentos
  FOR INSERT TO app_sistema
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.recebimentos TO app_sistema;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.validar_desfazer_recebimento()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_usuario_sessao uuid;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.espaco_id IS DISTINCT FROM OLD.espaco_id
     OR NEW.cobranca_id IS DISTINCT FROM OLD.cobranca_id
     OR NEW.recebido_em IS DISTINCT FROM OLD.recebido_em
     OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos
     OR NEW.taxa_centavos IS DISTINCT FROM OLD.taxa_centavos
     OR NEW.forma IS DISTINCT FROM OLD.forma
     OR NEW.origem IS DISTINCT FROM OLD.origem
     OR NEW.id_externo IS DISTINCT FROM OLD.id_externo
     OR NEW.registrado_por IS DISTINCT FROM OLD.registrado_por
     OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
    RAISE EXCEPTION 'Somente desfeito_em e desfeito_por podem ser atualizados em recebimentos'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.desfeito_em IS NOT NULL THEN
    RAISE EXCEPTION 'Recebimento já desfeito não pode ser alterado'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.origem IS DISTINCT FROM 'manual' THEN
    RAISE EXCEPTION 'Somente recebimentos manuais podem ser desfeitos'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.desfeito_em IS NULL OR NEW.desfeito_por IS NULL THEN
    RAISE EXCEPTION 'Informe desfeito_em e desfeito_por ao desfazer recebimento'
      USING ERRCODE = '23514';
  END IF;

  IF current_user = 'app_usuario' THEN
    v_usuario_sessao := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    IF NEW.desfeito_por IS DISTINCT FROM v_usuario_sessao THEN
      RAISE EXCEPTION 'desfeito_por deve corresponder ao usuário autenticado'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.validar_desfazer_recebimento()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Equipe não vê eventos de baixa automática nem pendências do provedor; somente perfis autorizados por pode_ver_dinheiro().
CREATE POLICY eventos_int3_leitura_restrita ON public.eventos
  AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo NOT IN (
      'dinheiro.pagamento_recebido',
      'dinheiro.estorno_pendente',
      'dinheiro.pagamento_divergente',
      'dinheiro.pendencia_provedor_conferida'
    )
    OR privado.pode_ver_dinheiro()
  );
