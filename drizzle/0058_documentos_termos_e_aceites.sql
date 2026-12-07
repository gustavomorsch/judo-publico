CREATE TABLE "aceites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"termo_versao_id" uuid NOT NULL,
	"aceito_por" uuid NOT NULL,
	"em_nome_de" uuid NOT NULL,
	"aceito_em" timestamp with time zone DEFAULT now() NOT NULL,
	"canal" text NOT NULL,
	CONSTRAINT "aceites_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "aceites_espaco_versao_crianca_responsavel_unique" UNIQUE("espaco_id","termo_versao_id","em_nome_de","aceito_por"),
	CONSTRAINT "aceites_canal_valido" CHECK ("aceites"."canal" in ('link'))
);
--> statement-breakpoint
CREATE TABLE "termo_versoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"termo_id" uuid NOT NULL,
	"versao" integer NOT NULL,
	"texto" text NOT NULL,
	"publicada_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "termo_versoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "termo_versoes_espaco_termo_versao_unique" UNIQUE("espaco_id","termo_id","versao"),
	CONSTRAINT "termo_versoes_versao_positiva" CHECK ("termo_versoes"."versao" >= 1),
	CONSTRAINT "termo_versoes_texto_valido" CHECK (btrim("termo_versoes"."texto") = "termo_versoes"."texto" and char_length("termo_versoes"."texto") between 1 and 20000)
);
--> statement-breakpoint
CREATE TABLE "termos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"titulo" text NOT NULL,
	"obrigatorio" boolean NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "termos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "termos_tipo_valido" CHECK ("termos"."tipo" in ('consentimento_dados', 'uso_imagem', 'mensagens', 'viagem', 'outro')),
	CONSTRAINT "termos_titulo_valido" CHECK (btrim("termos"."titulo") = "termos"."titulo" and char_length("termos"."titulo") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "aceites" ADD CONSTRAINT "aceites_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aceites" ADD CONSTRAINT "aceites_espaco_termo_versao_fk" FOREIGN KEY ("espaco_id","termo_versao_id") REFERENCES "public"."termo_versoes"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aceites" ADD CONSTRAINT "aceites_espaco_relacao_fk" FOREIGN KEY ("espaco_id","em_nome_de","aceito_por") REFERENCES "public"."relacoes"("espaco_id","pessoa_id","relacionada_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "termo_versoes" ADD CONSTRAINT "termo_versoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "termo_versoes" ADD CONSTRAINT "termo_versoes_espaco_termo_fk" FOREIGN KEY ("espaco_id","termo_id") REFERENCES "public"."termos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "termos" ADD CONSTRAINT "termos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "aceites_espaco_em_nome_de_idx" ON "aceites" USING btree ("espaco_id","em_nome_de");--> statement-breakpoint
CREATE UNIQUE INDEX "termos_espaco_tipo_uidx" ON "termos" USING btree ("espaco_id","tipo") WHERE "termos"."tipo" <> 'outro';