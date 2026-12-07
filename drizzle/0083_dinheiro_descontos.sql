CREATE TABLE "descontos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"tipo" text NOT NULL,
	"valor" integer NOT NULL,
	"motivo" text NOT NULL,
	"ativo" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "descontos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "descontos_nome_valido" CHECK (btrim("descontos"."nome") = "descontos"."nome" and char_length("descontos"."nome") between 1 and 120),
	CONSTRAINT "descontos_tipo_valido" CHECK ("descontos"."tipo" is not null and "descontos"."tipo" in ('percentual', 'valor_fixo')),
	CONSTRAINT "descontos_valor_valido" CHECK ((
        "descontos"."tipo" = 'percentual'
        and "descontos"."valor" between 0 and 10000
      ) or (
        "descontos"."tipo" = 'valor_fixo'
        and "descontos"."valor" between 0 and 100000000
      )),
	CONSTRAINT "descontos_motivo_valido" CHECK ("descontos"."motivo" is not null and "descontos"."motivo" in ('irmao', 'bolsa', 'pagamento_antecipado', 'combinado'))
);
--> statement-breakpoint
ALTER TABLE "descontos" ADD CONSTRAINT "descontos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "descontos_espaco_ativo_nome_idx" ON "descontos" USING btree ("espaco_id","ativo","nome");