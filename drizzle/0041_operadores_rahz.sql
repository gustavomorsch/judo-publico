CREATE TABLE "privado"."operadores_rahz" (
	"usuario_id" uuid PRIMARY KEY NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "privado"."operadores_rahz" ADD CONSTRAINT "operadores_rahz_usuario_id_user_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "auth"."user"("id") ON DELETE restrict ON UPDATE no action;