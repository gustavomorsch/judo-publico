-- Troca a política FOR ALL de organizacoes por SELECT (membros do espaço ativo)
-- e INSERT/UPDATE restritos a dono e rahz (PES.9).
-- Permissões (grants) permanecem sem DELETE (42501). Política de pessoas não é alterada.
DROP POLICY organizacoes_do_espaco_ativo ON public.organizacoes;
--> statement-breakpoint
CREATE POLICY organizacoes_select ON public.organizacoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY organizacoes_insert ON public.organizacoes
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY organizacoes_update ON public.organizacoes
  FOR UPDATE TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  )
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
