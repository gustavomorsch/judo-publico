CREATE TABLE "links_acesso" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"finalidade" text NOT NULL,
	"alvo_id" uuid,
	"token_hash" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"revogado_em" timestamp with time zone,
	"ultimo_uso_em" timestamp with time zone,
	"criado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "links_acesso_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "links_acesso_finalidade_valida" CHECK ("links_acesso"."finalidade" in ('teste', 'documento', 'confirmacao', 'reposicao')),
	CONSTRAINT "links_acesso_token_hash_valido" CHECK ("links_acesso"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "links_acesso_expira_em_valido" CHECK ("links_acesso"."expira_em" > "links_acesso"."criado_em" and "links_acesso"."expira_em" <= "links_acesso"."criado_em" + interval '90 days')
);
--> statement-breakpoint
ALTER TABLE "links_acesso" ADD CONSTRAINT "links_acesso_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links_acesso" ADD CONSTRAINT "links_acesso_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "links_acesso_espaco_pessoa_idx" ON "links_acesso" USING btree ("espaco_id","pessoa_id","criado_em" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "links_acesso_espaco_ativos_idx" ON "links_acesso" USING btree ("espaco_id","expira_em") WHERE "links_acesso"."revogado_em" is null;