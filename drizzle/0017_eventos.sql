-- fabrica: sem-atualizado public.eventos é somente de acréscimo; ocorrido_em é o carimbo de criação definido pelo banco.
CREATE TABLE "eventos" (
	"id" uuid NOT NULL,
	"espaco_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"alvo_tipo" text NOT NULL,
	"alvo_id" uuid NOT NULL,
	"ator_id" uuid,
	"ocorrido_em" timestamp with time zone DEFAULT now() NOT NULL,
	"dados" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "eventos_espaco_id_id_pk" PRIMARY KEY("espaco_id","id"),
	CONSTRAINT "eventos_tipo_valido" CHECK (char_length("eventos"."tipo") between 1 and 120),
	CONSTRAINT "eventos_alvo_tipo_valido" CHECK (char_length("eventos"."alvo_tipo") between 1 and 60),
	CONSTRAINT "eventos_dados_objeto" CHECK (jsonb_typeof("eventos"."dados") = 'object')
);
--> statement-breakpoint
ALTER TABLE "eventos" ADD CONSTRAINT "eventos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos" ADD CONSTRAINT "eventos_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos" ADD CONSTRAINT "eventos_espaco_ator_fk" FOREIGN KEY ("espaco_id","ator_id") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "eventos_linha_do_tempo_idx" ON "eventos" USING btree ("espaco_id","pessoa_id","ocorrido_em" DESC NULLS LAST,"id" DESC NULLS LAST);