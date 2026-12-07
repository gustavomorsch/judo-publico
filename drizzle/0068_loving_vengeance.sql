ALTER TABLE "progressoes" DROP CONSTRAINT "progressoes_origem_valida";--> statement-breakpoint
ALTER TABLE "progressoes" ADD COLUMN "corrige_id" uuid;--> statement-breakpoint
ALTER TABLE "progressoes" ADD CONSTRAINT "progressoes_correcao_fk" FOREIGN KEY ("espaco_id","corrige_id") REFERENCES "public"."progressoes"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progressoes" ADD CONSTRAINT "progressoes_correcao_unica" UNIQUE("espaco_id","corrige_id");--> statement-breakpoint
ALTER TABLE "progressoes" ADD CONSTRAINT "progressoes_origem_valida" CHECK ("progressoes"."origem" in ('importacao', 'exame', 'manual', 'correcao'));