CREATE TABLE "segmentos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"filtros" jsonb NOT NULL,
	"criado_por" uuid NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "segmentos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "segmentos_nome_valido" CHECK (btrim("segmentos"."nome") = "segmentos"."nome" and char_length("segmentos"."nome") between 1 and 80),
	CONSTRAINT "segmentos_filtros_validos" CHECK (jsonb_typeof("segmentos"."filtros") = 'object' and "segmentos"."filtros" <> '{}'::jsonb and char_length("segmentos"."filtros"::text) <= 2000)
);
--> statement-breakpoint
ALTER TABLE "segmentos" ADD CONSTRAINT "segmentos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segmentos" ADD CONSTRAINT "segmentos_espaco_criado_por_fk" FOREIGN KEY ("espaco_id","criado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "segmentos_espaco_nome_uidx" ON "segmentos" USING btree ("espaco_id",lower("nome"));