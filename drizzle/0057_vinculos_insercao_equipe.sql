-- PES.4 (decisão do Gustavo em 28/11): a equipe também abre matrícula (inserção em vinculos).
-- Encerrar, reabrir e trocar de grupo continuam só com dono e rahz: a política de UPDATE não muda,
-- e as rotas de reabrir, encerrar e trocar de grupo seguem com papel mínimo dono.
DROP POLICY vinculos_insert ON public.vinculos;
--> statement-breakpoint
CREATE POLICY vinculos_insert ON public.vinculos
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('equipe', 'dono', 'rahz')
  );
