CREATE TABLE "categorias" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"tipo" text NOT NULL,
	"chave_pacote" text,
	"ativa" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categorias_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "categorias_espaco_nome_unique" UNIQUE("espaco_id","nome"),
	CONSTRAINT "categorias_espaco_chave_unique" UNIQUE("espaco_id","chave_pacote"),
	CONSTRAINT "categorias_espaco_id_tipo_unique" UNIQUE("espaco_id","id","tipo"),
	CONSTRAINT "categorias_nome_valido" CHECK (btrim("categorias"."nome") = "categorias"."nome" and char_length("categorias"."nome") between 1 and 80),
	CONSTRAINT "categorias_tipo_valido" CHECK ("categorias"."tipo" in ('receita', 'despesa')),
	CONSTRAINT "categorias_chave_valida" CHECK ("categorias"."chave_pacote" is null or char_length("categorias"."chave_pacote") between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "lancamentos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"categoria_id" uuid NOT NULL,
	"descricao" text,
	"valor_centavos" integer NOT NULL,
	"data" date NOT NULL,
	"forma" text,
	"criado_por" uuid NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lancamentos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "lancamentos_tipo_valido" CHECK ("lancamentos"."tipo" in ('receita', 'despesa')),
	CONSTRAINT "lancamentos_valor_valido" CHECK ("lancamentos"."valor_centavos" between 1 and 100000000),
	CONSTRAINT "lancamentos_descricao_valida" CHECK ("lancamentos"."descricao" is null or char_length("lancamentos"."descricao") between 1 and 300),
	CONSTRAINT "lancamentos_forma_valida" CHECK ("lancamentos"."forma" is null or "lancamentos"."forma" in ('pix', 'dinheiro', 'cartao', 'transferencia', 'boleto'))
);
--> statement-breakpoint
ALTER TABLE "categorias" ADD CONSTRAINT "categorias_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lancamentos" ADD CONSTRAINT "lancamentos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lancamentos" ADD CONSTRAINT "lancamentos_espaco_categoria_fk" FOREIGN KEY ("espaco_id","categoria_id") REFERENCES "public"."categorias"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lancamentos" ADD CONSTRAINT "lancamentos_categoria_tipo_fk" FOREIGN KEY ("espaco_id","categoria_id","tipo") REFERENCES "public"."categorias"("espaco_id","id","tipo") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lancamentos" ADD CONSTRAINT "lancamentos_espaco_id_criado_por_membros_espaco_id_usuario_id_fk" FOREIGN KEY ("espaco_id","criado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lancamentos_espaco_data_idx" ON "lancamentos" USING btree ("espaco_id","data" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "lancamentos_espaco_categoria_idx" ON "lancamentos" USING btree ("espaco_id","categoria_id");