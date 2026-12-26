CREATE TABLE "privado"."avisos_ignorados" (
	"id" uuid PRIMARY KEY NOT NULL,
	"origem" text NOT NULL,
	"id_externo" text NOT NULL,
	"numero_externo_id" text NOT NULL,
	"motivo" text DEFAULT 'numero_desconhecido' NOT NULL,
	"recebido_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avisos_ignorados_origem_id_externo_unique" UNIQUE("origem","id_externo"),
	CONSTRAINT "avisos_ignorados_origem_valida" CHECK (char_length("privado"."avisos_ignorados"."origem") between 1 and 60),
	CONSTRAINT "avisos_ignorados_id_externo_valido" CHECK (char_length("privado"."avisos_ignorados"."id_externo") between 1 and 200),
	CONSTRAINT "avisos_ignorados_numero_valido" CHECK ("privado"."avisos_ignorados"."numero_externo_id" ~ '^[0-9]{5,30}$'),
	CONSTRAINT "avisos_ignorados_motivo_valido" CHECK ("privado"."avisos_ignorados"."motivo" in ('numero_desconhecido'))
);
--> statement-breakpoint
ALTER TABLE "conexoes" ADD COLUMN "conta_externa_id" text;--> statement-breakpoint
ALTER TABLE "conexoes" ADD COLUMN "numero_externo_id" text;--> statement-breakpoint
ALTER TABLE "conexoes" ADD COLUMN "numero_exibicao" text;--> statement-breakpoint
ALTER TABLE "conexoes" ADD COLUMN "teste_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conexoes" ADD COLUMN "teste_situacao" text;--> statement-breakpoint
ALTER TABLE "conexoes" ADD COLUMN "teste_codigo" text;--> statement-breakpoint
ALTER TABLE "conexoes" ADD COLUMN "teste_resumo" text;--> statement-breakpoint
CREATE UNIQUE INDEX "conexoes_numero_externo_ativo_uidx" ON "conexoes" USING btree ("numero_externo_id") WHERE "conexoes"."situacao" = 'ativa' and "conexoes"."numero_externo_id" is not null;--> statement-breakpoint
ALTER TABLE "conexoes" ADD CONSTRAINT "conexoes_numero_externo_valido" CHECK (("conexoes"."conta_externa_id" is null and "conexoes"."numero_externo_id" is null and "conexoes"."numero_exibicao" is null) or ("conexoes"."tipo" = 'whatsapp' and "conexoes"."conta_externa_id" is not null and "conexoes"."conta_externa_id" ~ '^[0-9]{5,30}$' and "conexoes"."numero_externo_id" is not null and "conexoes"."numero_externo_id" ~ '^[0-9]{5,30}$' and "conexoes"."numero_exibicao" is not null and char_length("conexoes"."numero_exibicao") between 1 and 40));--> statement-breakpoint
ALTER TABLE "conexoes" ADD CONSTRAINT "conexoes_teste_valido" CHECK (("conexoes"."teste_em" is null and "conexoes"."teste_situacao" is null and "conexoes"."teste_codigo" is null and "conexoes"."teste_resumo" is null) or ("conexoes"."numero_externo_id" is not null and "conexoes"."teste_em" is not null and "conexoes"."teste_situacao" is not null and "conexoes"."teste_situacao" in ('aceita', 'enviada', 'entregue', 'lida', 'falhou') and ("conexoes"."teste_codigo" is null or "conexoes"."teste_codigo" ~ '^[A-Z0-9_]{1,60}$') and ("conexoes"."teste_resumo" is null or "conexoes"."teste_resumo" ~ '^[0-9a-f]{64}$')));