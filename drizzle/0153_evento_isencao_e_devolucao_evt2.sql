ALTER TABLE "cobrancas" ADD COLUMN "desfecho_devolucao" text;--> statement-breakpoint
ALTER TABLE "cobrancas" ADD COLUMN "saldo_dispensado_centavos" integer;--> statement-breakpoint
ALTER TABLE "cobrancas" ADD CONSTRAINT "cobrancas_desfecho_devolucao_valido" CHECK ("cobrancas"."desfecho_devolucao" is null or "cobrancas"."desfecho_devolucao" in ('devolvida', 'mantida'));--> statement-breakpoint
ALTER TABLE "cobrancas" ADD CONSTRAINT "cobrancas_saldo_dispensado_valido" CHECK ("cobrancas"."saldo_dispensado_centavos" is null or "cobrancas"."saldo_dispensado_centavos" > 0);