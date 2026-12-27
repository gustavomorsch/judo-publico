CREATE TABLE "janelas_whatsapp" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"telefone" text NOT NULL,
	"aberta_ate" timestamp with time zone NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "janelas_whatsapp_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "janelas_whatsapp_espaco_telefone_unique" UNIQUE("espaco_id","telefone"),
	CONSTRAINT "janelas_whatsapp_telefone_valido" CHECK ("janelas_whatsapp"."telefone" ~ '^\+[0-9]{8,20}$')
);
--> statement-breakpoint
ALTER TABLE "mensagens" DROP CONSTRAINT "mensagens_canal_valido";--> statement-breakpoint
ALTER TABLE "mensagens" DROP CONSTRAINT "mensagens_situacao_valida";--> statement-breakpoint
ALTER TABLE "mensagens" DROP CONSTRAINT "mensagens_enviada_em_consistente";--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "tentativa_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "falha_codigo" text;--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "resumo_externo" text;--> statement-breakpoint
ALTER TABLE "janelas_whatsapp" ADD CONSTRAINT "janelas_whatsapp_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mensagens_espaco_resumo_externo_idx" ON "mensagens" USING btree ("espaco_id","resumo_externo") WHERE "mensagens"."resumo_externo" is not null;--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_canal_coerente" CHECK (("mensagens"."canal" = 'whatsapp_assistido' and "mensagens"."situacao" in ('preparada', 'enviada', 'descartada') and "mensagens"."tentativa_em" is null and "mensagens"."falha_codigo" is null and "mensagens"."resumo_externo" is null) or ("mensagens"."canal" = 'api' and "mensagens"."situacao" not in ('preparada', 'descartada')));--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_tentativa_em_consistente" CHECK ("mensagens"."canal" <> 'api' or "mensagens"."situacao" = 'falhou' or ("mensagens"."situacao" = 'na_fila') = ("mensagens"."tentativa_em" is null));--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_falha_codigo_valido" CHECK ("mensagens"."falha_codigo" is null or ("mensagens"."situacao" in ('falhou', 'sem_confirmacao') and "mensagens"."falha_codigo" ~ '^[A-Z0-9_]{1,60}$'));--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_resumo_externo_valido" CHECK ("mensagens"."resumo_externo" is null or "mensagens"."resumo_externo" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_canal_valido" CHECK ("mensagens"."canal" is not null and "mensagens"."canal" in ('whatsapp_assistido', 'api'));--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_situacao_valida" CHECK ("mensagens"."situacao" is not null and "mensagens"."situacao" in ('preparada', 'enviada', 'descartada', 'na_fila', 'enviando', 'entregue', 'lida', 'falhou', 'sem_confirmacao'));--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_enviada_em_consistente" CHECK ("mensagens"."situacao" = 'falhou' or ("mensagens"."situacao" in ('enviada', 'entregue', 'lida')) = ("mensagens"."enviada_em" is not null));