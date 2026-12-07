CREATE TABLE "tarefas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"chave_idempotencia" text NOT NULL,
	"dados" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"situacao" text DEFAULT 'pendente' NOT NULL,
	"tentativas" integer DEFAULT 0 NOT NULL,
	"proxima_tentativa_em" timestamp with time zone DEFAULT now() NOT NULL,
	"iniciada_em" timestamp with time zone,
	"ultimo_erro" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"concluida_em" timestamp with time zone,
	CONSTRAINT "tarefas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "tarefas_espaco_chave_unique" UNIQUE("espaco_id","chave_idempotencia"),
	CONSTRAINT "tarefas_tipo_valido" CHECK (char_length("tarefas"."tipo") between 1 and 120),
	CONSTRAINT "tarefas_chave_valida" CHECK (char_length("tarefas"."chave_idempotencia") between 1 and 200),
	CONSTRAINT "tarefas_situacao_valida" CHECK ("tarefas"."situacao" in ('pendente', 'rodando', 'feita', 'falhou', 'desistiu')),
	CONSTRAINT "tarefas_tentativas_nao_negativas" CHECK ("tarefas"."tentativas" >= 0),
	CONSTRAINT "tarefas_ultimo_erro_codigo" CHECK ("tarefas"."ultimo_erro" is null or (char_length("tarefas"."ultimo_erro") <= 120 and "tarefas"."ultimo_erro" ~ '^[A-Z0-9_.:-]+$'))
);
--> statement-breakpoint
ALTER TABLE "tarefas" ADD CONSTRAINT "tarefas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tarefas_fila_pendente_idx" ON "tarefas" USING btree ("situacao","proxima_tentativa_em","criado_em","id") WHERE "tarefas"."situacao" in ('pendente', 'falhou', 'rodando');--> statement-breakpoint
CREATE INDEX "tarefas_espaco_criado_idx" ON "tarefas" USING btree ("espaco_id","criado_em");