CREATE TABLE "contatos_recebidos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"canal" text DEFAULT 'whatsapp' NOT NULL,
	"telefone" text NOT NULL,
	"pessoa_id" uuid,
	"tipo_reconhecido" text NOT NULL,
	"recebido_em" timestamp with time zone NOT NULL,
	"ultima_mensagem_em" timestamp with time zone NOT NULL,
	"respondido_auto_em" timestamp with time zone,
	"respondido_humano_em" timestamp with time zone,
	"situacao" text DEFAULT 'pendente' NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contatos_recebidos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "contatos_recebidos_canal_valido" CHECK ("contatos_recebidos"."canal" is not null and "contatos_recebidos"."canal" in ('whatsapp')),
	CONSTRAINT "contatos_recebidos_telefone_valido" CHECK ("contatos_recebidos"."telefone" ~ '^\+[0-9]{8,20}$'),
	CONSTRAINT "contatos_recebidos_tipo_valido" CHECK ("contatos_recebidos"."tipo_reconhecido" is not null and "contatos_recebidos"."tipo_reconhecido" in ('cliente', 'contato_relacionado', 'ex_cliente', 'cadastro', 'desconhecido')),
	CONSTRAINT "contatos_recebidos_pessoa_coerente" CHECK (("contatos_recebidos"."tipo_reconhecido" = 'desconhecido') = ("contatos_recebidos"."pessoa_id" is null)),
	CONSTRAINT "contatos_recebidos_mensagens_ordem" CHECK ("contatos_recebidos"."ultima_mensagem_em" >= "contatos_recebidos"."recebido_em"),
	CONSTRAINT "contatos_recebidos_situacao_valida" CHECK ("contatos_recebidos"."situacao" is not null and "contatos_recebidos"."situacao" in ('pendente', 'respondido')),
	CONSTRAINT "contatos_recebidos_situacao_coerente" CHECK (("contatos_recebidos"."situacao" = 'respondido' and "contatos_recebidos"."respondido_humano_em" is not null and "contatos_recebidos"."respondido_humano_em" >= "contatos_recebidos"."ultima_mensagem_em") or ("contatos_recebidos"."situacao" = 'pendente' and ("contatos_recebidos"."respondido_humano_em" is null or "contatos_recebidos"."respondido_humano_em" < "contatos_recebidos"."ultima_mensagem_em")))
);
--> statement-breakpoint
ALTER TABLE "contatos_recebidos" ADD CONSTRAINT "contatos_recebidos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contatos_recebidos" ADD CONSTRAINT "contatos_recebidos_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contatos_recebidos_espaco_telefone_ultima_idx" ON "contatos_recebidos" USING btree ("espaco_id","canal","telefone","ultima_mensagem_em" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "contatos_recebidos_espaco_ultima_idx" ON "contatos_recebidos" USING btree ("espaco_id","ultima_mensagem_em" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "contatos_recebidos_espaco_situacao_idx" ON "contatos_recebidos" USING btree ("espaco_id","situacao","ultima_mensagem_em" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "contatos_recebidos_espaco_pessoa_idx" ON "contatos_recebidos" USING btree ("espaco_id","pessoa_id") WHERE "contatos_recebidos"."pessoa_id" is not null;