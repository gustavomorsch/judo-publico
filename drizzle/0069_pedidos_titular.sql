-- fabrica: sem-atualizado pedidos_titular é auditoria de acréscimo, feito_em registra a ação.
CREATE TABLE "pedidos_titular" (
	"id" uuid NOT NULL,
	"espaco_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"feito_por" uuid NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"feito_em" timestamp with time zone DEFAULT now() NOT NULL,
	"resumo" jsonb NOT NULL,
	CONSTRAINT "pedidos_titular_espaco_id_id_pk" PRIMARY KEY("espaco_id","id"),
	CONSTRAINT "pedidos_titular_tipo_valido" CHECK ("pedidos_titular"."tipo" in ('exportacao', 'exclusao')),
	CONSTRAINT "pedidos_titular_resumo_objeto" CHECK (jsonb_typeof("pedidos_titular"."resumo") = 'object')
);
--> statement-breakpoint
ALTER TABLE "pedidos_titular" ADD CONSTRAINT "pedidos_titular_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedidos_titular" ADD CONSTRAINT "pedidos_titular_espaco_id_feito_por_membros_espaco_id_usuario_id_fk" FOREIGN KEY ("espaco_id","feito_por") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pedidos_titular_espaco_momento_idx" ON "pedidos_titular" USING btree ("espaco_id","feito_em","id");