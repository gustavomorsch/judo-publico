-- ATD.4: preenchimento inicial de primeira_resposta_humana_em e pendente_desde, permissão de UPDATE apenas em
-- resolvido_por, resolvido_em e resolvido_ate para dono em public.contatos_recebidos, gatilho que fixa resolvido_por
-- pela sessão sem aceitar outro usuário e restrição do evento atendimento.contato_resolvido.

UPDATE public.contatos_recebidos
SET primeira_resposta_humana_em = respondido_humano_em
WHERE respondido_humano_em IS NOT NULL
  AND primeira_resposta_humana_em IS NULL;
--> statement-breakpoint
UPDATE public.contatos_recebidos
SET pendente_desde = CASE
  WHEN respondido_humano_em IS NULL THEN recebido_em
  ELSE ultima_mensagem_em
END
WHERE situacao = 'pendente'
  AND pendente_desde IS NULL;
--> statement-breakpoint
CREATE POLICY contatos_recebidos_update ON public.contatos_recebidos
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() = 'dono'
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() = 'dono'
  );
--> statement-breakpoint
GRANT UPDATE (resolvido_por, resolvido_em, resolvido_ate) ON TABLE public.contatos_recebidos TO app_usuario;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.validar_resolucao_contato_recebido()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_usuario_sessao uuid;
BEGIN
  IF current_user = 'app_usuario' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.espaco_id IS DISTINCT FROM OLD.espaco_id
       OR NEW.canal IS DISTINCT FROM OLD.canal
       OR NEW.telefone IS DISTINCT FROM OLD.telefone
       OR NEW.pessoa_id IS DISTINCT FROM OLD.pessoa_id
       OR NEW.tipo_reconhecido IS DISTINCT FROM OLD.tipo_reconhecido
       OR NEW.recebido_em IS DISTINCT FROM OLD.recebido_em
       OR NEW.ultima_mensagem_em IS DISTINCT FROM OLD.ultima_mensagem_em
       OR NEW.respondido_auto_em IS DISTINCT FROM OLD.respondido_auto_em
       OR NEW.respondido_humano_em IS DISTINCT FROM OLD.respondido_humano_em
       OR NEW.primeira_resposta_humana_em IS DISTINCT FROM OLD.primeira_resposta_humana_em
       OR NEW.pendente_desde IS DISTINCT FROM OLD.pendente_desde
       OR NEW.situacao IS DISTINCT FROM OLD.situacao
       OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
      RAISE EXCEPTION 'Somente resolvido_por, resolvido_em e resolvido_ate podem ser atualizados em contatos_recebidos'
        USING ERRCODE = '42501';
    END IF;

    BEGIN
      v_usuario_sessao := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_usuario_sessao := NULL;
    END;

    IF v_usuario_sessao IS NULL THEN
      RAISE EXCEPTION 'Sessão de usuário obrigatória para resolver contato'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.resolvido_em IS NULL OR NEW.resolvido_ate IS NULL THEN
      RAISE EXCEPTION 'Informe resolvido_em e resolvido_ate ao resolver contato'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.resolvido_ate > OLD.ultima_mensagem_em THEN
      RAISE EXCEPTION 'resolvido_ate não pode ser posterior a ultima_mensagem_em'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.resolvido_por IS NOT NULL
       AND NEW.resolvido_por IS DISTINCT FROM v_usuario_sessao
       AND (
         NEW.resolvido_por IS DISTINCT FROM OLD.resolvido_por
         OR (
           NEW.resolvido_em IS NOT DISTINCT FROM OLD.resolvido_em
           AND NEW.resolvido_ate IS NOT DISTINCT FROM OLD.resolvido_ate
         )
       ) THEN
      RAISE EXCEPTION 'resolvido_por deve corresponder ao usuário autenticado'
        USING ERRCODE = '42501';
    END IF;

    NEW.resolvido_por := v_usuario_sessao;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.validar_resolucao_contato_recebido()
  FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER contatos_recebidos_validar_resolucao
  BEFORE UPDATE ON public.contatos_recebidos
  FOR EACH ROW EXECUTE FUNCTION privado.validar_resolucao_contato_recebido();
--> statement-breakpoint
-- Evento próprio de resolução manual fica restrito a dono e rahz, nunca visível para equipe.
CREATE POLICY eventos_atd4_leitura_restrita ON public.eventos AS RESTRICTIVE
  FOR SELECT TO app_usuario
  USING (
    tipo NOT IN ('atendimento.contato_resolvido')
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
