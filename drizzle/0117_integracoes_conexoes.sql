CREATE TABLE "conexoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"provedor" text NOT NULL,
	"credencial_cifrada" text,
	"situacao" text DEFAULT 'ativa' NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conexoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "conexoes_tipo_valido" CHECK ("conexoes"."tipo" is not null and "conexoes"."tipo" in ('pagamento', 'whatsapp', 'google')),
	CONSTRAINT "conexoes_provedor_valido" CHECK ("conexoes"."provedor" is not null and btrim("conexoes"."provedor") = "conexoes"."provedor" and char_length("conexoes"."provedor") between 1 and 60 and "conexoes"."provedor" ~ '^[a-z0-9][a-z0-9_-]*$'),
	CONSTRAINT "conexoes_situacao_valida" CHECK ("conexoes"."situacao" is not null and "conexoes"."situacao" in ('ativa', 'inativa', 'erro')),
	CONSTRAINT "conexoes_credencial_cifrada_formato" CHECK (("conexoes"."credencial_cifrada" is null and "conexoes"."provedor" = 'falso') or ("conexoes"."credencial_cifrada" is not null and char_length("conexoes"."credencial_cifrada") between 32 and 8192 and "conexoes"."credencial_cifrada" ~ '^v[1-9][0-9]*:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$'))
);
--> statement-breakpoint
ALTER TABLE "conexoes" ADD CONSTRAINT "conexoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conexoes_espaco_tipo_ativa_uidx" ON "conexoes" USING btree ("espaco_id","tipo") WHERE "conexoes"."situacao" = 'ativa';--> statement-breakpoint
CREATE INDEX "conexoes_espaco_tipo_idx" ON "conexoes" USING btree ("espaco_id","tipo","situacao");