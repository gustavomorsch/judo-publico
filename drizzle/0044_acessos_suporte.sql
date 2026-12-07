-- fabrica: sem-atualizado public.acessos_suporte é somente de acréscimo; inicio_em é o carimbo de abertura definido pelo banco.
CREATE TABLE "acessos_suporte" (
	"id" uuid NOT NULL,
	"espaco_id" uuid NOT NULL,
	"operador_id" uuid NOT NULL,
	"motivo" text NOT NULL,
	"inicio_em" timestamp with time zone DEFAULT now() NOT NULL,
	"fim_em" timestamp with time zone NOT NULL,
	CONSTRAINT "acessos_suporte_espaco_id_id_pk" PRIMARY KEY("espaco_id","id"),
	CONSTRAINT "acessos_suporte_motivo_valido" CHECK (btrim("acessos_suporte"."motivo") = "acessos_suporte"."motivo" and char_length("acessos_suporte"."motivo") between 1 and 500),
	CONSTRAINT "acessos_suporte_duracao_duas_horas" CHECK ("acessos_suporte"."fim_em" = "acessos_suporte"."inicio_em" + interval '2 hours')
);
--> statement-breakpoint
ALTER TABLE "membros" ADD COLUMN "somente_suporte" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "acessos_suporte" ADD CONSTRAINT "acessos_suporte_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acessos_suporte" ADD CONSTRAINT "acessos_suporte_operador_id_user_id_fk" FOREIGN KEY ("operador_id") REFERENCES "auth"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "acessos_suporte_espaco_inicio_idx" ON "acessos_suporte" USING btree ("espaco_id","inicio_em" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "acessos_suporte_operador_vigencia_idx" ON "acessos_suporte" USING btree ("operador_id","espaco_id","fim_em" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "membros" ADD CONSTRAINT "membros_somente_suporte_rahz" CHECK (not "membros"."somente_suporte" or "membros"."papel" = 'rahz');