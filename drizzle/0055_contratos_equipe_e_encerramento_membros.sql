CREATE TABLE "contratos_equipe" (
	"id" uuid NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"usuario_id" uuid NOT NULL,
	"funcao" text NOT NULL,
	"forma" text NOT NULL,
	"inicio_em" date NOT NULL,
	"fim_em" date,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contratos_equipe_espaco_id_id_pk" PRIMARY KEY("espaco_id","id"),
	CONSTRAINT "contratos_equipe_funcao_valida" CHECK ("contratos_equipe"."funcao" is not null and "contratos_equipe"."funcao" in ('principal', 'instrutor', 'auxiliar')),
	CONSTRAINT "contratos_equipe_forma_valida" CHECK ("contratos_equipe"."forma" is not null and "contratos_equipe"."forma" in ('clt', 'mei', 'autonomo', 'voluntario')),
	CONSTRAINT "contratos_equipe_periodo_valido" CHECK ("contratos_equipe"."fim_em" is null or "contratos_equipe"."fim_em" >= "contratos_equipe"."inicio_em")
);
--> statement-breakpoint
ALTER TABLE "membros" ADD COLUMN "encerrado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contratos_equipe" ADD CONSTRAINT "contratos_equipe_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contratos_equipe" ADD CONSTRAINT "contratos_equipe_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contratos_equipe" ADD CONSTRAINT "contratos_equipe_espaco_membro_fk" FOREIGN KEY ("espaco_id","usuario_id") REFERENCES "public"."membros"("espaco_id","usuario_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contratos_equipe_espaco_pessoa_aberto_uidx" ON "contratos_equipe" USING btree ("espaco_id","pessoa_id") WHERE "contratos_equipe"."fim_em" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "contratos_equipe_espaco_usuario_aberto_uidx" ON "contratos_equipe" USING btree ("espaco_id","usuario_id") WHERE "contratos_equipe"."fim_em" is null;--> statement-breakpoint
CREATE INDEX "contratos_equipe_espaco_fim_idx" ON "contratos_equipe" USING btree ("espaco_id","fim_em","inicio_em","id");--> statement-breakpoint
ALTER TABLE "membros" ADD CONSTRAINT "membros_encerrado_nao_suporte" CHECK ("membros"."encerrado_em" is null or not "membros"."somente_suporte");