ALTER TABLE "assinaturas" ADD COLUMN "assinatura_anterior_id" uuid;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD COLUMN "origem_criacao" text DEFAULT 'nova' NOT NULL;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD COLUMN "ciclo_inicio_em" date;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_espaco_anterior_fk" FOREIGN KEY ("espaco_id","assinatura_anterior_id") REFERENCES "public"."assinaturas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assinaturas_espaco_anterior_idx" ON "assinaturas" USING btree ("espaco_id","assinatura_anterior_id") WHERE "assinaturas"."assinatura_anterior_id" is not null;--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_anterior_distinta" CHECK ("assinaturas"."assinatura_anterior_id" is null or "assinaturas"."assinatura_anterior_id" <> "assinaturas"."id");--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_origem_criacao_valida" CHECK ("assinaturas"."origem_criacao" is not null and "assinaturas"."origem_criacao" in ('nova', 'troca_grupo', 'troca_oferta'));--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_origem_anterior_consistente" CHECK ("assinaturas"."origem_criacao" <> 'nova' or "assinaturas"."assinatura_anterior_id" is null);--> statement-breakpoint
ALTER TABLE "assinaturas" ADD CONSTRAINT "assinaturas_ciclo_inicio_valido" CHECK ("assinaturas"."ciclo_inicio_em" is null or "assinaturas"."ciclo_inicio_em" <= "assinaturas"."inicio_em");