-- fabrica: sem-atualizado public.presencas é um histórico somente de acréscimo; recebido_em é o carimbo de gravação.
-- RLS de presencas: leitura e gravação para qualquer membro do espaço ativo (a equipe grava presenças, exceção
-- à escrita só de dono e rahz). Sem UPDATE e sem DELETE: a situação atual sai da marcação mais recente.
ALTER TABLE public.presencas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY presencas_select ON public.presencas
  FOR SELECT TO app_usuario
  USING (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.e_membro(espaco_id)
  );
--> statement-breakpoint
CREATE POLICY presencas_insert ON public.presencas
  FOR INSERT TO app_usuario
  WITH CHECK (
    espaco_id = NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid
    AND privado.papel_atual() IN ('equipe', 'dono', 'rahz')
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.presencas FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.presencas TO app_usuario;
--> statement-breakpoint
-- Antes de gravar: autor e recebimento vêm do servidor; o relógio adiantado do celular é limitado ao recebimento;
-- aula cancelada e aula de dia futuro são recusadas; a janela de correção da equipe e o vínculo ativo
-- na data da aula são conferidos no fuso do espaço.
CREATE FUNCTION privado.conferir_presenca()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_espaco uuid;
  v_dia date;
  v_grupo uuid;
  v_situacao text;
  v_hoje date;
BEGIN
  NEW.marcado_por := NULLIF(pg_catalog.current_setting('app.usuario_id', true), '')::uuid;
  NEW.recebido_em := pg_catalog.clock_timestamp();
  IF NEW.marcado_em > NEW.recebido_em THEN
    NEW.marcado_em := NEW.recebido_em;
  END IF;

  BEGIN
    v_espaco := NULLIF(pg_catalog.current_setting('app.espaco_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_espaco := NULL;
  END;
  -- Fora do espaço ativo, a RLS recusa a linha (42501); não há o que conferir aqui.
  IF v_espaco IS NULL OR NEW.espaco_id IS DISTINCT FROM v_espaco THEN
    RETURN NEW;
  END IF;

  -- Reenvio de uma marcação já gravada: o ON CONFLICT do serviço a trata como repetida, mesmo fora do prazo.
  IF EXISTS (SELECT 1 FROM public.presencas p WHERE p.espaco_id = NEW.espaco_id AND p.id = NEW.id) THEN
    RETURN NEW;
  END IF;

  SELECT c.dia, c.grupo_id, c.situacao, (pg_catalog.now() AT TIME ZONE e.fuso)::date
    INTO v_dia, v_grupo, v_situacao, v_hoje
  FROM public.compromissos c
  JOIN public.espacos e ON e.id = c.espaco_id
  WHERE c.espaco_id = NEW.espaco_id
    AND c.id = NEW.compromisso_id;
  -- Aula de outro espaço ou inexistente: a chave estrangeira composta recusa (23503).
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  -- Aula cancelada não recebe presença (AGD.5).
  IF v_situacao = 'cancelada' THEN
    RAISE EXCEPTION 'Aula cancelada' USING ERRCODE = 'PRE03';
  END IF;

  -- Aula de dia futuro também não: a marcação a tornaria realizada antes de acontecer.
  IF v_dia > v_hoje THEN
    RAISE EXCEPTION 'Aula de dia futuro' USING ERRCODE = 'PRE04';
  END IF;

  -- Equipe grava até o fim do dia seguinte ao da aula; dono e rahz, sempre.
  IF privado.papel_atual() = 'equipe' AND v_hoje > v_dia + 1 THEN
    RAISE EXCEPTION 'Prazo de correção encerrado' USING ERRCODE = 'PRE01';
  END IF;

  -- Presente e faltas exigem vínculo ativo na data (no grupo da aula, quando ela tem grupo).
  -- Experimental e visitante não exigem.
  IF NEW.situacao IN ('presente', 'falta', 'falta_justificada') AND NOT EXISTS (
    SELECT 1
    FROM public.vinculos v
    WHERE v.espaco_id = NEW.espaco_id
      AND v.pessoa_id = NEW.pessoa_id
      AND v.inicio_em <= v_dia
      AND (v.fim_em IS NULL OR v.fim_em > v_dia)
      AND (v_grupo IS NULL OR v.grupo_id = v_grupo)
  ) THEN
    RAISE EXCEPTION 'Sem vínculo ativo na data da aula' USING ERRCODE = 'PRE02';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.conferir_presenca() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER presencas_conferir
  BEFORE INSERT ON public.presencas
  FOR EACH ROW EXECUTE FUNCTION privado.conferir_presenca();
--> statement-breakpoint
-- Depois de gravar: a primeira marcação muda a aula de prevista para realizada. SECURITY DEFINER porque a equipe
-- não edita compromissos; o UPDATE só toca a aula da própria linha, que já passou pela RLS de presencas.
CREATE FUNCTION privado.marcar_compromisso_realizado()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.compromissos
  SET situacao = 'realizada'
  WHERE espaco_id = NEW.espaco_id
    AND id = NEW.compromisso_id
    AND situacao = 'prevista';
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION privado.marcar_compromisso_realizado() FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
CREATE TRIGGER presencas_compromisso_realizado
  AFTER INSERT ON public.presencas
  FOR EACH ROW EXECUTE FUNCTION privado.marcar_compromisso_realizado();
--> statement-breakpoint
CREATE TRIGGER presencas_espaco_fixo
  BEFORE UPDATE ON public.presencas
  FOR EACH ROW EXECUTE FUNCTION privado.impedir_troca_de_espaco();
--> statement-breakpoint
-- Situação atual de cada pessoa numa aula: a marcação com marcado_em mais recente (visitantes, cada um a sua).
-- security_invoker: a visão respeita a RLS de presencas de quem consulta.
CREATE VIEW public.presenca_atual WITH (security_invoker = true) AS
SELECT DISTINCT ON (p.espaco_id, p.compromisso_id, COALESCE(p.pessoa_id, p.id))
  p.id,
  p.espaco_id,
  p.compromisso_id,
  p.pessoa_id,
  p.nome_visitante,
  p.situacao,
  p.marcado_em,
  p.marcado_por,
  p.recebido_em
FROM public.presencas p
ORDER BY p.espaco_id, p.compromisso_id, COALESCE(p.pessoa_id, p.id), p.marcado_em DESC, p.recebido_em DESC, p.id DESC;
--> statement-breakpoint
REVOKE ALL ON TABLE public.presenca_atual FROM PUBLIC, app_usuario, app_auth, app_sistema, app_publico;
--> statement-breakpoint
GRANT SELECT ON TABLE public.presenca_atual TO app_usuario;
--> statement-breakpoint
-- Um evento de registro de presença por aula (nome do evento fixado pelo card), mesmo com lotes simultâneos.
CREATE UNIQUE INDEX eventos_chamada_registrada_unica_uidx
  ON public.eventos USING btree (espaco_id, alvo_id)
  WHERE tipo = 'presenca.chamada_registrada' AND alvo_tipo = 'compromisso';
