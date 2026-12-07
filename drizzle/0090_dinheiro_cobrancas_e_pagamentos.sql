CREATE TABLE "cobranca_itens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"cobranca_id" uuid NOT NULL,
	"assinatura_id" uuid,
	"descricao" text NOT NULL,
	"competencia" date NOT NULL,
	"valor_centavos" integer NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cobranca_itens_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "cobranca_itens_descricao_valida" CHECK ("cobranca_itens"."descricao" is not null and btrim("cobranca_itens"."descricao") = "cobranca_itens"."descricao" and char_length("cobranca_itens"."descricao") between 1 and 200),
	CONSTRAINT "cobranca_itens_competencia_primeiro_dia" CHECK ("cobranca_itens"."competencia" is not null and extract(day from "cobranca_itens"."competencia") = 1),
	CONSTRAINT "cobranca_itens_valor_valido" CHECK ("cobranca_itens"."valor_centavos" is not null and "cobranca_itens"."valor_centavos" between 1 and 100000000)
);
--> statement-breakpoint
CREATE TABLE "cobrancas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pagador_id" uuid,
	"vencimento" date NOT NULL,
	"valor_total_centavos" integer NOT NULL,
	"situacao" text DEFAULT 'aberta' NOT NULL,
	"estado_provedor" text,
	"id_externo" text,
	"link_pagamento" text,
	"motivo_cancelamento" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cobrancas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "cobrancas_valor_total_valido" CHECK ("cobrancas"."valor_total_centavos" is not null and "cobrancas"."valor_total_centavos" between 1 and 1000000000),
	CONSTRAINT "cobrancas_situacao_valida" CHECK ("cobrancas"."situacao" is not null and "cobrancas"."situacao" in ('aberta', 'parcial', 'paga', 'cancelada')),
	CONSTRAINT "cobrancas_estado_provedor_valido" CHECK ("cobrancas"."estado_provedor" is null or "cobrancas"."estado_provedor" in ('criada', 'confirmada', 'recebida')),
	CONSTRAINT "cobrancas_motivo_cancelamento_valido" CHECK (("cobrancas"."situacao" = 'cancelada' and "cobrancas"."motivo_cancelamento" is not null and "cobrancas"."motivo_cancelamento" in ('erro_lancamento', 'duplicada', 'isencao', 'acordo', 'encerramento', 'outro')) or ("cobrancas"."situacao" <> 'cancelada' and "cobrancas"."motivo_cancelamento" is null)),
	CONSTRAINT "cobrancas_pagador_obrigatorio_aberta" CHECK ("cobrancas"."situacao" in ('paga', 'cancelada') or "cobrancas"."pagador_id" is not null),
	CONSTRAINT "cobrancas_id_externo_valido" CHECK ("cobrancas"."id_externo" is null or (btrim("cobrancas"."id_externo") = "cobrancas"."id_externo" and char_length("cobrancas"."id_externo") between 1 and 120)),
	CONSTRAINT "cobrancas_link_pagamento_valido" CHECK ("cobrancas"."link_pagamento" is null or (btrim("cobrancas"."link_pagamento") = "cobrancas"."link_pagamento" and char_length("cobrancas"."link_pagamento") between 1 and 500))
);
--> statement-breakpoint
CREATE TABLE "recebimentos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"cobranca_id" uuid NOT NULL,
	"recebido_em" timestamp with time zone DEFAULT now() NOT NULL,
	"valor_centavos" integer NOT NULL,
	"taxa_centavos" integer DEFAULT 0 NOT NULL,
	"forma" text NOT NULL,
	"origem" text NOT NULL,
	"registrado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recebimentos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "recebimentos_valor_valido" CHECK ("recebimentos"."valor_centavos" is not null and "recebimentos"."valor_centavos" between 1 and 1000000000),
	CONSTRAINT "recebimentos_taxa_valida" CHECK ("recebimentos"."taxa_centavos" is not null and "recebimentos"."taxa_centavos" between 0 and 100000000),
	CONSTRAINT "recebimentos_forma_valida" CHECK ("recebimentos"."forma" is not null and "recebimentos"."forma" in ('pix', 'dinheiro', 'cartao', 'transferencia', 'boleto')),
	CONSTRAINT "recebimentos_origem_valida" CHECK ("recebimentos"."origem" is not null and "recebimentos"."origem" in ('manual', 'provedor')),
	CONSTRAINT "recebimentos_registrado_por_origem_valida" CHECK (("recebimentos"."origem" = 'manual' and "recebimentos"."registrado_por" is not null) or ("recebimentos"."origem" = 'provedor' and "recebimentos"."registrado_por" is null))
);
--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD CONSTRAINT "cobranca_itens_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD CONSTRAINT "cobranca_itens_espaco_cobranca_fk" FOREIGN KEY ("espaco_id","cobranca_id") REFERENCES "public"."cobrancas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobranca_itens" ADD CONSTRAINT "cobranca_itens_espaco_assinatura_fk" FOREIGN KEY ("espaco_id","assinatura_id") REFERENCES "public"."assinaturas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas" ADD CONSTRAINT "cobrancas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas" ADD CONSTRAINT "cobrancas_espaco_pagador_fk" FOREIGN KEY ("espaco_id","pagador_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos" ADD CONSTRAINT "recebimentos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos" ADD CONSTRAINT "recebimentos_espaco_cobranca_fk" FOREIGN KEY ("espaco_id","cobranca_id") REFERENCES "public"."cobrancas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos" ADD CONSTRAINT "recebimentos_espaco_registrado_por_fk" FOREIGN KEY ("espaco_id","registrado_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cobranca_itens_espaco_cobranca_idx" ON "cobranca_itens" USING btree ("espaco_id","cobranca_id","id");--> statement-breakpoint
CREATE INDEX "cobranca_itens_espaco_assinatura_competencia_idx" ON "cobranca_itens" USING btree ("espaco_id","assinatura_id","competencia");--> statement-breakpoint
CREATE UNIQUE INDEX "cobrancas_espaco_id_externo_uidx" ON "cobrancas" USING btree ("espaco_id","id_externo") WHERE "cobrancas"."id_externo" is not null;--> statement-breakpoint
CREATE INDEX "cobrancas_espaco_situacao_vencimento_idx" ON "cobrancas" USING btree ("espaco_id","situacao","vencimento","id");--> statement-breakpoint
CREATE INDEX "cobrancas_espaco_pagador_vencimento_idx" ON "cobrancas" USING btree ("espaco_id","pagador_id","vencimento" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "cobrancas_espaco_vencimento_idx" ON "cobrancas" USING btree ("espaco_id","vencimento" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "recebimentos_espaco_cobranca_idx" ON "recebimentos" USING btree ("espaco_id","cobranca_id","recebido_em","id");--> statement-breakpoint
CREATE INDEX "recebimentos_espaco_recebido_em_idx" ON "recebimentos" USING btree ("espaco_id","recebido_em" DESC NULLS LAST,"id" DESC NULLS LAST);