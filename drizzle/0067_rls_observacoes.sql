-- fabrica: sem-atualizado observacoes e leituras_saude são registros imutáveis, só de acréscimo.
ALTER TABLE public.observacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.leituras_saude ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.observacoes, public.leituras_saude FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.observacoes, public.leituras_saude TO app_usuario;
--> statement-breakpoint
CREATE POLICY observacoes_leitura ON public.observacoes FOR SELECT TO app_usuario
USING (
  espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  AND privado.e_membro(espaco_id)
  AND (NOT saude OR privado.papel_atual() IN ('dono', 'rahz'))
);
--> statement-breakpoint
CREATE POLICY observacoes_insercao ON public.observacoes FOR INSERT TO app_usuario
WITH CHECK (
  espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  AND privado.e_membro(espaco_id)
  AND privado.papel_atual() IN ('equipe', 'dono', 'rahz')
  AND autor_id = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
  AND criado_em = pg_catalog.now()
);
--> statement-breakpoint
CREATE POLICY leituras_saude_leitura ON public.leituras_saude FOR SELECT TO app_usuario
USING (
  espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  AND privado.e_membro(espaco_id)
  AND privado.papel_atual() IN ('dono', 'rahz')
);
--> statement-breakpoint
CREATE POLICY leituras_saude_insercao ON public.leituras_saude FOR INSERT TO app_usuario
WITH CHECK (
  espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  AND privado.e_membro(espaco_id)
  AND privado.papel_atual() IN ('dono', 'rahz')
  AND leitor_id = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
  AND lido_em = pg_catalog.now()
  AND EXISTS (SELECT 1 FROM public.observacoes o WHERE o.espaco_id = leituras_saude.espaco_id AND o.id = observacao_id AND o.saude)
);
--> statement-breakpoint
CREATE TRIGGER observacoes_espaco_imutavel BEFORE UPDATE OF espaco_id ON public.observacoes
FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER leituras_saude_espaco_imutavel BEFORE UPDATE OF espaco_id ON public.leituras_saude
FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- A equipe recebe somente uma contagem, sem IDs, autoria, datas ou conteúdo das linhas ocultas.
CREATE FUNCTION privado.contar_saude_restrita(p_pessoa_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::integer FROM public.observacoes o
  WHERE o.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(o.espaco_id)
    AND privado.papel_atual() = 'equipe'
    AND o.pessoa_id = p_pessoa_id AND o.saude
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.contar_saude_restrita(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.contar_saude_restrita(uuid) TO app_usuario;
