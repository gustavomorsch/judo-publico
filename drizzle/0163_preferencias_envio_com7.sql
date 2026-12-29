CREATE TABLE "preferencias_envio" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"recebe" boolean DEFAULT true NOT NULL,
	"alterado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"canal" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "preferencias_envio_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "preferencias_envio_espaco_pessoa_tipo_unique" UNIQUE("espaco_id","pessoa_id","tipo"),
	CONSTRAINT "preferencias_envio_tipo_valido" CHECK ("preferencias_envio"."tipo" is not null and "preferencias_envio"."tipo" in ('avisos', 'lembretes_pagamento', 'cuidado', 'aniversario', 'avaliacao')),
	CONSTRAINT "preferencias_envio_canal_valido" CHECK ("preferencias_envio"."canal" is not null and "preferencias_envio"."canal" in ('whatsapp', 'dono', 'link'))
);
--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "confirmacao_saida" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "preferencias_envio" ADD CONSTRAINT "preferencias_envio_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preferencias_envio" ADD CONSTRAINT "preferencias_envio_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_confirmacao_saida_coerente" CHECK (not "mensagens"."confirmacao_saida" or ("mensagens"."canal" = 'api' and "mensagens"."modelo_chave" = 'texto_livre' and "mensagens"."origem_bloco" = 'comunicacao'));