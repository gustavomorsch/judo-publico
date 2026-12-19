-- RLS, privilégios por coluna e gatilhos de public.conexoes (INT.1).
-- Apenas dono e rahz acessam metadados (equipe recebe 0 linhas); credencial_cifrada nunca é lida por app_usuario.
-- app_sistema tem somente SELECT sob RLS do espaço ativo para decifrar a credencial no servidor ao chamar o provedor.
ALTER TABLE public.conexoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY conexoes_select ON public.conexoes
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY conexoes_insert ON public.conexoes
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
    AND privado.papel_atual() IN ('dono', 'rahz')
  );
--> statement-breakpoint
CREATE POLICY conexoes_update ON public.conexoes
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
CREATE POLICY conexoes_sistema_select ON public.conexoes
  FOR SELECT TO app_sistema
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.conexoes FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
-- Defesa em profundidade: app_usuario lê somente colunas sem segredo; SELECT credencial_cifrada dá 42501.
GRANT SELECT (id, espaco_id, tipo, provedor, situacao, criado_em, atualizado_em) ON TABLE public.conexoes TO app_usuario;
--> statement-breakpoint
GRANT INSERT, UPDATE ON TABLE public.conexoes TO app_usuario;
--> statement-breakpoint
GRANT SELECT ON TABLE public.conexoes TO app_sistema;
--> statement-breakpoint
CREATE TRIGGER conexoes_espaco_fixo
  BEFORE UPDATE ON public.conexoes
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
CREATE TRIGGER conexoes_atualizado_em
  BEFORE UPDATE ON public.conexoes
  FOR EACH ROW EXECUTE FUNCTION privado.definir_atualizado_em();
--> statement-breakpoint
-- Equipe não vê eventos de configuração de conexões externas; somente dono e rahz.
CREATE POLICY eventos_int1_leitura_restrita ON public.eventos
  AS RESTRICTIVE FOR SELECT TO app_usuario
  USING (
    tipo NOT IN ('integracoes.conexao_salva', 'integracoes.conexao_situacao_alterada')
    OR privado.papel_atual() IN ('dono', 'rahz')
  );
