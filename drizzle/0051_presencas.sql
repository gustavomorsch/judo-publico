CREATE TABLE "presencas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"compromisso_id" uuid NOT NULL,
	"pessoa_id" uuid,
	"nome_visitante" text,
	"situacao" text NOT NULL,
	"marcado_em" timestamp with time zone NOT NULL,
	"marcado_por" uuid,
	"recebido_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "presencas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "presencas_id_v7" CHECK (substring("presencas"."id"::text from 15 for 1) = '7' and substring("presencas"."id"::text from 20 for 1) in ('8', '9', 'a', 'b')),
	CONSTRAINT "presencas_situacao_valida" CHECK ("presencas"."situacao" in ('presente', 'falta', 'falta_justificada', 'experimental', 'visitante')),
	CONSTRAINT "presencas_visitante_ou_pessoa" CHECK (("presencas"."situacao" = 'visitante' and "presencas"."pessoa_id" is null and "presencas"."nome_visitante" is not null and btrim("presencas"."nome_visitante") = "presencas"."nome_visitante" and char_length("presencas"."nome_visitante") between 1 and 120) or ("presencas"."situacao" <> 'visitante' and "presencas"."pessoa_id" is not null and "presencas"."nome_visitante" is null))
);
--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_espaco_compromisso_fk" FOREIGN KEY ("espaco_id","compromisso_id") REFERENCES "public"."compromissos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "presencas" ADD CONSTRAINT "presencas_espaco_marcado_por_fk" FOREIGN KEY ("espaco_id","marcado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "presencas_espaco_compromisso_pessoa_idx" ON "presencas" USING btree ("espaco_id","compromisso_id","pessoa_id","marcado_em");