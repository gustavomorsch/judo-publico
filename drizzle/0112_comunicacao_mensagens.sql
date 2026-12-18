CREATE TABLE "mensagens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"telefone" text NOT NULL,
	"modelo_chave" text NOT NULL,
	"texto_final" text NOT NULL,
	"origem_bloco" text NOT NULL,
	"origem_id" uuid,
	"canal" text DEFAULT 'whatsapp_assistido' NOT NULL,
	"situacao" text DEFAULT 'preparada' NOT NULL,
	"chave_idempotencia" text NOT NULL,
	"preparada_em" timestamp with time zone DEFAULT now() NOT NULL,
	"enviada_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mensagens_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "mensagens_espaco_chave_unique" UNIQUE("espaco_id","chave_idempotencia"),
	CONSTRAINT "mensagens_telefone_valido" CHECK (btrim("mensagens"."telefone") = "mensagens"."telefone" and char_length("mensagens"."telefone") between 8 and 32 and "mensagens"."telefone" ~ '^\+?[0-9]+$'),
	CONSTRAINT "mensagens_modelo_chave_valida" CHECK (btrim("mensagens"."modelo_chave") = "mensagens"."modelo_chave" and "mensagens"."modelo_chave" ~ '^[a-z][a-z0-9_]{1,59}$'),
	CONSTRAINT "mensagens_texto_final_valido" CHECK (btrim("mensagens"."texto_final") = "mensagens"."texto_final" and char_length("mensagens"."texto_final") between 1 and 4000),
	CONSTRAINT "mensagens_origem_bloco_valida" CHECK (btrim("mensagens"."origem_bloco") = "mensagens"."origem_bloco" and "mensagens"."origem_bloco" ~ '^[a-z][a-z0-9_]{1,39}$'),
	CONSTRAINT "mensagens_canal_valido" CHECK ("mensagens"."canal" is not null and "mensagens"."canal" in ('whatsapp_assistido')),
	CONSTRAINT "mensagens_situacao_valida" CHECK ("mensagens"."situacao" is not null and "mensagens"."situacao" in ('preparada', 'enviada')),
	CONSTRAINT "mensagens_enviada_em_consistente" CHECK (("mensagens"."situacao" = 'preparada' and "mensagens"."enviada_em" is null) or ("mensagens"."situacao" = 'enviada' and "mensagens"."enviada_em" is not null)),
	CONSTRAINT "mensagens_chave_idempotencia_valida" CHECK (btrim("mensagens"."chave_idempotencia") = "mensagens"."chave_idempotencia" and char_length("mensagens"."chave_idempotencia") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mensagens_espaco_situacao_preparada_idx" ON "mensagens" USING btree ("espaco_id","situacao","preparada_em","id");--> statement-breakpoint
CREATE INDEX "mensagens_espaco_origem_idx" ON "mensagens" USING btree ("espaco_id","origem_bloco","situacao","preparada_em","id");--> statement-breakpoint
CREATE INDEX "mensagens_espaco_pessoa_idx" ON "mensagens" USING btree ("espaco_id","pessoa_id");