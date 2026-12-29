-- fabrica: sem-atualizado tabela append-only de toques de ação, sem UPDATE nem DELETE
CREATE TABLE "toques_acao" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"indicador_id" text NOT NULL,
	"membro_id" uuid NOT NULL,
	"tocado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "toques_acao_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "toques_acao_indicador_id_valido" CHECK ("toques_acao"."indicador_id" is not null and btrim("toques_acao"."indicador_id") = "toques_acao"."indicador_id" and char_length("toques_acao"."indicador_id") between 3 and 120 and "toques_acao"."indicador_id" ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
ALTER TABLE "toques_acao" ADD CONSTRAINT "toques_acao_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "toques_acao" ADD CONSTRAINT "toques_acao_espaco_membro_fk" FOREIGN KEY ("espaco_id","membro_id") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "toques_acao_espaco_tocado_idx" ON "toques_acao" USING btree ("espaco_id","tocado_em" DESC NULLS LAST,"id" DESC NULLS LAST);