CREATE TABLE "importacoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"criado_por" uuid NOT NULL,
	"arquivo" text NOT NULL,
	"linhas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"situacao" text DEFAULT 'previa' NOT NULL,
	"resumo" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "importacoes_espaco_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "importacoes_arquivo_tamanho" CHECK (char_length("importacoes"."arquivo") between 1 and 255),
	CONSTRAINT "importacoes_linhas_validas" CHECK (case when jsonb_typeof("importacoes"."linhas") = 'array' then jsonb_array_length("importacoes"."linhas") <= 1000 else false end),
	CONSTRAINT "importacoes_situacao_valida" CHECK ("importacoes"."situacao" in ('previa', 'gravando', 'concluida')),
	CONSTRAINT "importacoes_resumo_objeto" CHECK (jsonb_typeof("importacoes"."resumo") = 'object')
);
--> statement-breakpoint
ALTER TABLE "importacoes" ADD CONSTRAINT "importacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "importacoes" ADD CONSTRAINT "importacoes_espaco_id_criado_por_membros_espaco_id_usuario_id_fk" FOREIGN KEY ("espaco_id","criado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;