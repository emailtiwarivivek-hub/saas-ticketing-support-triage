-- One total for everyone, so it has no organisation and no row-level security.
grant select, insert, update on control.total_spend to support_app;
--> statement-breakpoint
grant select on control.total_spend to support_system;
