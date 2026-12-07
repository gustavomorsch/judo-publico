-- grupos.fim_em é o primeiro dia sem a turma (exclusivo, no calendário de espacos.fuso):
-- encerrar hoje grava hoje, e a turma sai das ativas no mesmo dia (ativa = fim_em IS NULL OR fim_em > hoje_espaco).
CREATE TABLE "grupos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"local_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"dias_semana" smallint[] NOT NULL,
	"hora_inicio" time NOT NULL,
	"duracao_min" smallint NOT NULL,
	"idade_min" smallint,
	"idade_max" smallint,
	"capacidade" smallint,
	"inicio_em" date NOT NULL,
	"fim_em" date,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grupos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "grupos_nome_valido" CHECK (btrim("grupos"."nome") = "grupos"."nome" and char_length("grupos"."nome") between 1 and 120),
	CONSTRAINT "grupos_dias_semana_validos" CHECK (case when array_ndims("grupos"."dias_semana") = 1 then
        cardinality("grupos"."dias_semana") between 1 and 7
        and "grupos"."dias_semana" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]
        and array_position("grupos"."dias_semana", null) is null
        and cardinality(array_positions("grupos"."dias_semana", 1::smallint)) <= 1 and cardinality(array_positions("grupos"."dias_semana", 2::smallint)) <= 1 and cardinality(array_positions("grupos"."dias_semana", 3::smallint)) <= 1 and cardinality(array_positions("grupos"."dias_semana", 4::smallint)) <= 1 and cardinality(array_positions("grupos"."dias_semana", 5::smallint)) <= 1 and cardinality(array_positions("grupos"."dias_semana", 6::smallint)) <= 1 and cardinality(array_positions("grupos"."dias_semana", 7::smallint)) <= 1
        else false end),
	CONSTRAINT "grupos_duracao_min_valida" CHECK ("grupos"."duracao_min" between 15 and 480),
	CONSTRAINT "grupos_idade_min_valida" CHECK ("grupos"."idade_min" is null or "grupos"."idade_min" between 0 and 120),
	CONSTRAINT "grupos_idade_max_valida" CHECK ("grupos"."idade_max" is null or "grupos"."idade_max" between 0 and 120),
	CONSTRAINT "grupos_idade_intervalo_valido" CHECK ("grupos"."idade_min" is null or "grupos"."idade_max" is null or "grupos"."idade_min" <= "grupos"."idade_max"),
	CONSTRAINT "grupos_capacidade_valida" CHECK ("grupos"."capacidade" is null or "grupos"."capacidade" between 1 and 500),
	CONSTRAINT "grupos_periodo_valido" CHECK ("grupos"."fim_em" is null or "grupos"."fim_em" >= "grupos"."inicio_em")
);
--> statement-breakpoint
ALTER TABLE "eventos" ALTER COLUMN "pessoa_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "grupos" ADD CONSTRAINT "grupos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grupos" ADD CONSTRAINT "grupos_espaco_local_fk" FOREIGN KEY ("espaco_id","local_id") REFERENCES "public"."locais"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "grupos_espaco_local_fim_idx" ON "grupos" USING btree ("espaco_id","local_id","fim_em");--> statement-breakpoint
CREATE INDEX "grupos_espaco_fim_nome_idx" ON "grupos" USING btree ("espaco_id","fim_em","nome");--> statement-breakpoint
ALTER TABLE "eventos" ADD CONSTRAINT "eventos_pessoa_ou_alvo_obrigatorio" CHECK ("eventos"."pessoa_id" is not null or "eventos"."alvo_id" is not null);