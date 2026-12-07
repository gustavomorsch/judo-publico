ALTER TABLE "espacos" ADD COLUMN "pacote_id" text DEFAULT 'artes-marciais' NOT NULL;--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "pacote_versao" text DEFAULT '1.0.0' NOT NULL;--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "blocos_ligados" text[] DEFAULT ARRAY['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe']::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "marca" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_blocos_ligados_validos" CHECK (case when array_ndims("espacos"."blocos_ligados") = 1 then
    "espacos"."blocos_ligados" <@ ARRAY['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe']::text[]
    and "espacos"."blocos_ligados" @> ARRAY['nucleo']::text[]
    and array_position("espacos"."blocos_ligados", null) is null
    and cardinality(array_positions("espacos"."blocos_ligados", 'nucleo')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'pessoas')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'agenda')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'presenca')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'niveis')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'documentos')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'equipe')) <= 1
    else false end);