ALTER TABLE "espacos" ADD COLUMN "silencio_inicio" smallint DEFAULT 1260 NOT NULL;--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "silencio_fim" smallint DEFAULT 480 NOT NULL;--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "limite_semanal_mensagens" smallint DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "agendada_para" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "motivo_regra" text;--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "urgente_aprovada" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_regras_mensagens_validas" CHECK ("espacos"."silencio_inicio" between 0 and 1439 and "espacos"."silencio_fim" between 0 and 1439 and "espacos"."silencio_inicio" <> "espacos"."silencio_fim" and "espacos"."limite_semanal_mensagens" between 1 and 100);