ALTER TABLE "finance_closing_snapshots" ADD COLUMN "closing_report" jsonb;--> statement-breakpoint
ALTER TABLE "cash_movements" ADD COLUMN "category" varchar(24);
