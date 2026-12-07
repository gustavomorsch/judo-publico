-- Converte valores antigos de organizacoes.tipo antes da aplicação do CHECK de domínio (PES.9).
UPDATE "public"."organizacoes"
SET "tipo" = CASE
  WHEN "tipo" = 'colegio' THEN 'parceira'
  WHEN "tipo" IN ('parceira', 'cliente', 'outra') THEN "tipo"
  ELSE 'outra'
END
WHERE "tipo" NOT IN ('parceira', 'cliente', 'outra');
