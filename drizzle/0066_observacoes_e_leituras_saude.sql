-- fabrica: sem-atualizado Observações e leituras são registros imutáveis, só de acréscimo.
-- leituras_saude usa lido_em como momento de criação do registro, conforme o contrato da PES.7.
CREATE TABLE "leituras_saude" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"observacao_id" uuid NOT NULL,
	"leitor_id" uuid NOT NULL,
	"lido_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leituras_saude_espaco_id_id_unique" UNIQUE("espaco_id","id")
);
--> statement-breakpoint
CREATE TABLE "observacoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"texto" text NOT NULL,
	"saude" boolean DEFAULT false NOT NULL,
	"compromisso_id" uuid,
	"autor_id" uuid NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "observacoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "observacoes_texto_tamanho" CHECK (char_length(btrim("observacoes"."texto")) > 0 and char_length("observacoes"."texto") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "leituras_saude" ADD CONSTRAINT "leituras_saude_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leituras_saude" ADD CONSTRAINT "leituras_saude_espaco_id_observacao_id_observacoes_espaco_id_id_fk" FOREIGN KEY ("espaco_id","observacao_id") REFERENCES "public"."observacoes"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leituras_saude" ADD CONSTRAINT "leituras_saude_espaco_id_leitor_id_membros_espaco_id_usuario_id_fk" FOREIGN KEY ("espaco_id","leitor_id") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observacoes" ADD CONSTRAINT "observacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observacoes" ADD CONSTRAINT "observacoes_espaco_id_pessoa_id_pessoas_espaco_id_id_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observacoes" ADD CONSTRAINT "observacoes_espaco_id_autor_id_membros_espaco_id_usuario_id_fk" FOREIGN KEY ("espaco_id","autor_id") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observacoes" ADD CONSTRAINT "observacoes_espaco_compromisso_fk" FOREIGN KEY ("espaco_id","compromisso_id") REFERENCES "public"."compromissos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leituras_saude_espaco_observacao_lido_idx" ON "leituras_saude" USING btree ("espaco_id","observacao_id","lido_em");--> statement-breakpoint
CREATE INDEX "observacoes_espaco_pessoa_criado_idx" ON "observacoes" USING btree ("espaco_id","pessoa_id","criado_em","id");