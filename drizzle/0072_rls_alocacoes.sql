ALTER TABLE public.alocacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.alocacoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.alocacoes TO app_usuario;
--> statement-breakpoint
CREATE POLICY alocacoes_select ON public.alocacoes FOR SELECT TO app_usuario USING (
 espaco_id = NULLIF(current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id)
 AND (privado.papel_atual() IN ('dono','rahz') OR EXISTS (
 SELECT 1 FROM public.contratos_equipe ce WHERE ce.espaco_id = alocacoes.espaco_id AND ce.pessoa_id = alocacoes.pessoa_id AND ce.usuario_id = NULLIF(current_setting('app.usuario_id', true), '')::uuid)));
--> statement-breakpoint
CREATE POLICY alocacoes_insert ON public.alocacoes FOR INSERT TO app_usuario WITH CHECK (
 espaco_id = NULLIF(current_setting('app.espaco_id', true), '')::uuid AND privado.papel_atual() IN ('dono','rahz'));
--> statement-breakpoint
CREATE POLICY alocacoes_update ON public.alocacoes FOR UPDATE TO app_usuario USING (
 espaco_id = NULLIF(current_setting('app.espaco_id', true), '')::uuid AND privado.papel_atual() IN ('dono','rahz')) WITH CHECK (
 espaco_id = NULLIF(current_setting('app.espaco_id', true), '')::uuid AND privado.papel_atual() IN ('dono','rahz'));
--> statement-breakpoint
CREATE TRIGGER alocacoes_espaco_fixo BEFORE UPDATE ON public.alocacoes FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER alocacoes_atualizado_em BEFORE UPDATE ON public.alocacoes FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Serializa por grupo para impedir dois titulares ou períodos duplicados em gravações concorrentes.
CREATE FUNCTION privado.conferir_alocacao() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 PERFORM 1 FROM public.grupos WHERE espaco_id = NEW.espaco_id AND id = NEW.grupo_id FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.contratos_equipe ce WHERE ce.espaco_id = NEW.espaco_id AND ce.pessoa_id = NEW.pessoa_id
   AND ce.inicio_em <= NEW.inicio_em AND (ce.fim_em IS NULL OR (NEW.fim_em IS NOT NULL AND ce.fim_em >= NEW.fim_em))) THEN
   RAISE EXCEPTION 'Contrato não cobre o período' USING ERRCODE = 'EQP01';
 END IF;
 IF EXISTS (SELECT 1 FROM public.alocacoes a WHERE a.espaco_id = NEW.espaco_id AND a.grupo_id = NEW.grupo_id AND a.id <> NEW.id
   AND (a.pessoa_id = NEW.pessoa_id OR (a.papel = 'titular' AND NEW.papel = 'titular'))
   AND daterange(a.inicio_em,a.fim_em,'[)') && daterange(NEW.inicio_em,NEW.fim_em,'[)')) THEN
   RAISE EXCEPTION 'Alocação sobreposta' USING ERRCODE = 'EQP02';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conferir_alocacao() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER alocacoes_conferir BEFORE INSERT OR UPDATE ON public.alocacoes FOR EACH ROW EXECUTE FUNCTION privado.conferir_alocacao();
