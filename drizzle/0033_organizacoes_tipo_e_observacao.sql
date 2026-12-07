ALTER TABLE "organizacoes" DROP CONSTRAINT "organizacoes_tipo_tamanho";--> statement-breakpoint
ALTER TABLE "organizacoes" ADD COLUMN "observacao" text;--> statement-breakpoint
ALTER TABLE "organizacoes" ADD CONSTRAINT "organizacoes_tipo_valido" CHECK ("organizacoes"."tipo" in ('parceira', 'cliente', 'outra'));--> statement-breakpoint
ALTER TABLE "organizacoes" ADD CONSTRAINT "organizacoes_observacao_tamanho" CHECK ("organizacoes"."observacao" is null or (btrim("organizacoes"."observacao") = "organizacoes"."observacao" and char_length("organizacoes"."observacao") between 1 and 1000));