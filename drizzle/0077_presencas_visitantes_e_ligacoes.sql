CREATE TABLE "presencas_ligacoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"espaco_id" uuid NOT NULL,
	"presenca_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"ligado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "presencas_ligacoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "presencas_ligacoes_espaco_presenca_unique" UNIQUE("espaco_id","presenca_id")
);
--> statement-breakpoint
ALTER TABLE "presencas" DROP CONSTRAINT "presencas_visitante_ou_pessoa";--> statement-breakpoint
ALTER TABLE "presencas_ligacoes" ADD CONSTRAINT "presencas_ligacoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presencas_ligacoes" ADD CONSTRAINT "presencas_ligacoes_espaco_presenca_fk" FOREIGN KEY ("espaco_id","presenca_id") REFERENCES "public"."presencas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presencas_ligacoes" ADD CONSTRAINT "presencas_ligacoes_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presencas_ligacoes" ADD CONSTRAINT "presencas_ligacoes_espaco_ligado_por_fk" FOREIGN KEY ("espaco_id","ligado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "presencas_ligacoes_espaco_pessoa_idx" ON "presencas_ligacoes" USING btree ("espaco_id","pessoa_id");--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_visitante_ou_pessoa" CHECK (("presencas"."situacao" in ('visitante', 'experimental') and "presencas"."pessoa_id" is null and "presencas"."nome_visitante" is not null and btrim("presencas"."nome_visitante") = "presencas"."nome_visitante" and char_length("presencas"."nome_visitante") between 1 and 120) or ("presencas"."situacao" <> 'visitante' and "presencas"."pessoa_id" is not null and "presencas"."nome_visitante" is null));