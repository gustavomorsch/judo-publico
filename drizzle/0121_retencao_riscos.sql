CREATE TABLE "riscos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"calculado_em" timestamp with time zone NOT NULL,
	"pontos" integer NOT NULL,
	"sinais" jsonb NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "riscos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "riscos_espaco_pessoa_unique" UNIQUE("espaco_id","pessoa_id"),
	CONSTRAINT "riscos_pontos_validos" CHECK ("riscos"."pontos" is not null and "riscos"."pontos" >= 0),
	CONSTRAINT "riscos_sinais_validos" CHECK ("riscos"."sinais" is not null and jsonb_typeof("riscos"."sinais") = 'array')
);
--> statement-breakpoint
CREATE TABLE "riscos_financeiros" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"calculado_em" timestamp with time zone NOT NULL,
	"pontos" integer NOT NULL,
	"sinais" jsonb NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "riscos_financeiros_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "riscos_financeiros_espaco_pessoa_unique" UNIQUE("espaco_id","pessoa_id"),
	CONSTRAINT "riscos_financeiros_pontos_validos" CHECK ("riscos_financeiros"."pontos" is not null and "riscos_financeiros"."pontos" >= 0),
	CONSTRAINT "riscos_financeiros_sinais_validos" CHECK ("riscos_financeiros"."sinais" is not null and jsonb_typeof("riscos_financeiros"."sinais") = 'array')
);
--> statement-breakpoint
ALTER TABLE "riscos" ADD CONSTRAINT "riscos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "riscos" ADD CONSTRAINT "riscos_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "riscos_financeiros" ADD CONSTRAINT "riscos_financeiros_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "riscos_financeiros" ADD CONSTRAINT "riscos_financeiros_espaco_pessoa_fk" FOREIGN KEY ("espaco_id","pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;