-- Safe expand step: add the new column as nullable first.
-- The destructive rename (migrations/002_replace_customer_status.sql on
-- the feat branch) must never ship before this expand step exists.
ALTER TABLE customers ADD COLUMN account_status VARCHAR(32);