--> statement-breakpoint
-- Sem recursão de RLS: identidade e espaço vêm exclusivamente da sessão revalidada.
CREATE FUNCTION privado.grupos_do_usuario() RETURNS TABLE (grupo_id uuid, papel text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT a.grupo_id, a.papel FROM public.alocacoes a
 JOIN public.contratos_equipe ce ON ce.espaco_id = a.espaco_id AND ce.pessoa_id = a.pessoa_id
 JOIN public.espacos e ON e.id = a.espaco_id
 WHERE a.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
 AND privado.e_membro(a.espaco_id)
 AND ce.usuario_id = NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid
 AND ce.inicio_em <= (pg_catalog.now() AT TIME ZONE e.fuso)::date
 AND (ce.fim_em IS NULL OR ce.fim_em > (pg_catalog.now() AT TIME ZONE e.fuso)::date)
 AND a.inicio_em <= (pg_catalog.now() AT TIME ZONE e.fuso)::date
 AND (a.fim_em IS NULL OR a.fim_em > (pg_catalog.now() AT TIME ZONE e.fuso)::date)
$$;
--> statement-breakpoint
CREATE FUNCTION privado.pode_acessar_grupo(p_grupo uuid, p_titular boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT privado.papel_atual() IN ('dono','rahz') OR EXISTS (
 SELECT 1 FROM privado.grupos_do_usuario() g WHERE g.grupo_id = p_grupo AND (NOT p_titular OR g.papel = 'titular'))
$$;
--> statement-breakpoint
CREATE FUNCTION privado.pode_acessar_pessoa(p_pessoa uuid, p_saude boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT privado.e_membro(NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid) AND (
 privado.papel_atual() IN ('dono','rahz') OR EXISTS (
 SELECT 1 FROM public.vinculos v JOIN privado.grupos_do_usuario() g ON g.grupo_id = v.grupo_id
 JOIN public.espacos e ON e.id = v.espaco_id
 WHERE v.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
 AND v.pessoa_id = p_pessoa AND (NOT p_saude OR g.papel = 'titular')
 AND v.inicio_em <= (pg_catalog.now() AT TIME ZONE e.fuso)::date
 AND (v.fim_em IS NULL OR v.fim_em > (pg_catalog.now() AT TIME ZONE e.fuso)::date))
 -- Contatos da família visíveis somente quando ligados a um cadastro autorizado; nunca concedem saúde.
 OR (NOT p_saude AND EXISTS (
 SELECT 1 FROM public.relacoes r JOIN public.vinculos v ON v.espaco_id = r.espaco_id AND v.pessoa_id = r.pessoa_id
 JOIN privado.grupos_do_usuario() g ON g.grupo_id = v.grupo_id JOIN public.espacos e ON e.id = v.espaco_id
 WHERE r.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND r.relacionada_id = p_pessoa
 AND v.inicio_em <= (pg_catalog.now() AT TIME ZONE e.fuso)::date AND (v.fim_em IS NULL OR v.fim_em > (pg_catalog.now() AT TIME ZONE e.fuso)::date))))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.grupos_do_usuario() FROM PUBLIC, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.grupos_do_usuario() TO app_usuario;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.pode_acessar_grupo(uuid, boolean) FROM PUBLIC, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.pode_acessar_grupo(uuid, boolean) TO app_usuario;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.pode_acessar_pessoa(uuid, boolean) FROM PUBLIC, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.pode_acessar_pessoa(uuid, boolean) TO app_usuario;
--> statement-breakpoint
CREATE POLICY grupos_alocacao_leitura ON public.grupos AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.pode_acessar_grupo(id));
--> statement-breakpoint
CREATE POLICY compromissos_alocacao_leitura ON public.compromissos AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.pode_acessar_grupo(grupo_id));
--> statement-breakpoint
CREATE POLICY vinculos_alocacao_leitura ON public.vinculos AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.pode_acessar_grupo(grupo_id));
--> statement-breakpoint
-- Só a transação que criou a pessoa/relação pode lê-la sem vínculo, para montar o cadastro rápido.
-- xmin não pode ser escolhido pelo cliente e não concede acesso após COMMIT.
CREATE POLICY pessoas_alocacao_leitura ON public.pessoas AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.pode_acessar_pessoa(id) OR xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text);
--> statement-breakpoint
CREATE POLICY relacoes_alocacao_leitura ON public.relacoes AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.pode_acessar_pessoa(pessoa_id) OR xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text);
--> statement-breakpoint
CREATE POLICY presencas_alocacao_leitura ON public.presencas AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.papel_atual() IN ('dono','rahz') OR EXISTS (SELECT 1 FROM public.compromissos c WHERE c.espaco_id = presencas.espaco_id AND c.id = presencas.compromisso_id AND privado.pode_acessar_grupo(c.grupo_id)));
--> statement-breakpoint
CREATE POLICY observacoes_alocacao_leitura ON public.observacoes AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.pode_acessar_pessoa(pessoa_id));
--> statement-breakpoint
CREATE POLICY progressoes_alocacao_leitura ON public.progressoes AS RESTRICTIVE FOR SELECT TO app_usuario USING (privado.pode_acessar_pessoa(pessoa_id));
--> statement-breakpoint
CREATE POLICY pessoas_alocacao_update ON public.pessoas AS RESTRICTIVE FOR UPDATE TO app_usuario USING (privado.pode_acessar_pessoa(id) OR xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text) WITH CHECK (privado.pode_acessar_pessoa(id) OR xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text);
--> statement-breakpoint
CREATE POLICY relacoes_alocacao_update ON public.relacoes AS RESTRICTIVE FOR UPDATE TO app_usuario USING (privado.pode_acessar_pessoa(pessoa_id) OR xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text) WITH CHECK (privado.pode_acessar_pessoa(pessoa_id) OR xmin::text = pg_catalog.pg_current_xact_id_if_assigned()::text);
--> statement-breakpoint
CREATE POLICY observacoes_alocacao_insert ON public.observacoes AS RESTRICTIVE FOR INSERT TO app_usuario WITH CHECK (privado.pode_acessar_pessoa(pessoa_id));
--> statement-breakpoint
CREATE POLICY presencas_alocacao_insert ON public.presencas AS RESTRICTIVE FOR INSERT TO app_usuario WITH CHECK (
 privado.papel_atual() IN ('dono','rahz') OR EXISTS (SELECT 1 FROM public.compromissos c WHERE c.espaco_id = presencas.espaco_id AND c.id = presencas.compromisso_id AND privado.pode_acessar_grupo(c.grupo_id)));
