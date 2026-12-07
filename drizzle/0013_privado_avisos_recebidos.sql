CREATE TABLE "privado"."avisos_recebidos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"origem" text NOT NULL,
	"id_externo" text NOT NULL,
	"corpo" jsonb,
	"recebido_em" timestamp with time zone DEFAULT now() NOT NULL,
	"processado_em" timestamp with time zone,
	CONSTRAINT "avisos_recebidos_origem_id_externo_unique" UNIQUE("origem","id_externo"),
	CONSTRAINT "avisos_recebidos_origem_valida" CHECK (char_length("privado"."avisos_recebidos"."origem") between 1 and 60),
	CONSTRAINT "avisos_recebidos_id_externo_valido" CHECK (char_length("privado"."avisos_recebidos"."id_externo") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "privado"."avisos_recebidos" ADD CONSTRAINT "avisos_recebidos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "avisos_recebidos_espaco_recebido_idx" ON "privado"."avisos_recebidos" USING btree ("espaco_id","recebido_em");--> statement-breakpoint
CREATE INDEX "avisos_recebidos_limpeza_corpo_idx" ON "privado"."avisos_recebidos" USING btree ("recebido_em") WHERE "privado"."avisos_recebidos"."corpo" is not null;