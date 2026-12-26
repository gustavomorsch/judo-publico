CREATE TABLE "excecoes_local" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"local_id" uuid,
	"inicio" date NOT NULL,
	"fim" date NOT NULL,
	"tipo" text NOT NULL,
	"descricao" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "excecoes_local_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "excecoes_local_espaco_local_periodo_unique" UNIQUE NULLS NOT DISTINCT("espaco_id","local_id","inicio","fim"),
	CONSTRAINT "excecoes_local_periodo_valido" CHECK ("excecoes_local"."fim" >= "excecoes_local"."inicio" and "excecoes_local"."fim" - "excecoes_local"."inicio" < 366),
	CONSTRAINT "excecoes_local_tipo_valido" CHECK ("excecoes_local"."tipo" in ('sem_aula', 'horario_especial')),
	CONSTRAINT "excecoes_local_descricao_valida" CHECK (btrim("excecoes_local"."descricao") = "excecoes_local"."descricao" and char_length("excecoes_local"."descricao") between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "feriados" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"data" date NOT NULL,
	"nome" text NOT NULL,
	"abrangencia" text NOT NULL,
	"uf" text,
	"municipio_ibge" text,
	CONSTRAINT "feriados_data_nome_lugar_unique" UNIQUE NULLS NOT DISTINCT("data","nome","uf","municipio_ibge"),
	CONSTRAINT "feriados_nome_valido" CHECK (btrim("feriados"."nome") = "feriados"."nome" and char_length("feriados"."nome") between 1 and 120),
	CONSTRAINT "feriados_abrangencia_valida" CHECK (case "feriados"."abrangencia"
        when 'nacional' then "feriados"."uf" is null and "feriados"."municipio_ibge" is null
        when 'estadual' then "feriados"."uf" is not null and "feriados"."uf" ~ '^[A-Z]{2}$' and "feriados"."municipio_ibge" is null
        when 'municipal' then "feriados"."uf" is not null and "feriados"."uf" ~ '^[A-Z]{2}$' and "feriados"."municipio_ibge" is not null and "feriados"."municipio_ibge" ~ '^[0-9]{7}$'
        else false end)
);
--> statement-breakpoint
CREATE TABLE "feriados_ignorados" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"data" date NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feriados_ignorados_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "feriados_ignorados_espaco_data_unique" UNIQUE("espaco_id","data")
);
--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "uf" text;--> statement-breakpoint
ALTER TABLE "espacos" ADD COLUMN "municipio_ibge" text;--> statement-breakpoint
ALTER TABLE "excecoes_local" ADD CONSTRAINT "excecoes_local_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "excecoes_local" ADD CONSTRAINT "excecoes_local_espaco_local_fk" FOREIGN KEY ("espaco_id","local_id") REFERENCES "public"."locais"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feriados_ignorados" ADD CONSTRAINT "feriados_ignorados_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "excecoes_local_espaco_inicio_fim_idx" ON "excecoes_local" USING btree ("espaco_id","inicio","fim");--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_uf_valida" CHECK ("espacos"."uf" is null or "espacos"."uf" ~ '^[A-Z]{2}$');--> statement-breakpoint
ALTER TABLE "espacos" ADD CONSTRAINT "espacos_municipio_ibge_valido" CHECK ("espacos"."municipio_ibge" is null or ("espacos"."uf" is not null and "espacos"."municipio_ibge" ~ '^[0-9]{7}$'));