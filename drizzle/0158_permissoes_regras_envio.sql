-- COM.6: leitura de aceite sem conceder acesso à tabela ao agendador.
CREATE FUNCTION privado.tem_aceite_mensagens(p uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
BEGIN
  IF e IS NULL THEN RETURN false; END IF;
  IF current_setting('role') <> 'app_sistema' AND
     NOT (privado.e_membro(e) AND privado.papel_atual() IN ('dono', 'rahz')) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.termos t
    JOIN LATERAL (SELECT id FROM public.termo_versoes
      WHERE espaco_id = e AND termo_id = t.id ORDER BY versao DESC LIMIT 1) v ON true
    JOIN public.aceites a ON a.espaco_id = e AND a.termo_versao_id = v.id
    WHERE t.espaco_id = e AND t.tipo = 'mensagens' AND a.aceito_por = p
  );
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.tem_aceite_mensagens(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.tem_aceite_mensagens(uuid) TO app_usuario, app_sistema;
--> statement-breakpoint
CREATE FUNCTION privado.salvar_regras_mensagens(inicio smallint, fim smallint, limite smallint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
BEGIN
  IF e IS NULL OR NOT privado.e_membro(e) OR privado.papel_atual() IS DISTINCT FROM 'dono' THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  UPDATE public.espacos SET silencio_inicio = inicio, silencio_fim = fim, limite_semanal_mensagens = limite WHERE id = e;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.salvar_regras_mensagens(smallint, smallint, smallint) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.salvar_regras_mensagens(smallint, smallint, smallint) TO app_usuario;
--> statement-breakpoint
-- Só a API ainda na fila pode voltar ao assistido. O sistema não ganha edição do texto ou destinatário.
DROP POLICY mensagens_update_api_sistema ON public.mensagens;
--> statement-breakpoint
CREATE POLICY mensagens_update_api_sistema ON public.mensagens FOR UPDATE TO app_sistema
USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND canal = 'api')
WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  AND (canal = 'api' OR (canal = 'whatsapp_assistido' AND situacao = 'preparada' AND tentativa_em IS NULL)));
--> statement-breakpoint
GRANT UPDATE (canal, agendada_para, motivo_regra) ON public.mensagens TO app_sistema;
--> statement-breakpoint
-- Baixa/cancelamento da origem, na mesma transação do dinheiro. A tarefa depois encontra a mensagem resolvida.
CREATE FUNCTION privado.cancelar_api_na_fila(bloco text, origem uuid) RETURNS TABLE(id uuid, pessoa_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e uuid := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
BEGIN
  IF e IS NULL OR NOT privado.e_membro(e) OR privado.papel_atual() NOT IN ('dono', 'rahz') THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY UPDATE public.mensagens m
    SET situacao = 'falhou', falha_codigo = 'ORIGEM_RESOLVIDA', motivo_regra = 'Origem resolvida antes do envio.', agendada_para = NULL
    WHERE m.espaco_id = e AND m.origem_bloco = bloco AND m.origem_id = origem AND m.canal = 'api' AND m.situacao = 'na_fila'
    RETURNING m.id, m.pessoa_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.cancelar_api_na_fila(text, uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.cancelar_api_na_fila(text, uuid) TO app_usuario;

--> statement-breakpoint
-- Mesmo alcance dos eventos de mensagem do COM.2 e DIN.15: equipe não lê regras nem exceções do limite.
CREATE POLICY eventos_com6_leitura_restrita ON public.eventos AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo NOT IN ('comunicacao.limite_excedido_urgente', 'comunicacao.regras_alteradas')
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
