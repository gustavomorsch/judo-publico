CREATE TABLE "assinaturas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"vinculo_id" uuid NOT NULL,
	"oferta_id" uuid NOT NULL,
	"desconto_id" uuid,
	"valor_combinado_centavos" integer NOT NULL,
	"pagador_id" uuid NOT NULL,
	"recebedor" text DEFAULT 'espaco' NOT NULL,
	"organizacao_recebedora_id" uuid,
	"dia_vencimento" smallint NOT NULL,
	"creditos_saldo" integer,
	"inicio_em" date NOT NULL,
	"fim_em" date,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assinaturas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "assinaturas_recebedor_valido" CHECK ("assinaturas"."recebedor" is not null and "assinaturas"."recebedor" in ('espaco', 'organizacao')),
	CONSTRAINT "assinaturas_recebedor_organizacao_valida" CHECK (("assinaturas"."recebedor" = 'espaco' and "assinaturas"."organizacao_recebedora_id" is null) or ("assinaturas"."recebedor" = 'organizacao' and "assinaturas"."organizacao_recebedora_id" is not null)),
	CONSTRAINT "assinaturas_dia_vencimento_valido" CHECK ("assinaturas"."dia_vencimento" is not null and "assinaturas"."dia_vencimento" between 1 and 28),
	CONSTRAINT "assinaturas_valor_combinado_valido" CHECK ("assinaturas"."valor_combinado_centavos" is not null and "assinaturas"."valor_combinado_centavos" between 0 and 100000000),
	CONSTRAINT "assinaturas_creditos_saldo_valido" CHECK ("assinaturas"."creditos_saldo" is null or "assinaturas"."creditos_saldo" >= 0),
	CONSTRAINT "assinaturas_periodo_valido" CHECK ("assinaturas"."fim_em" is null or "assinaturas"."fim_em" >= "assinaturas"."inicio_em")
);
--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_espaco_vinculo_fk" FOREIGN KEY ("espaco_id","vinculo_id") REFERENCES "public"."vinculos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_espaco_oferta_fk" FOREIGN KEY ("espaco_id","oferta_id") REFERENCES "public"."ofertas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_espaco_desconto_fk" FOREIGN KEY ("espaco_id","desconto_id") REFERENCES "public"."descontos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_espaco_pagador_fk" FOREIGN KEY ("espaco_id","pagador_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_espaco_organizacao_recebedora_fk" FOREIGN KEY ("espaco_id","organizacao_recebedora_id") REFERENCES "public"."organizacoes"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assinaturas_espaco_vinculo_aberta_uidx" ON "assinaturas" USING btree ("espaco_id","vinculo_id") WHERE "assinaturas"."fim_em" is null;--> statement-breakpoint
CREATE INDEX "assinaturas_espaco_vinculo_inicio_idx" ON "assinaturas" USING btree ("espaco_id","vinculo_id","inicio_em" DESC NULLS LAST,"criado_em" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "assinaturas_espaco_recebedor_vigencia_idx" ON "assinaturas" USING btree ("espaco_id","recebedor","inicio_em","fim_em");--> statement-breakpoint
CREATE INDEX "assinaturas_espaco_pagador_idx" ON "assinaturas" USING btree ("espaco_id","pagador_id");--> statement-breakpoint
CREATE INDEX "assinaturas_espaco_oferta_fim_idx" ON "assinaturas" USING btree ("espaco_id","oferta_id","fim_em");--> statement-breakpoint
CREATE INDEX "eventos_espaco_tipo_ocorrido_idx" ON "eventos" USING btree ("espaco_id","tipo","ocorrido_em","id");