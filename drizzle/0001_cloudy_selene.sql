CREATE TABLE "sample_intents" (
	"id" integer PRIMARY KEY NOT NULL,
	"profile" jsonb NOT NULL,
	"text" text NOT NULL,
	"expect" jsonb NOT NULL
);
