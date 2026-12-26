CREATE TABLE "respostas_saida" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"vinculo_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"motivo" text NOT NULL,
	"comentario" text,
	"respondido_em" timestamp with time zone DEFAULT now() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "respostas_saida_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "respostas_saida_espaco_vinculo_unique" UNIQUE("espaco_id","vinculo_id"),
	CONSTRAINT "respostas_saida_motivo_valido" CHECK ("respostas_saida"."motivo" is not null and "respostas_saida"."motivo" in ('mudou_de_cidade', 'horario', 'financeiro', 'perdeu_interesse', 'outra_academia', 'outro')),
	CONSTRAINT "respostas_saida_comentario_valido" CHECK ("respostas_saida"."comentario" is null or (btrim("respostas_saida"."comentario") = "respostas_saida"."comentario" and char_length("respostas_saida"."comentario") between 1 and 1000))
);
--> statement-breakpoint
ALTER TABLE "links_acesso" DROP CONSTRAINT "links_acesso_finalidade_valida";--> statement-breakpoint
ALTER TABLE "links_acesso" DROP CONSTRAINT "links_acesso_expira_em_valido";--> statement-breakpoint
ALTER TABLE "respostas_saida" ADD CONSTRAINT "respostas_saida_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "respostas_saida" ADD CONSTRAINT "respostas_saida_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "respostas_saida" ADD CONSTRAINT "respostas_saida_espaco_vinculo_fk" FOREIGN KEY ("espaco_id","vinculo_id") REFERENCES "public"."vinculos"("espaco_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "respostas_saida_espaco_pessoa_idx" ON "respostas_saida" USING btree ("espaco_id","pessoa_id","respondido_em" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "links_acesso" ADD CONSTRAINT "links_acesso_finalidade_valida" CHECK ("links_acesso"."finalidade" in ('teste', 'documento', 'confirmacao', 'reposicao', 'aceite', 'pesquisa_saida'));--> statement-breakpoint
ALTER TABLE "links_acesso" ADD CONSTRAINT "links_acesso_expira_em_valido" CHECK ("links_acesso"."expira_em" > "links_acesso"."criado_em" and "links_acesso"."expira_em" <= "links_acesso"."criado_em" + case when "links_acesso"."finalidade" in ('aceite', 'pesquisa_saida') then interval '30 days' else interval '90 days' end);