CREATE TABLE "compromissos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"espaco_id" uuid NOT NULL,
	"grupo_id" uuid,
	"local_id" uuid NOT NULL,
	"dia" date NOT NULL,
	"hora_inicio" time NOT NULL,
	"duracao_min" smallint NOT NULL,
	"situacao" text DEFAULT 'prevista' NOT NULL,
	"tipo" text DEFAULT 'grupo' NOT NULL,
	"origem_id" uuid,
	"motivo_cancelamento" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "compromissos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "compromissos_situacao_valida" CHECK ("compromissos"."situacao" in ('prevista', 'realizada', 'cancelada')),
	CONSTRAINT "compromissos_tipo_valido" CHECK ("compromissos"."tipo" in ('grupo', 'extra')),
	CONSTRAINT "compromissos_duracao_min_valida" CHECK ("compromissos"."duracao_min" between 15 and 480),
	CONSTRAINT "compromissos_grupo_obrigatorio" CHECK ("compromissos"."tipo" <> 'grupo' or "compromissos"."grupo_id" is not null),
	CONSTRAINT "compromissos_motivo_cancelamento_valido" CHECK (("compromissos"."situacao" = 'cancelada' and "compromissos"."motivo_cancelamento" is not null and btrim("compromissos"."motivo_cancelamento") = "compromissos"."motivo_cancelamento" and char_length("compromissos"."motivo_cancelamento") between 1 and 300) or ("compromissos"."situacao" <> 'cancelada' and "compromissos"."motivo_cancelamento" is null))
);
--> statement-breakpoint
ALTER TABLE "compromissos" ADD CONSTRAINT "compromissos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compromissos" ADD CONSTRAINT "compromissos_espaco_grupo_fk" FOREIGN KEY ("espaco_id","grupo_id") REFERENCES "public"."grupos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compromissos" ADD CONSTRAINT "compromissos_espaco_local_fk" FOREIGN KEY ("espaco_id","local_id") REFERENCES "public"."locais"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "compromissos_espaco_grupo_dia_hora_uidx" ON "compromissos" USING btree ("espaco_id","grupo_id","dia","hora_inicio") WHERE "compromissos"."tipo" = 'grupo';--> statement-breakpoint
CREATE INDEX "compromissos_espaco_dia_hora_idx" ON "compromissos" USING btree ("espaco_id","dia","hora_inicio");--> statement-breakpoint
CREATE INDEX "compromissos_espaco_grupo_dia_idx" ON "compromissos" USING btree ("espaco_id","grupo_id","dia");