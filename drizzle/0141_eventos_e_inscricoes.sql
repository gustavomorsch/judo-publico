CREATE TABLE "eventos_espaco" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"nome" text NOT NULL,
	"data" date NOT NULL,
	"hora" time,
	"local_id" uuid,
	"local_texto" text,
	"publico" jsonb,
	"prazo_inscricao" date NOT NULL,
	"oferta_taxa_id" uuid,
	"termo_exigido_id" uuid,
	"campos_inscricao" text[] DEFAULT '{}'::text[] NOT NULL,
	"situacao" text DEFAULT 'aberto' NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "eventos_espaco_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "eventos_espaco_tipo_valido" CHECK ("eventos_espaco"."tipo" ~ '^[a-z][a-z0-9_]{0,59}$'),
	CONSTRAINT "eventos_espaco_nome_valido" CHECK (btrim("eventos_espaco"."nome") = "eventos_espaco"."nome" and char_length("eventos_espaco"."nome") between 1 and 200),
	CONSTRAINT "eventos_espaco_local_unico" CHECK ("eventos_espaco"."local_id" is null or "eventos_espaco"."local_texto" is null),
	CONSTRAINT "eventos_espaco_local_texto_valido" CHECK ("eventos_espaco"."local_texto" is null or (btrim("eventos_espaco"."local_texto") = "eventos_espaco"."local_texto" and char_length("eventos_espaco"."local_texto") between 1 and 200)),
	CONSTRAINT "eventos_espaco_publico_valido" CHECK ("eventos_espaco"."publico" is null or (jsonb_typeof("eventos_espaco"."publico") = 'object' and coalesce("eventos_espaco"."publico" ->> 'tipo', '') in ('segmento', 'grupo', 'lista_avaliacao'))),
	CONSTRAINT "eventos_espaco_prazo_valido" CHECK ("eventos_espaco"."prazo_inscricao" <= "eventos_espaco"."data"),
	CONSTRAINT "eventos_espaco_situacao_valida" CHECK ("eventos_espaco"."situacao" in ('aberto', 'encerrado', 'cancelado'))
);
--> statement-breakpoint
CREATE TABLE "inscricoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"evento_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"situacao" text NOT NULL,
	"resultado" text,
	"campos_extras" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inscricoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "inscricoes_espaco_evento_pessoa_unique" UNIQUE("espaco_id","evento_id","pessoa_id"),
	CONSTRAINT "inscricoes_situacao_valida" CHECK ("inscricoes"."situacao" in ('convidado', 'inscrito', 'confirmado', 'compareceu', 'ausente')),
	CONSTRAINT "inscricoes_resultado_valido" CHECK ("inscricoes"."resultado" is null or "inscricoes"."resultado" ~ '^[a-z][a-z0-9_]{0,59}$'),
	CONSTRAINT "inscricoes_campos_extras_objeto" CHECK (jsonb_typeof("inscricoes"."campos_extras") = 'object')
);
--> statement-breakpoint
ALTER TABLE "eventos_espaco" ADD CONSTRAINT "eventos_espaco_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos_espaco" ADD CONSTRAINT "eventos_espaco_local_fk" FOREIGN KEY ("espaco_id","local_id") REFERENCES "public"."locais"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos_espaco" ADD CONSTRAINT "eventos_espaco_oferta_taxa_fk" FOREIGN KEY ("espaco_id","oferta_taxa_id") REFERENCES "public"."ofertas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos_espaco" ADD CONSTRAINT "eventos_espaco_termo_exigido_fk" FOREIGN KEY ("espaco_id","termo_exigido_id") REFERENCES "public"."termos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inscricoes" ADD CONSTRAINT "inscricoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inscricoes" ADD CONSTRAINT "inscricoes_espaco_evento_fk" FOREIGN KEY ("espaco_id","evento_id") REFERENCES "public"."eventos_espaco"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inscricoes" ADD CONSTRAINT "inscricoes_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "eventos_espaco_espaco_data_idx" ON "eventos_espaco" USING btree ("espaco_id","data" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inscricoes_espaco_pessoa_idx" ON "inscricoes" USING btree ("espaco_id","pessoa_id");