-- Tabela auth.two_factor: acesso exclusivo do papel app_auth (NUC.15).
REVOKE ALL ON TABLE auth.two_factor FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE auth.two_factor TO app_auth;
--> statement-breakpoint
-- Função estreita para app_auth verificar se um usuario_id é operador global da Rahz sem ler privado.operadores_rahz.
CREATE FUNCTION privado.usuario_e_operador_rahz(p_usuario_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_usuario_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM privado.operadores_rahz AS o
    WHERE o.usuario_id = p_usuario_id
  );
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.usuario_e_operador_rahz(uuid) FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION privado.usuario_e_operador_rahz(uuid) TO app_auth;
