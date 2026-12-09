-- Up Migration
-- D146: VAT invoices for customers (answers Q8). Prices stay final consumer prices including VAT; an invoice shows the
-- net amount and the VAT in it at one rate, MISK's details and VAT number, and the customer's invoice details.

-- The VAT rate in hundredths of a percent (1900 = 19%) and who issues the invoices. Invoices can be downloaded only
-- once the name, address and VAT number are set in Settings, Fees & payments.
ALTER TABLE settings
  ADD COLUMN vat_rate_bp integer NOT NULL DEFAULT 1900 CHECK (vat_rate_bp BETWEEN 0 AND 2700),
  ADD COLUMN invoice_issuer_name text CHECK (char_length(invoice_issuer_name) BETWEEN 1 AND 120),
  ADD COLUMN invoice_issuer_address text CHECK (char_length(invoice_issuer_address) BETWEEN 1 AND 300),
  ADD COLUMN vat_number text CHECK (vat_number ~ '^[A-Z]{2}[A-Z0-9 .-]{2,18}$');

-- What a customer wants on their invoices, such as a company name and address and its VAT ID. Empty means the
-- customer's own name and the booking's address.
ALTER TABLE users
  ADD COLUMN billing_name text CHECK (char_length(billing_name) BETWEEN 1 AND 120),
  ADD COLUMN billing_address text CHECK (char_length(billing_address) BETWEEN 1 AND 300),
  ADD COLUMN billing_vat_id text CHECK (billing_vat_id ~ '^[A-Z]{2}[A-Z0-9 .-]{2,18}$');

-- An issued invoice never changes: its content is kept as it was printed. A refund after it is a credit note that
-- refers to it. Both share one number sequence, so every number is used once.
CREATE SEQUENCE invoice_number_seq;
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings (id),
  kind text NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
  number bigint NOT NULL UNIQUE DEFAULT nextval('invoice_number_seq'),
  credits uuid REFERENCES invoices (id),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  issued_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id, kind),
  CHECK ((kind = 'credit_note') = (credits IS NOT NULL))
);
ALTER SEQUENCE invoice_number_seq OWNED BY invoices.number;

-- Down Migration
DROP TABLE invoices;
ALTER TABLE users DROP COLUMN billing_vat_id, DROP COLUMN billing_address, DROP COLUMN billing_name;
ALTER TABLE settings DROP COLUMN vat_number, DROP COLUMN invoice_issuer_address, DROP COLUMN invoice_issuer_name, DROP COLUMN vat_rate_bp;
