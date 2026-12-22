-- Destructive migration: renames the existing column without an
-- expand-contract (no dual-write, no rollback window).
ALTER TABLE customers RENAME COLUMN customer_status TO account_status;
