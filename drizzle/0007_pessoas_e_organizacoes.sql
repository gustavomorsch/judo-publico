CREATE TABLE "organizacoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"tipo" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizacoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "organizacoes_nome_tamanho" CHECK (char_length(trim("organizacoes"."nome")) > 0 and char_length("organizacoes"."nome") <= 200),
	CONSTRAINT "organizacoes_tipo_tamanho" CHECK (char_length(trim("organizacoes"."tipo")) > 0 and char_length("organizacoes"."tipo") <= 60)
);
--> statement-breakpoint
CREATE TABLE "pessoas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"organizacao_id" uuid,
	"nome" text NOT NULL,
	"email" text,
	"telefone" text,
	"origem" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pessoas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "pessoas_nome_tamanho" CHECK (char_length(trim("pessoas"."nome")) > 0 and char_length("pessoas"."nome") <= 200),
	CONSTRAINT "pessoas_email_tamanho" CHECK ("pessoas"."email" is null or (char_length(trim("pessoas"."email")) > 0 and char_length("pessoas"."email") <= 254)),
	CONSTRAINT "pessoas_origem_tamanho" CHECK ("pessoas"."origem" is null or (char_length(trim("pessoas"."origem")) > 0 and char_length("pessoas"."origem") <= 60)),
	CONSTRAINT "pessoas_telefone_tamanho" CHECK ("pessoas"."telefone" is null or (char_length(trim("pessoas"."telefone")) > 0 and char_length("pessoas"."telefone") <= 20))
);
--> statement-breakpoint
ALTER TABLE "organizacoes" ADD CONSTRAINT "organizacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pessoas" ADD CONSTRAINT "pessoas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pessoas" ADD CONSTRAINT "pessoas_espaco_organizacao_fk" FOREIGN KEY ("espaco_id","organizacao_id") REFERENCES "public"."organizacoes"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organizacoes_espaco_nome_idx" ON "organizacoes" USING btree ("espaco_id","nome");--> statement-breakpoint
CREATE INDEX "pessoas_espaco_telefone_idx" ON "pessoas" USING btree ("espaco_id","telefone");--> statement-breakpoint
CREATE INDEX "pessoas_espaco_organizacao_idx" ON "pessoas" USING btree ("espaco_id","organizacao_id");--> statement-breakpoint
CREATE INDEX "pessoas_espaco_nome_idx" ON "pessoas" USING btree ("espaco_id","nome");