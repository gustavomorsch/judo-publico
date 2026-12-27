CREATE TABLE "oportunidades" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"etapa" text DEFAULT 'novo' NOT NULL,
	"responsavel_nome" text,
	"telefone" text NOT NULL,
	"tipo_relacao" text,
	"crianca_nome" text,
	"crianca_idade" smallint,
	"origem" text NOT NULL,
	"proxima_acao" text,
	"proxima_acao_em" date,
	"compromisso_id" uuid,
	"pessoa_id" uuid,
	"responsavel_id" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oportunidades_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "oportunidades_etapa_valida" CHECK ("oportunidades"."etapa" in ('novo', 'experimental_marcada', 'compareceu', 'nao_compareceu', 'matriculado', 'perdido')),
	CONSTRAINT "oportunidades_responsavel_nome_valido" CHECK ("oportunidades"."responsavel_nome" is null or (btrim("oportunidades"."responsavel_nome") = "oportunidades"."responsavel_nome" and char_length("oportunidades"."responsavel_nome") between 1 and 200)),
	CONSTRAINT "oportunidades_crianca_nome_valido" CHECK ("oportunidades"."crianca_nome" is null or (btrim("oportunidades"."crianca_nome") = "oportunidades"."crianca_nome" and char_length("oportunidades"."crianca_nome") between 1 and 120)),
	CONSTRAINT "oportunidades_telefone_e164" CHECK ("oportunidades"."telefone" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "oportunidades_tipo_relacao_valido" CHECK ("oportunidades"."tipo_relacao" is null or "oportunidades"."tipo_relacao" in ('mae', 'pai', 'responsavel_legal', 'avo_f', 'avo_m', 'outro')),
	CONSTRAINT "oportunidades_idade_valida" CHECK ("oportunidades"."crianca_idade" is null or "oportunidades"."crianca_idade" between 0 and 120),
	CONSTRAINT "oportunidades_origem_valida" CHECK (btrim("oportunidades"."origem") = "oportunidades"."origem" and char_length("oportunidades"."origem") between 1 and 80),
	CONSTRAINT "oportunidades_proxima_acao_valida" CHECK ("oportunidades"."proxima_acao" is null or "oportunidades"."proxima_acao" in ('marcar_experimental', 'perguntar_como_foi', 'remarcar')),
	CONSTRAINT "oportunidades_proxima_acao_com_dia" CHECK (("oportunidades"."proxima_acao" is null) = ("oportunidades"."proxima_acao_em" is null)),
	CONSTRAINT "oportunidades_experimental_com_nome" CHECK ("oportunidades"."etapa" not in ('experimental_marcada', 'compareceu', 'nao_compareceu') or "oportunidades"."crianca_nome" is not null),
	CONSTRAINT "oportunidades_pessoas_so_no_fim" CHECK (("oportunidades"."etapa" = 'matriculado') = ("oportunidades"."pessoa_id" is not null) and ("oportunidades"."responsavel_id" is null or "oportunidades"."pessoa_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "presencas" DROP CONSTRAINT "presencas_visitante_ou_pessoa";--> statement-breakpoint
ALTER TABLE "presencas" ADD COLUMN "oportunidade_id" uuid;--> statement-breakpoint
ALTER TABLE "oportunidades" ADD CONSTRAINT "oportunidades_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oportunidades" ADD CONSTRAINT "oportunidades_espaco_compromisso_fk" FOREIGN KEY ("espaco_id","compromisso_id") REFERENCES "public"."compromissos"("espaco_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oportunidades" ADD CONSTRAINT "oportunidades_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oportunidades" ADD CONSTRAINT "oportunidades_espaco_responsavel_fk" FOREIGN KEY ("espaco_id","responsavel_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oportunidades_aberta_unica_uidx" ON "oportunidades" USING btree ("espaco_id","telefone",lower(coalesce("crianca_nome", ''))) WHERE "oportunidades"."etapa" not in ('matriculado', 'perdido');--> statement-breakpoint
CREATE INDEX "oportunidades_espaco_compromisso_idx" ON "oportunidades" USING btree ("espaco_id","compromisso_id");--> statement-breakpoint
CREATE INDEX "oportunidades_espaco_pessoa_idx" ON "oportunidades" USING btree ("espaco_id","pessoa_id");--> statement-breakpoint
CREATE INDEX "oportunidades_espaco_responsavel_idx" ON "oportunidades" USING btree ("espaco_id","responsavel_id");--> statement-breakpoint
CREATE INDEX "oportunidades_espaco_etapa_criado_idx" ON "oportunidades" USING btree ("espaco_id","etapa","criado_em" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_espaco_oportunidade_fk" FOREIGN KEY ("espaco_id","oportunidade_id") REFERENCES "public"."oportunidades"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "presencas_espaco_oportunidade_idx" ON "presencas" USING btree ("espaco_id","oportunidade_id") WHERE "presencas"."oportunidade_id" is not null;--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_oportunidade_valida" CHECK ("presencas"."oportunidade_id" is null or ("presencas"."situacao" in ('experimental', 'falta') and "presencas"."pessoa_id" is null));--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_visitante_ou_pessoa" CHECK ((("presencas"."situacao" in ('visitante', 'experimental') or ("presencas"."situacao" = 'falta' and "presencas"."oportunidade_id" is not null)) and "presencas"."pessoa_id" is null and "presencas"."nome_visitante" is not null and btrim("presencas"."nome_visitante") = "presencas"."nome_visitante" and char_length("presencas"."nome_visitante") between 1 and 120) or ("presencas"."situacao" <> 'visitante' and "presencas"."pessoa_id" is not null and "presencas"."nome_visitante" is null));