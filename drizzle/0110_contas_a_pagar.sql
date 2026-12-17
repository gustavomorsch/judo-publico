CREATE TABLE "contas_pagar" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"favorecido_pessoa_id" uuid,
	"favorecido_organizacao_id" uuid,
	"favorecido_texto" text,
	"categoria_id" uuid NOT NULL,
	"categoria_tipo" text DEFAULT 'despesa' NOT NULL,
	"descricao" text,
	"valor_centavos" integer NOT NULL,
	"vencimento" date NOT NULL,
	"recorrente" boolean DEFAULT false NOT NULL,
	"recorrencia_origem_id" uuid,
	"competencia" date NOT NULL,
	"situacao" text DEFAULT 'aberta' NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contas_pagar_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "contas_pagar_origem_competencia_unique" UNIQUE("espaco_id","recorrencia_origem_id","competencia"),
	CONSTRAINT "contas_pagar_favorecido_unico" CHECK (num_nonnulls("contas_pagar"."favorecido_pessoa_id", "contas_pagar"."favorecido_organizacao_id", "contas_pagar"."favorecido_texto") = 1),
	CONSTRAINT "contas_pagar_texto_valido" CHECK ("contas_pagar"."favorecido_texto" is null or (btrim("contas_pagar"."favorecido_texto") = "contas_pagar"."favorecido_texto" and char_length("contas_pagar"."favorecido_texto") between 1 and 160)),
	CONSTRAINT "contas_pagar_descricao_valida" CHECK ("contas_pagar"."descricao" is null or char_length("contas_pagar"."descricao") between 1 and 300),
	CONSTRAINT "contas_pagar_valor_valido" CHECK ("contas_pagar"."valor_centavos" between 1 and 100000000),
	CONSTRAINT "contas_pagar_categoria_despesa" CHECK ("contas_pagar"."categoria_tipo" = 'despesa'),
	CONSTRAINT "contas_pagar_situacao_valida" CHECK ("contas_pagar"."situacao" in ('aberta', 'paga', 'cancelada')),
	CONSTRAINT "contas_pagar_competencia_valida" CHECK ("contas_pagar"."competencia" = date_trunc('month', "contas_pagar"."vencimento"::timestamp)::date),
	CONSTRAINT "contas_pagar_origem_valida" CHECK ("contas_pagar"."recorrencia_origem_id" is null or ("contas_pagar"."recorrencia_origem_id" <> "contas_pagar"."id" and not "contas_pagar"."recorrente"))
);
--> statement-breakpoint
CREATE TABLE "pagamentos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"espaco_id" uuid NOT NULL,
	"conta_id" uuid NOT NULL,
	"pago_em" timestamp with time zone NOT NULL,
	"valor_centavos" integer NOT NULL,
	"forma" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pagamentos_espaco_id_id_unique" UNIQUE("espaco_id","id"),
	CONSTRAINT "pagamentos_espaco_conta_unique" UNIQUE("espaco_id","conta_id"),
	CONSTRAINT "pagamentos_valor_valido" CHECK ("pagamentos"."valor_centavos" between 1 and 100000000),
	CONSTRAINT "pagamentos_forma_valida" CHECK ("pagamentos"."forma" in ('pix', 'dinheiro', 'cartao', 'transferencia', 'boleto'))
);
--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD CONSTRAINT "contas_pagar_origem_fk" FOREIGN KEY ("espaco_id","recorrencia_origem_id") REFERENCES "public"."contas_pagar"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD CONSTRAINT "contas_pagar_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD CONSTRAINT "contas_pagar_categoria_despesa_fk" FOREIGN KEY ("espaco_id","categoria_id","categoria_tipo") REFERENCES "public"."categorias"("espaco_id","id","tipo") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD CONSTRAINT "contas_pagar_pessoa_fk" FOREIGN KEY ("espaco_id","favorecido_pessoa_id") REFERENCES "public"."pessoas"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD CONSTRAINT "contas_pagar_organizacao_fk" FOREIGN KEY ("espaco_id","favorecido_organizacao_id") REFERENCES "public"."organizacoes"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_espaco_id_espacos_id_fk" FOREIGN KEY ("espaco_id") REFERENCES "public"."espacos"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_conta_fk" FOREIGN KEY ("espaco_id","conta_id") REFERENCES "public"."contas_pagar"("espaco_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contas_pagar_espaco_vencimento_idx" ON "contas_pagar" USING btree ("espaco_id","vencimento","id");--> statement-breakpoint
CREATE INDEX "contas_pagar_espaco_pessoa_idx" ON "contas_pagar" USING btree ("espaco_id","favorecido_pessoa_id");