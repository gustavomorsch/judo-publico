CREATE TABLE "metas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"indicador_id" text NOT NULL,
	"inicio" date NOT NULL,
	"fim" date NOT NULL,
	"valor_inicial" integer,
	"valor_alvo" integer NOT NULL,
	"ativa" boolean DEFAULT true NOT NULL,
	"criado_por" uuid NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "metas_indicador_id_valido" CHECK ("metas"."indicador_id" is not null and btrim("metas"."indicador_id") = "metas"."indicador_id" and char_length("metas"."indicador_id") between 3 and 120 and "metas"."indicador_id" ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
	CONSTRAINT "metas_periodo_valido" CHECK ("metas"."inicio" is not null and "metas"."fim" is not null and "metas"."fim" >= "metas"."inicio"),
	CONSTRAINT "metas_valor_alvo_valido" CHECK ("metas"."valor_alvo" is not null and "metas"."valor_alvo" >= 0 and "metas"."valor_alvo" <= 1000000000),
	CONSTRAINT "metas_valor_inicial_valido" CHECK ("metas"."valor_inicial" is null or ("metas"."valor_inicial" >= 0 and "metas"."valor_inicial" <= 1000000000))
);
--> statement-breakpoint
ALTER TABLE "metas" ADD CONSTRAINT "metas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metas" ADD CONSTRAINT "metas_espaco_criado_por_fk" FOREIGN KEY ("espaco_id","criado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "metas_espaco_indicador_ativa_uidx" ON "metas" USING btree ("espaco_id","indicador_id") WHERE "metas"."ativa" = true;--> statement-breakpoint
CREATE INDEX "metas_espaco_ativa_fim_idx" ON "metas" USING btree ("espaco_id","ativa","fim");