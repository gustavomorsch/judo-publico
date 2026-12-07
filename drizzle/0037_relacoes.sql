CREATE TABLE "relacoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"relacionada_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"financeiro" boolean DEFAULT false NOT NULL,
	"contato_principal" boolean DEFAULT false NOT NULL,
	"pode_buscar" boolean DEFAULT false NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relacoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "relacoes_espaco_pessoa_relacionada_unique" UNIQUE("espaco_id","pessoa_id","relacionada_id"),
	CONSTRAINT "relacoes_pessoas_distintas" CHECK ("relacoes"."pessoa_id" <> "relacoes"."relacionada_id"),
	CONSTRAINT "relacoes_tipo_valido" CHECK ("relacoes"."tipo" in ('mae', 'pai', 'responsavel_legal', 'avo_f', 'avo_m', 'outro'))
);
--> statement-breakpoint
ALTER TABLE "relacoes" ADD CONSTRAINT "relacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relacoes" ADD CONSTRAINT "relacoes_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relacoes" ADD CONSTRAINT "relacoes_espaco_relacionada_fk" FOREIGN KEY ("espaco_id","relacionada_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "relacoes_espaco_contato_principal_uidx" ON "relacoes" USING btree ("espaco_id","pessoa_id") WHERE "relacoes"."contato_principal";--> statement-breakpoint
CREATE UNIQUE INDEX "relacoes_espaco_financeiro_uidx" ON "relacoes" USING btree ("espaco_id","pessoa_id") WHERE "relacoes"."financeiro";--> statement-breakpoint
CREATE UNIQUE INDEX "relacoes_espaco_par_sem_ciclo_uidx" ON "relacoes" USING btree ("espaco_id",least("pessoa_id", "relacionada_id"),greatest("pessoa_id", "relacionada_id"));--> statement-breakpoint
CREATE INDEX "relacoes_espaco_relacionada_idx" ON "relacoes" USING btree ("espaco_id","relacionada_id");