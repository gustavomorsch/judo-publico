CREATE TABLE "locais" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"tipo" text NOT NULL,
	"endereco" text,
	"organizacao_id" uuid,
	"ativo" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "locais_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "locais_tipo_valido" CHECK ("locais"."tipo" in ('sede', 'colegio_parceiro', 'outro')),
	CONSTRAINT "locais_nome_tamanho" CHECK (char_length(trim("locais"."nome")) > 0 and char_length("locais"."nome") <= 200),
	CONSTRAINT "locais_endereco_tamanho" CHECK ("locais"."endereco" is null or (char_length(trim("locais"."endereco")) > 0 and char_length("locais"."endereco") <= 300))
);
--> statement-breakpoint
ALTER TABLE "locais" ADD CONSTRAINT "locais_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locais" ADD CONSTRAINT "locais_espaco_organizacao_fk" FOREIGN KEY ("espaco_id","organizacao_id") REFERENCES "public"."organizacoes"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "locais_espaco_ativo_nome_idx" ON "locais" USING btree ("espaco_id","ativo","nome");--> statement-breakpoint
CREATE INDEX "locais_espaco_organizacao_idx" ON "locais" USING btree ("espaco_id","organizacao_id");