CREATE TABLE "ofertas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"tipo" text NOT NULL,
	"periodicidade" text,
	"creditos" integer,
	"validade_dias" integer,
	"local_id" uuid,
	"idade_min" smallint,
	"idade_max" smallint,
	"ativa" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ofertas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "ofertas_nome_valido" CHECK (btrim("ofertas"."nome") = "ofertas"."nome" and char_length("ofertas"."nome") between 1 and 120),
	CONSTRAINT "ofertas_tipo_valido" CHECK ("ofertas"."tipo" is not null and "ofertas"."tipo" in ('recorrente', 'creditos', 'avulsa')),
	CONSTRAINT "ofertas_regras_tipo" CHECK ((
        "ofertas"."tipo" = 'recorrente'
        and "ofertas"."periodicidade" is not null
        and "ofertas"."periodicidade" in ('mensal', 'trimestral', 'semestral', 'anual')
        and "ofertas"."creditos" is null
        and "ofertas"."validade_dias" is null
      ) or (
        "ofertas"."tipo" = 'creditos'
        and "ofertas"."periodicidade" is null
        and "ofertas"."creditos" is not null
        and "ofertas"."creditos" between 1 and 1000
        and "ofertas"."validade_dias" is not null
        and "ofertas"."validade_dias" between 1 and 3650
      ) or (
        "ofertas"."tipo" = 'avulsa'
        and "ofertas"."periodicidade" is null
        and "ofertas"."creditos" is null
        and "ofertas"."validade_dias" is null
      )),
	CONSTRAINT "ofertas_idade_min_valida" CHECK ("ofertas"."idade_min" is null or "ofertas"."idade_min" between 0 and 120),
	CONSTRAINT "ofertas_idade_max_valida" CHECK ("ofertas"."idade_max" is null or "ofertas"."idade_max" between 0 and 120),
	CONSTRAINT "ofertas_idade_intervalo_valido" CHECK ("ofertas"."idade_min" is null or "ofertas"."idade_max" is null or "ofertas"."idade_min" <= "ofertas"."idade_max")
);
--> statement-breakpoint
CREATE TABLE "precos_oferta" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"oferta_id" uuid NOT NULL,
	"valor_centavos" integer NOT NULL,
	"vale_desde" date NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "precos_oferta_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "precos_oferta_espaco_oferta_vale_desde_unique" UNIQUE("espaco_id","oferta_id","vale_desde"),
	CONSTRAINT "precos_oferta_valor_centavos_valido" CHECK ("precos_oferta"."valor_centavos" between 0 and 100000000)
);
--> statement-breakpoint
ALTER TABLE "espacos" DROP CONSTRAINT "espacos_blocos_ligados_validos";--> statement-breakpoint
ALTER TABLE "espacos" ALTER COLUMN "blocos_ligados" SET DEFAULT ARRAY['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe', 'dinheiro']::text[];--> statement-breakpoint
ALTER TABLE "ofertas" ADD CONSTRAINT "ofertas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ofertas" ADD CONSTRAINT "ofertas_espaco_local_fk" FOREIGN KEY ("espaco_id","local_id") REFERENCES "public"."locais"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "precos_oferta" ADD CONSTRAINT "precos_oferta_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "precos_oferta" ADD CONSTRAINT "precos_oferta_espaco_oferta_fk" FOREIGN KEY ("espaco_id","oferta_id") REFERENCES "public"."ofertas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ofertas_espaco_ativa_nome_idx" ON "ofertas" USING btree ("espaco_id","ativa","nome");--> statement-breakpoint
CREATE INDEX "ofertas_espaco_local_idx" ON "ofertas" USING btree ("espaco_id","local_id");--> statement-breakpoint
CREATE INDEX "precos_oferta_espaco_oferta_vigencia_idx" ON "precos_oferta" USING btree ("espaco_id","oferta_id","vale_desde" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_blocos_ligados_validos" CHECK (case when array_ndims("espacos"."blocos_ligados") = 1 then
    "espacos"."blocos_ligados" <@ ARRAY['nucleo', 'pessoas', 'agenda', 'presenca', 'niveis', 'documentos', 'equipe', 'dinheiro']::text[]
    and "espacos"."blocos_ligados" @> ARRAY['nucleo']::text[]
    and array_position("espacos"."blocos_ligados", null) is null
    and cardinality(array_positions("espacos"."blocos_ligados", 'nucleo')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'pessoas')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'agenda')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'presenca')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'niveis')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'documentos')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'equipe')) <= 1 and cardinality(array_positions("espacos"."blocos_ligados", 'dinheiro')) <= 1
    else false end);