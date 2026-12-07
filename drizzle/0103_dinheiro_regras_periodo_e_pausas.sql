CREATE TABLE "pausas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"assinatura_id" uuid,
	"inicio" date NOT NULL,
	"fim" date NOT NULL,
	"motivo" text,
	"ativa" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pausas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "pausas_periodo_valido" CHECK ("pausas"."fim" >= "pausas"."inicio"),
	CONSTRAINT "pausas_motivo_valido" CHECK ("pausas"."motivo" is null or "pausas"."motivo" in ('lesao', 'viagem', 'financeiro', 'outro')),
	CONSTRAINT "pausas_assinatura_obrigatoria_ativa" CHECK (not "pausas"."ativa" or "pausas"."assinatura_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "regras_periodo" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"inicio" date NOT NULL,
	"fim" date NOT NULL,
	"regra" text NOT NULL,
	"percentual" smallint,
	"local_id" uuid,
	"ativa" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "regras_periodo_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "regras_periodo_nome_valido" CHECK ("regras_periodo"."nome" is not null and btrim("regras_periodo"."nome") = "regras_periodo"."nome" and char_length("regras_periodo"."nome") between 1 and 60),
	CONSTRAINT "regras_periodo_periodo_valido" CHECK ("regras_periodo"."fim" >= "regras_periodo"."inicio"),
	CONSTRAINT "regras_periodo_regra_valida" CHECK ("regras_periodo"."regra" is not null and "regras_periodo"."regra" in ('normal', 'desconto', 'pausar')),
	CONSTRAINT "regras_periodo_percentual_valido" CHECK (("regras_periodo"."regra" = 'desconto' and "regras_periodo"."percentual" is not null and "regras_periodo"."percentual" between 1 and 99) or ("regras_periodo"."regra" is not null and "regras_periodo"."regra" in ('normal', 'pausar') and "regras_periodo"."percentual" is null))
);
--> statement-breakpoint
ALTER TABLE "pausas" ADD CONSTRAINT "pausas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pausas" ADD CONSTRAINT "pausas_espaco_assinatura_fk" FOREIGN KEY ("espaco_id","assinatura_id") REFERENCES "public"."assinaturas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "regras_periodo" ADD CONSTRAINT "regras_periodo_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "regras_periodo" ADD CONSTRAINT "regras_periodo_espaco_local_fk" FOREIGN KEY ("espaco_id","local_id") REFERENCES "public"."locais"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pausas_espaco_assinatura_ativa_idx" ON "pausas" USING btree ("espaco_id","assinatura_id","ativa","inicio","fim");--> statement-breakpoint
CREATE INDEX "pausas_espaco_ativa_fim_idx" ON "pausas" USING btree ("espaco_id","ativa","fim","inicio");--> statement-breakpoint
CREATE INDEX "regras_periodo_espaco_ativa_periodo_idx" ON "regras_periodo" USING btree ("espaco_id","ativa","inicio","fim");--> statement-breakpoint
CREATE INDEX "regras_periodo_espaco_local_idx" ON "regras_periodo" USING btree ("espaco_id","local_id") WHERE "regras_periodo"."local_id" is not null;