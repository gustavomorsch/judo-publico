CREATE TABLE "alocacoes" (
	"id" uuid NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"grupo_id" uuid NOT NULL,
	"papel" text NOT NULL,
	"inicio_em" date NOT NULL,
	"fim_em" date,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alocacoes_espaco_id_id_pk" PRIMARY KEY("espaco_id","id"),
	CONSTRAINT "alocacoes_papel_valido" CHECK ("alocacoes"."papel" in ('titular', 'auxiliar')),
	CONSTRAINT "alocacoes_periodo_valido" CHECK ("alocacoes"."fim_em" is null or "alocacoes"."fim_em" > "alocacoes"."inicio_em")
);
--> statement-breakpoint
ALTER TABLE "alocacoes" ADD CONSTRAINT "alocacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alocacoes" ADD CONSTRAINT "alocacoes_espaco_id_pessoa_id_pessoas_espaco_id_id_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alocacoes" ADD CONSTRAINT "alocacoes_espaco_id_grupo_id_grupos_espaco_id_id_fk" FOREIGN KEY ("espaco_id","grupo_id") REFERENCES "public"."grupos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alocacoes_pessoa_periodo_idx" ON "alocacoes" USING btree ("espaco_id","pessoa_id","inicio_em","fim_em");--> statement-breakpoint
CREATE INDEX "alocacoes_grupo_periodo_idx" ON "alocacoes" USING btree ("espaco_id","grupo_id","inicio_em","fim_em");