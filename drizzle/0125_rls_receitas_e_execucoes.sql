-- AUT.2: RLS, permissões mínimas e gatilhos de receitas e execucoes.
ALTER TABLE public.receitas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.execucoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.receitas FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
REVOKE ALL ON TABLE public.execucoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Dono e rahz ligam e ajustam as receitas do espaço. A equipe não lê nada: uma execução pode apontar
-- para evento restrito (dinheiro, mensagens) que ela não veria em eventos.
CREATE POLICY receitas_select ON public.receitas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY receitas_insert ON public.receitas
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY receitas_update ON public.receitas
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
CREATE POLICY execucoes_select ON public.execucoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
-- UPDATE só das colunas de ajuste: ligada_em e cursor_em são do banco e do despachante.
GRANT SELECT, INSERT ON TABLE public.receitas TO app_usuario;
--> statement-breakpoint
GRANT UPDATE (ligada, modo, parametros) ON TABLE public.receitas TO app_usuario;
--> statement-breakpoint
GRANT SELECT ON TABLE public.execucoes TO app_usuario;
--> statement-breakpoint
CREATE POLICY receitas_select_sistema ON public.receitas
  FOR SELECT TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY receitas_update_sistema ON public.receitas
  FOR UPDATE TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid)
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY execucoes_select_sistema ON public.execucoes
  FOR SELECT TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY execucoes_insert_sistema ON public.execucoes
  FOR INSERT TO app_sistema
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY execucoes_update_sistema ON public.execucoes
  FOR UPDATE TO app_sistema
  USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid)
  WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT ON TABLE public.receitas TO app_sistema;
--> statement-breakpoint
GRANT UPDATE (cursor_em) ON TABLE public.receitas TO app_sistema;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.execucoes TO app_sistema;
--> statement-breakpoint
GRANT UPDATE (situacao, resultado, concluida_em) ON TABLE public.execucoes TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER receitas_espaco_fixo
  BEFORE UPDATE ON public.receitas
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER execucoes_espaco_fixo
  BEFORE UPDATE ON public.execucoes
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- O avanço do cursor não conta como alteração feita por alguém.
CREATE TRIGGER receitas_atualizado_em
  BEFORE UPDATE OF ligada, modo, parametros ON public.receitas
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE TRIGGER execucoes_atualizado_em
  BEFORE UPDATE ON public.execucoes
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Ligar (ou religar) recomeça do relógio do banco, o mesmo de eventos.ocorrido_em: o histórico não dispara.
CREATE FUNCTION privado.marcar_receita_ligada()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.ligada_em := CASE WHEN NEW.ligada THEN pg_catalog.clock_timestamp() END;
    NEW.cursor_em := NULL;
  ELSIF NEW.ligada AND NOT OLD.ligada THEN
    NEW.ligada_em := pg_catalog.clock_timestamp();
    NEW.cursor_em := NULL;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.marcar_receita_ligada()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER receitas_marcar_ligada
  BEFORE INSERT OR UPDATE OF ligada ON public.receitas
  FOR EACH ROW EXECUTE FUNCTION privado.marcar_receita_ligada();
--> statement-breakpoint
-- A tarefa que desiste marca a execução como falha, inclusive quando a desistência vem da recuperação de
-- tarefa interrompida, que não passa pelo executor. "Tentar de novo" (AUT.1) devolve a execução a agendada.
CREATE FUNCTION privado.refletir_tarefa_em_execucao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_execucao text := NEW.dados ->> 'execucaoId';
BEGIN
  -- Este gatilho roda dentro da reserva da fila, que é de todos os espaços: um ID inválido não pode lançar erro.
  IF v_execucao IS NULL OR v_execucao !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  IF NEW.situacao = 'desistiu' THEN
    UPDATE public.execucoes
    SET situacao = 'falhou',
        resultado = pg_catalog.jsonb_build_object('motivo', COALESCE(NEW.ultimo_erro, 'ERRO_DESCONHECIDO')),
        concluida_em = COALESCE(NEW.concluida_em, pg_catalog.now())
    WHERE espaco_id = NEW.espaco_id
      AND id = v_execucao::uuid
      AND situacao = 'agendada';
  ELSE
    UPDATE public.execucoes
    SET situacao = 'agendada', resultado = '{}'::jsonb, concluida_em = NULL
    WHERE espaco_id = NEW.espaco_id
      AND id = v_execucao::uuid
      AND situacao = 'falhou';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.refletir_tarefa_em_execucao()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER tarefas_refletir_execucao
  AFTER UPDATE OF situacao ON public.tarefas
  FOR EACH ROW
  WHEN (
    NEW.tipo = 'automacoes.executar_receita'
    AND NEW.situacao IS DISTINCT FROM OLD.situacao
    AND (NEW.situacao = 'desistiu' OR (OLD.situacao = 'desistiu' AND NEW.situacao = 'pendente'))
  )
  EXECUTE FUNCTION privado.refletir_tarefa_em_execucao();
--> statement-breakpoint
-- LGPD: apagar a pessoa leva junto a execução cujo alvo é ela e limpa resultado que guarde o ID dela.
CREATE FUNCTION privado.limpar_execucoes_da_pessoa()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.execucoes WHERE espaco_id = OLD.espaco_id AND gatilho_id = OLD.id;
  UPDATE public.execucoes
  SET resultado = '{}'::jsonb
  WHERE espaco_id = OLD.espaco_id
    AND pg_catalog.strpos(resultado::text, OLD.id::text) > 0;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.limpar_execucoes_da_pessoa()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER pessoas_limpar_execucoes
  AFTER DELETE ON public.pessoas
  FOR EACH ROW EXECUTE FUNCTION privado.limpar_execucoes_da_pessoa();
