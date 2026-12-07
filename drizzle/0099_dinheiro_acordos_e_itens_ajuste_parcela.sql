CREATE TABLE "acordos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"cobranca_id" uuid NOT NULL,
	"pagador_id" uuid,
	"tipo" text NOT NULL,
	"detalhes" jsonb NOT NULL,
	"criado_por" uuid NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "acordos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "acordos_tipo_valido" CHECK ("acordos"."tipo" is not null and "acordos"."tipo" in ('nova_data', 'desconto', 'parcelamento')),
	CONSTRAINT "acordos_detalhes_objeto" CHECK ("acordos"."detalhes" is not null and jsonb_typeof("acordos"."detalhes") = 'object')
);
--> statement-breakpoint
ALTER TABLE "cobranca_itens" DROP CONSTRAINT "cobranca_itens_competencia_primeiro_dia";--> statement-breakpoint
ALTER TABLE "cobranca_itens" DROP CONSTRAINT "cobranca_itens_valor_valido";--> statement-breakpoint
ALTER TABLE "cobranca_itens" ALTER COLUMN "competencia" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD COLUMN "tipo" text DEFAULT 'regular' NOT NULL;--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD COLUMN "motivo_ajuste" text;--> statement-breakpoint
ALTER TABLE "acordos" ADD CONSTRAINT "acordos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acordos" ADD CONSTRAINT "acordos_espaco_cobranca_fk" FOREIGN KEY ("espaco_id","cobranca_id") REFERENCES "public"."cobrancas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acordos" ADD CONSTRAINT "acordos_espaco_pagador_fk" FOREIGN KEY ("espaco_id","pagador_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acordos" ADD CONSTRAINT "acordos_espaco_criado_por_fk" FOREIGN KEY ("espaco_id","criado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "acordos_espaco_cobranca_criado_idx" ON "acordos" USING btree ("espaco_id","cobranca_id","criado_em","id");--> statement-breakpoint
CREATE INDEX "acordos_espaco_pagador_criado_idx" ON "acordos" USING btree ("espaco_id","pagador_id","criado_em" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD CONSTRAINT "cobranca_itens_tipo_valido" CHECK ("cobranca_itens"."tipo" is not null and "cobranca_itens"."tipo" in ('regular', 'ajuste', 'parcela'));--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD CONSTRAINT "cobranca_itens_competencia_primeiro_dia" CHECK (("cobranca_itens"."tipo" = 'regular' and "cobranca_itens"."competencia" is not null and extract(day from "cobranca_itens"."competencia") = 1) or ("cobranca_itens"."tipo" in ('ajuste', 'parcela') and "cobranca_itens"."assinatura_id" is null and "cobranca_itens"."competencia" is null));--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD CONSTRAINT "cobranca_itens_valor_valido" CHECK (("cobranca_itens"."tipo" = 'regular' and "cobranca_itens"."valor_centavos" is not null and "cobranca_itens"."valor_centavos" between 1 and 100000000 and "cobranca_itens"."motivo_ajuste" is null) or ("cobranca_itens"."tipo" = 'ajuste' and "cobranca_itens"."valor_centavos" is not null and "cobranca_itens"."valor_centavos" between -100000000 and -1 and "cobranca_itens"."assinatura_id" is null and "cobranca_itens"."competencia" is null and "cobranca_itens"."motivo_ajuste" is not null and "cobranca_itens"."motivo_ajuste" in ('negociacao', 'cortesia', 'correcao', 'outro')) or ("cobranca_itens"."tipo" = 'parcela' and "cobranca_itens"."valor_centavos" is not null and "cobranca_itens"."valor_centavos" between 1 and 1000000000 and "cobranca_itens"."assinatura_id" is null and "cobranca_itens"."competencia" is null and "cobranca_itens"."motivo_ajuste" is null));