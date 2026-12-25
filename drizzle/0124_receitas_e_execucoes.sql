CREATE TABLE "execucoes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"receita_id" uuid NOT NULL,
	"gatilho_tipo" text NOT NULL,
	"gatilho_id" uuid NOT NULL,
	"chave_idempotencia" text NOT NULL,
	"situacao" text DEFAULT 'agendada' NOT NULL,
	"executar_em" timestamp with time zone NOT NULL,
	"resultado" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"concluida_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "execucoes_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "execucoes_espaco_receita_chave_unique" UNIQUE("espaco_id","receita_id","chave_idempotencia"),
	CONSTRAINT "execucoes_gatilho_tipo_valido" CHECK (char_length("execucoes"."gatilho_tipo") <= 120 and "execucoes"."gatilho_tipo" ~ '^[a-z][a-z0-9_.]*$'),
	CONSTRAINT "execucoes_chave_valida" CHECK (char_length("execucoes"."chave_idempotencia") between 1 and 200),
	CONSTRAINT "execucoes_situacao_valida" CHECK ("execucoes"."situacao" in ('aguardando_aprovacao', 'agendada', 'executada', 'ignorada', 'bloqueada', 'falhou', 'cancelada')),
	CONSTRAINT "execucoes_resultado_objeto" CHECK (jsonb_typeof("execucoes"."resultado") = 'object'),
	CONSTRAINT "execucoes_concluida_em_consistente" CHECK (("execucoes"."situacao" in ('agendada', 'aguardando_aprovacao')) = ("execucoes"."concluida_em" is null))
);
--> statement-breakpoint
CREATE TABLE "receitas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"chave" text NOT NULL,
	"ligada" boolean DEFAULT false NOT NULL,
	"modo" text DEFAULT 'aprovacao' NOT NULL,
	"parametros" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ligada_em" timestamp with time zone,
	"cursor_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receitas_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "receitas_espaco_chave_unique" UNIQUE("espaco_id","chave"),
	CONSTRAINT "receitas_chave_valida" CHECK (char_length("receitas"."chave") <= 120 and "receitas"."chave" ~ '^[a-z][a-z0-9_.]*$'),
	CONSTRAINT "receitas_modo_valido" CHECK ("receitas"."modo" in ('aprovacao', 'automatico')),
	CONSTRAINT "receitas_parametros_objeto" CHECK (jsonb_typeof("receitas"."parametros") = 'object'),
	CONSTRAINT "receitas_ligada_em_consistente" CHECK (not "receitas"."ligada" or "receitas"."ligada_em" is not null)
);
--> statement-breakpoint
ALTER TABLE "execucoes" ADD CONSTRAINT "execucoes_espaco_receita_fk" FOREIGN KEY ("espaco_id","receita_id") REFERENCES "public"."receitas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receitas" ADD CONSTRAINT "receitas_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "execucoes_espaco_criado_idx" ON "execucoes" USING btree ("espaco_id","criado_em","id");--> statement-breakpoint
CREATE INDEX "execucoes_espaco_gatilho_idx" ON "execucoes" USING btree ("espaco_id","gatilho_id");