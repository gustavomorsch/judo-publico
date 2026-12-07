CREATE TABLE "vinculos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"grupo_id" uuid NOT NULL,
	"local_id" uuid NOT NULL,
	"inicio_em" date NOT NULL,
	"fim_em" date,
	"motivo_saida" text,
	"observacao_saida" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vinculos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "vinculos_periodo_valido" CHECK ("vinculos"."fim_em" is null or "vinculos"."fim_em" >= "vinculos"."inicio_em"),
	CONSTRAINT "vinculos_motivo_saida_valido" CHECK (("vinculos"."fim_em" is null and "vinculos"."motivo_saida" is null) or ("vinculos"."fim_em" is not null and "vinculos"."motivo_saida" is not null and "vinculos"."motivo_saida" in ('mudou_de_cidade', 'horario', 'financeiro', 'perdeu_interesse', 'outra_academia', 'troca_de_grupo', 'outro'))),
	CONSTRAINT "vinculos_observacao_saida_valida" CHECK (("vinculos"."fim_em" is null and "vinculos"."observacao_saida" is null) or ("vinculos"."fim_em" is not null and ("vinculos"."observacao_saida" is null or (btrim("vinculos"."observacao_saida") = "vinculos"."observacao_saida" and char_length("vinculos"."observacao_saida") between 1 and 500))))
);
--> statement-breakpoint
ALTER TABLE "vinculos" ADD CONSTRAINT "vinculos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vinculos" ADD CONSTRAINT "vinculos_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vinculos" ADD CONSTRAINT "vinculos_espaco_grupo_fk" FOREIGN KEY ("espaco_id","grupo_id") REFERENCES "public"."grupos"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vinculos" ADD CONSTRAINT "vinculos_espaco_local_fk" FOREIGN KEY ("espaco_id","local_id") REFERENCES "public"."locais"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vinculos_espaco_pessoa_grupo_aberto_uidx" ON "vinculos" USING btree ("espaco_id","pessoa_id","grupo_id") WHERE "vinculos"."fim_em" is null;--> statement-breakpoint
CREATE INDEX "vinculos_espaco_pessoa_inicio_idx" ON "vinculos" USING btree ("espaco_id","pessoa_id","inicio_em","criado_em","id");--> statement-breakpoint
CREATE INDEX "vinculos_espaco_grupo_fim_idx" ON "vinculos" USING btree ("espaco_id","grupo_id","fim_em");--> statement-breakpoint
CREATE INDEX "vinculos_espaco_fim_pessoa_idx" ON "vinculos" USING btree ("espaco_id","fim_em","pessoa_id");