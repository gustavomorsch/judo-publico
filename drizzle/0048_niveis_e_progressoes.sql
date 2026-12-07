CREATE TABLE "niveis" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"escala" text NOT NULL,
	"nome" text NOT NULL,
	"ordem" integer NOT NULL,
	"cor" text,
	"ativo" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "niveis_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "niveis_escala_valida" CHECK ("niveis"."escala" ~ '^[a-z][a-z0-9_]{0,59}$'),
	CONSTRAINT "niveis_nome_tamanho" CHECK (char_length(trim("niveis"."nome")) > 0 and char_length("niveis"."nome") <= 200),
	CONSTRAINT "niveis_ordem_positiva" CHECK ("niveis"."ordem" >= 1),
	CONSTRAINT "niveis_cor_valida" CHECK ("niveis"."cor" is null or "niveis"."cor" ~ '^#[0-9a-f]{6}$')
);
--> statement-breakpoint
CREATE TABLE "progressoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"nivel_id" uuid NOT NULL,
	"concedida_em" date NOT NULL,
	"concedida_por" uuid,
	"origem" text NOT NULL,
	"observacao" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "progressoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "progressoes_origem_valida" CHECK ("progressoes"."origem" in ('importacao', 'exame', 'manual')),
	CONSTRAINT "progressoes_observacao_tamanho" CHECK ("progressoes"."observacao" is null or (btrim("progressoes"."observacao") = "progressoes"."observacao" and char_length("progressoes"."observacao") between 1 and 500))
);
--> statement-breakpoint
ALTER TABLE "niveis" ADD CONSTRAINT "niveis_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progressoes" ADD CONSTRAINT "progressoes_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progressoes" ADD CONSTRAINT "progressoes_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progressoes" ADD CONSTRAINT "progressoes_espaco_nivel_fk" FOREIGN KEY ("espaco_id","nivel_id") REFERENCES "public"."niveis"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progressoes" ADD CONSTRAINT "progressoes_espaco_concedida_por_fk" FOREIGN KEY ("espaco_id","concedida_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "niveis_espaco_escala_ordem_idx" ON "niveis" USING btree ("espaco_id","escala","ordem");--> statement-breakpoint
CREATE INDEX "progressoes_espaco_pessoa_concedida_idx" ON "progressoes" USING btree ("espaco_id","pessoa_id","concedida_em");--> statement-breakpoint
CREATE INDEX "progressoes_espaco_nivel_idx" ON "progressoes" USING btree ("espaco_id","nivel_id");