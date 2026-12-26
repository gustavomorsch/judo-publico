CREATE TABLE "criterios_nivel" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nivel_id" uuid NOT NULL,
	"meses_minimos" integer NOT NULL,
	"frequencia_minima" integer NOT NULL,
	"periodo_frequencia_meses" integer NOT NULL,
	"idade_minima" integer,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "criterios_nivel_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "criterios_nivel_espaco_nivel_unique" UNIQUE("espaco_id","nivel_id"),
	CONSTRAINT "criterios_nivel_meses_validos" CHECK ("criterios_nivel"."meses_minimos" between 0 and 120),
	CONSTRAINT "criterios_nivel_frequencia_valida" CHECK ("criterios_nivel"."frequencia_minima" between 0 and 100),
	CONSTRAINT "criterios_nivel_periodo_valido" CHECK ("criterios_nivel"."periodo_frequencia_meses" between 1 and 24),
	CONSTRAINT "criterios_nivel_idade_valida" CHECK ("criterios_nivel"."idade_minima" is null or "criterios_nivel"."idade_minima" between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "listas_elegibilidade" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"data_avaliacao" date NOT NULL,
	"confirmada_por" uuid NOT NULL,
	"confirmada_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listas_elegibilidade_espaco_id_id_unique" UNIQUE("espaco_id","id")
);
--> statement-breakpoint
CREATE TABLE "listas_elegibilidade_itens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"lista_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"nivel_id" uuid NOT NULL,
	"proximo_nivel_id" uuid NOT NULL,
	"sugerido" boolean NOT NULL,
	"incluido" boolean NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listas_elegibilidade_itens_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "listas_elegibilidade_itens_pessoa_unica" UNIQUE("espaco_id","lista_id","pessoa_id"),
	CONSTRAINT "listas_elegibilidade_itens_decisao_valida" CHECK ("listas_elegibilidade_itens"."sugerido" or "listas_elegibilidade_itens"."incluido")
);
--> statement-breakpoint
ALTER TABLE "criterios_nivel" ADD CONSTRAINT "criterios_nivel_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "criterios_nivel" ADD CONSTRAINT "criterios_nivel_espaco_nivel_fk" FOREIGN KEY ("espaco_id","nivel_id") REFERENCES "public"."niveis"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listas_elegibilidade" ADD CONSTRAINT "listas_elegibilidade_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listas_elegibilidade" ADD CONSTRAINT "listas_elegibilidade_espaco_confirmada_por_fk" FOREIGN KEY ("espaco_id","confirmada_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listas_elegibilidade_itens" ADD CONSTRAINT "listas_elegibilidade_itens_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listas_elegibilidade_itens" ADD CONSTRAINT "listas_elegibilidade_itens_espaco_lista_fk" FOREIGN KEY ("espaco_id","lista_id") REFERENCES "public"."listas_elegibilidade"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listas_elegibilidade_itens" ADD CONSTRAINT "listas_elegibilidade_itens_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listas_elegibilidade_itens" ADD CONSTRAINT "listas_elegibilidade_itens_espaco_nivel_fk" FOREIGN KEY ("espaco_id","nivel_id") REFERENCES "public"."niveis"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listas_elegibilidade_itens" ADD CONSTRAINT "listas_elegibilidade_itens_espaco_proximo_nivel_fk" FOREIGN KEY ("espaco_id","proximo_nivel_id") REFERENCES "public"."niveis"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listas_elegibilidade_espaco_data_idx" ON "listas_elegibilidade" USING btree ("espaco_id","data_avaliacao","confirmada_em");--> statement-breakpoint
CREATE INDEX "listas_elegibilidade_itens_espaco_pessoa_idx" ON "listas_elegibilidade_itens" USING btree ("espaco_id","pessoa_id");