-- DIN.12: dono/rahz em categorias e lançamentos. Sistema só inicializa categorias do espaço ativo.
ALTER TABLE public.categorias ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.categorias FROM PUBLIC, app_usuario, app_sistema, app_auth, app_publico;
--> statement-breakpoint
CREATE POLICY categorias_select ON public.categorias FOR SELECT TO app_usuario USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro()) ;
--> statement-breakpoint
CREATE POLICY categorias_insert ON public.categorias FOR INSERT TO app_usuario WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro());
--> statement-breakpoint
CREATE POLICY categorias_update ON public.categorias FOR UPDATE TO app_usuario USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro()) WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro());
--> statement-breakpoint
CREATE POLICY categorias_delete ON public.categorias FOR DELETE TO app_usuario USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro() AND chave_pacote IS NULL) ;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.categorias TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER categorias_espaco_fixo BEFORE UPDATE ON public.categorias FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER categorias_atualizado_em BEFORE UPDATE ON public.categorias FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
ALTER TABLE public.lancamentos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.lancamentos FROM PUBLIC, app_usuario, app_sistema, app_auth, app_publico;
--> statement-breakpoint
CREATE POLICY lancamentos_select ON public.lancamentos FOR SELECT TO app_usuario USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro()) ;
--> statement-breakpoint
CREATE POLICY lancamentos_insert ON public.lancamentos FOR INSERT TO app_usuario WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid AND privado.e_membro(espaco_id) AND privado.pode_ver_dinheiro());
--> statement-breakpoint
GRANT SELECT, INSERT ON public.lancamentos TO app_usuario;
--> statement-breakpoint
CREATE TRIGGER lancamentos_espaco_fixo BEFORE UPDATE ON public.lancamentos FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER lancamentos_atualizado_em BEFORE UPDATE ON public.lancamentos FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
CREATE POLICY categorias_select_sistema ON public.categorias FOR SELECT TO app_sistema USING (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY categorias_insert_sistema ON public.categorias FOR INSERT TO app_sistema WITH CHECK (espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON public.categorias TO app_sistema;
--> statement-breakpoint
-- Os eventos deste card também carregam valores financeiros. A política permissiva
-- histórica de eventos continua válida para os demais tipos; estes exigem dono/rahz.
CREATE POLICY eventos_din12_leitura_restrita ON public.eventos
  AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo NOT IN ('dinheiro.categoria_criada', 'dinheiro.categoria_atualizada', 'dinheiro.categoria_excluida', 'dinheiro.lancamento_criado')
    OR privado.pode_ver_dinheiro()
  );
