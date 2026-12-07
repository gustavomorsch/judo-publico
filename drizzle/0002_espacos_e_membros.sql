CREATE TABLE "espacos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"nome" text NOT NULL,
	"fuso" text DEFAULT 'America/Sao_Paulo' NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "membros" (
	"espaco_id" uuid NOT NULL,
	"usuario_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"papel" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membros_espaco_id_usuario_id_pk" PRIMARY KEY("espaco_id","usuario_id"),
	CONSTRAINT "membros_papel_valido" CHECK ("membros"."papel" in ('dono', 'equipe', 'rahz'))
);
--> statement-breakpoint
ALTER TABLE "membros" ADD CONSTRAINT "membros_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "membros_usuario_espaco_idx" ON "membros" USING btree ("usuario_id","espaco_id");