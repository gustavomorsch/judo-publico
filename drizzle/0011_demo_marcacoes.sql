CREATE TABLE "demo_marcacoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"item_codigo" text NOT NULL,
	"marcado" boolean DEFAULT true NOT NULL,
	"marcado_em" timestamp with time zone NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "demo_marcacoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "demo_marcacoes_item_codigo_valido" CHECK (char_length("demo_marcacoes"."item_codigo") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "demo_marcacoes" ADD CONSTRAINT "demo_marcacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "demo_marcacoes_espaco_marcado_em_idx" ON "demo_marcacoes" USING btree ("espaco_id","marcado_em");