CREATE TABLE "modelos_mensagem" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"chave" text NOT NULL,
	"titulo" text NOT NULL,
	"texto" text NOT NULL,
	"categoria_meta" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modelos_mensagem_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "modelos_mensagem_espaco_chave_unique" UNIQUE("espaco_id","chave"),
	CONSTRAINT "modelos_mensagem_chave_valida" CHECK (btrim("modelos_mensagem"."chave") = "modelos_mensagem"."chave" and "modelos_mensagem"."chave" ~ '^[a-z][a-z0-9_]{1,59}$'),
	CONSTRAINT "modelos_mensagem_titulo_valido" CHECK (btrim("modelos_mensagem"."titulo") = "modelos_mensagem"."titulo" and char_length("modelos_mensagem"."titulo") between 1 and 120),
	CONSTRAINT "modelos_mensagem_texto_valido" CHECK (btrim("modelos_mensagem"."texto") = "modelos_mensagem"."texto" and char_length("modelos_mensagem"."texto") between 1 and 2000),
	CONSTRAINT "modelos_mensagem_categoria_meta_valida" CHECK ("modelos_mensagem"."categoria_meta" in ('utilidade', 'marketing'))
);
--> statement-breakpoint
ALTER TABLE "modelos_mensagem" ADD CONSTRAINT "modelos_mensagem_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;