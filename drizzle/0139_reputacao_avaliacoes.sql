CREATE TABLE "avaliacoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pedido_id" uuid,
	"pessoa_id" uuid,
	"nota" smallint NOT NULL,
	"comentario" text,
	"clicou_google" boolean DEFAULT false NOT NULL,
	"clicou_google_em" timestamp with time zone,
	"clique_token_hash" text,
	"respondido_em" timestamp with time zone DEFAULT now() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avaliacoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "avaliacoes_nota_valida" CHECK ("avaliacoes"."nota" is not null and "avaliacoes"."nota" between 1 and 5),
	CONSTRAINT "avaliacoes_comentario_valido" CHECK ("avaliacoes"."comentario" is null or (btrim("avaliacoes"."comentario") = "avaliacoes"."comentario" and char_length("avaliacoes"."comentario") between 1 and 1000)),
	CONSTRAINT "avaliacoes_origem_coerente" CHECK (("avaliacoes"."pedido_id" is null and "avaliacoes"."pessoa_id" is null) or ("avaliacoes"."pedido_id" is not null and "avaliacoes"."pessoa_id" is not null)),
	CONSTRAINT "avaliacoes_clicou_google_coerente" CHECK ((not "avaliacoes"."clicou_google" and "avaliacoes"."clicou_google_em" is null) or ("avaliacoes"."clicou_google" and "avaliacoes"."clicou_google_em" is not null)),
	CONSTRAINT "avaliacoes_clique_token_hash_valido" CHECK ("avaliacoes"."clique_token_hash" is null or "avaliacoes"."clique_token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "pedidos_avaliacao" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"motivo" text DEFAULT 'manual' NOT NULL,
	"canal" text DEFAULT 'link' NOT NULL,
	"link_id" uuid,
	"enviado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pedidos_avaliacao_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "pedidos_avaliacao_espaco_link_unique" UNIQUE("espaco_id","link_id"),
	CONSTRAINT "pedidos_avaliacao_motivo_valido" CHECK ("pedidos_avaliacao"."motivo" is not null and "pedidos_avaliacao"."motivo" in ('manual', 'troca_nivel', 'tempo_vinculo', 'evento', 'outro')),
	CONSTRAINT "pedidos_avaliacao_canal_valido" CHECK ("pedidos_avaliacao"."canal" is not null and "pedidos_avaliacao"."canal" in ('whatsapp', 'email', 'link', 'outro'))
);
--> statement-breakpoint
ALTER TABLE "links_acesso" DROP CONSTRAINT "links_acesso_finalidade_valida";--> statement-breakpoint
ALTER TABLE "links_acesso" DROP CONSTRAINT "links_acesso_expira_em_valido";--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "apelido" text;--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "url_avaliacao_google" text;--> statement-breakpoint
ALTER TABLE "avaliacoes" ADD CONSTRAINT "avaliacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avaliacoes" ADD CONSTRAINT "avaliacoes_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avaliacoes" ADD CONSTRAINT "avaliacoes_espaco_pedido_fk" FOREIGN KEY ("espaco_id","pedido_id") REFERENCES "public"."pedidos_avaliacao"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedidos_avaliacao" ADD CONSTRAINT "pedidos_avaliacao_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedidos_avaliacao" ADD CONSTRAINT "pedidos_avaliacao_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links_acesso" ADD CONSTRAINT "links_acesso_espaco_id_id_unique" UNIQUE("espaco_id","id");--> statement-breakpoint
ALTER TABLE "pedidos_avaliacao" ADD CONSTRAINT "pedidos_avaliacao_espaco_link_fk" FOREIGN KEY ("espaco_id","link_id") REFERENCES "public"."links_acesso"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "avaliacoes_espaco_pedido_uidx" ON "avaliacoes" USING btree ("espaco_id","pedido_id") WHERE "avaliacoes"."pedido_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "avaliacoes_clique_token_hash_uidx" ON "avaliacoes" USING btree ("clique_token_hash") WHERE "avaliacoes"."clique_token_hash" is not null;--> statement-breakpoint
CREATE INDEX "avaliacoes_espaco_respondido_idx" ON "avaliacoes" USING btree ("espaco_id","respondido_em" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "avaliacoes_espaco_pessoa_idx" ON "avaliacoes" USING btree ("espaco_id","pessoa_id","respondido_em" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "avaliacoes"."pessoa_id" is not null;--> statement-breakpoint
CREATE INDEX "pedidos_avaliacao_espaco_pessoa_idx" ON "pedidos_avaliacao" USING btree ("espaco_id","pessoa_id","enviado_em" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_apelido_unique" UNIQUE("apelido");--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_apelido_valido" CHECK ("espacos"."apelido" is null or (char_length("espacos"."apelido") between 3 and 60 and "espacos"."apelido" ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'));--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_url_avaliacao_google_valida" CHECK ("espacos"."url_avaliacao_google" is null or (btrim("espacos"."url_avaliacao_google") = "espacos"."url_avaliacao_google" and char_length("espacos"."url_avaliacao_google") between 12 and 500 and "espacos"."url_avaliacao_google" !~ '[[:cntrl:][:space:]]' and "espacos"."url_avaliacao_google" ~ '^https://(g\.page|maps\.app\.goo\.gl|google\.com|www\.google\.com|search\.google\.com|maps\.google\.com|business\.google\.com|google\.com\.br|www\.google\.com\.br|maps\.google\.com\.br)(/|\?|$)' and "espacos"."url_avaliacao_google" !~* '^https://[^/?#]+/+(url|amp)(/|\?|#|$)'));--> statement-breakpoint
ALTER TABLE "links_acesso" ADD CONSTRAINT "links_acesso_finalidade_valida" CHECK ("links_acesso"."finalidade" in ('teste', 'documento', 'confirmacao', 'reposicao', 'aceite', 'pesquisa_saida', 'avaliacao'));--> statement-breakpoint
ALTER TABLE "links_acesso" ADD CONSTRAINT "links_acesso_expira_em_valido" CHECK ("links_acesso"."expira_em" > "links_acesso"."criado_em" and "links_acesso"."expira_em" <= "links_acesso"."criado_em" + case when "links_acesso"."finalidade" in ('aceite', 'pesquisa_saida', 'avaliacao') then interval '30 days' else interval '90 days' end);