--> statement-breakpoint
ALTER POLICY observacoes_leitura ON public.observacoes USING (
 espaco_id = NULLIF(current_setting('app.espaco_id',true),'')::uuid AND privado.e_membro(espaco_id)
 AND (NOT saude OR privado.pode_acessar_pessoa(pessoa_id, true)));
--> statement-breakpoint
ALTER POLICY leituras_saude_insercao ON public.leituras_saude WITH CHECK (
 espaco_id = NULLIF(current_setting('app.espaco_id',true),'')::uuid AND privado.e_membro(espaco_id)
 AND leitor_id = NULLIF(current_setting('app.usuario_id',true),'')::uuid AND lido_em = pg_catalog.now()
 AND EXISTS (SELECT 1 FROM public.observacoes o WHERE o.espaco_id = leituras_saude.espaco_id AND o.id = observacao_id AND o.saude));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION privado.contar_saude_restrita(p_pessoa_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT count(*)::integer FROM public.observacoes o
 WHERE o.espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id',true),'')::uuid
 AND privado.e_membro(o.espaco_id) AND o.pessoa_id = p_pessoa_id AND o.saude
 AND privado.pode_acessar_pessoa(p_pessoa_id) AND NOT privado.pode_acessar_pessoa(p_pessoa_id,true)
$$;
--> statement-breakpoint

-- Retorna só nomes e períodos da escala, sem expor contratos ou contatos à equipe.
CREATE FUNCTION privado.listar_alocacoes() RETURNS TABLE (
 id uuid, pessoa_id uuid, grupo_id uuid, nome text, grupo_nome text, papel text, inicio_em date, fim_em date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT a.id,a.pessoa_id,a.grupo_id,p.nome,g.nome,a.papel,a.inicio_em,a.fim_em
 FROM public.alocacoes a JOIN public.pessoas p ON p.espaco_id=a.espaco_id AND p.id=a.pessoa_id
 JOIN public.grupos g ON g.espaco_id=a.espaco_id AND g.id=a.grupo_id
 WHERE a.espaco_id=NULLIF(pg_catalog.current_setting('app.espaco_id',true),'')::uuid
 AND privado.e_membro(a.espaco_id) AND privado.pode_acessar_grupo(a.grupo_id)
 ORDER BY a.inicio_em DESC,a.id LIMIT 1000
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.listar_alocacoes() FROM PUBLIC, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.listar_alocacoes() TO app_usuario;
--> statement-breakpoint

--> statement-breakpoint
CREATE POLICY vinculos_alocacao_insert ON public.vinculos AS RESTRICTIVE FOR INSERT TO app_usuario WITH CHECK (
 privado.pode_acessar_grupo(grupo_id) AND EXISTS (SELECT 1 FROM public.pessoas p WHERE p.espaco_id=vinculos.espaco_id AND p.id=vinculos.pessoa_id));
--> statement-breakpoint
CREATE POLICY relacoes_alocacao_insert ON public.relacoes AS RESTRICTIVE FOR INSERT TO app_usuario WITH CHECK (
 EXISTS (SELECT 1 FROM public.pessoas p WHERE p.espaco_id=relacoes.espaco_id AND p.id=relacoes.pessoa_id)
 AND EXISTS (SELECT 1 FROM public.pessoas p WHERE p.espaco_id=relacoes.espaco_id AND p.id=relacoes.relacionada_id));
--> statement-breakpoint
-- Titular ganha apenas as ações da AGD.5, a equipe não altera livremente a aula.
CREATE POLICY compromissos_titular_insert ON public.compromissos FOR INSERT TO app_usuario WITH CHECK (
 espaco_id=NULLIF(current_setting('app.espaco_id',true),'')::uuid AND privado.papel_atual()='equipe'
 AND privado.pode_acessar_grupo(grupo_id,true) AND tipo='extra' AND situacao='prevista');
--> statement-breakpoint
CREATE POLICY compromissos_titular_update ON public.compromissos FOR UPDATE TO app_usuario USING (
 espaco_id=NULLIF(current_setting('app.espaco_id',true),'')::uuid AND privado.papel_atual()='equipe' AND privado.pode_acessar_grupo(grupo_id,true)) WITH CHECK (
 espaco_id=NULLIF(current_setting('app.espaco_id',true),'')::uuid AND privado.papel_atual()='equipe' AND privado.pode_acessar_grupo(grupo_id,true));
--> statement-breakpoint
CREATE FUNCTION privado.restringir_mudanca_aula_equipe() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF current_user = 'app_usuario' THEN
 IF privado.papel_atual()='equipe' AND (
 NEW.espaco_id IS DISTINCT FROM OLD.espaco_id OR NEW.id IS DISTINCT FROM OLD.id OR NEW.grupo_id IS DISTINCT FROM OLD.grupo_id
 OR NEW.local_id IS DISTINCT FROM OLD.local_id OR NEW.dia IS DISTINCT FROM OLD.dia OR NEW.hora_inicio IS DISTINCT FROM OLD.hora_inicio
 OR NEW.duracao_min IS DISTINCT FROM OLD.duracao_min OR NEW.tipo IS DISTINCT FROM OLD.tipo OR NEW.origem_id IS DISTINCT FROM OLD.origem_id
 OR NEW.criado_em IS DISTINCT FROM OLD.criado_em OR OLD.situacao <> 'prevista' OR NEW.situacao <> 'cancelada') THEN
 RAISE EXCEPTION 'Ação não permitida' USING ERRCODE='42501';
 END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.restringir_mudanca_aula_equipe() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER compromissos_restringir_equipe BEFORE UPDATE ON public.compromissos FOR EACH ROW EXECUTE FUNCTION privado.restringir_mudanca_aula_equipe();

--> statement-breakpoint
-- Uma relação existente não pode virar uma ponte para um cadastro sem alocação por UPDATE direto.
CREATE FUNCTION privado.restringir_relacao_equipe() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF current_user = 'app_usuario' THEN
  IF privado.papel_atual() = 'equipe' AND (
   NEW.pessoa_id IS DISTINCT FROM OLD.pessoa_id OR NEW.relacionada_id IS DISTINCT FROM OLD.relacionada_id
  ) THEN
   RAISE EXCEPTION 'Ação não permitida' USING ERRCODE = '42501';
  END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.restringir_relacao_equipe() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER relacoes_restringir_equipe BEFORE UPDATE ON public.relacoes
FOR EACH ROW EXECUTE FUNCTION privado.restringir_relacao_equipe();
