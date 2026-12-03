-- Up Migration
-- D132: paid waiting at a locked door (D94) keeps its minutes as a number, so each app writes the line in its own
-- language ("Wartezeit an der Tür (15 Min.)") instead of showing the English description it was stored with. Lines
-- from before take their minutes from that description, which was always "Waiting time at the door (N min)".
ALTER TABLE extra_requests
  ADD COLUMN waiting_minutes integer CHECK (waiting_minutes > 0),
  ADD CONSTRAINT extra_requests_waiting_minutes_kind CHECK (waiting_minutes IS NULL OR kind = 'waiting');

UPDATE extra_requests
SET waiting_minutes = (substring(description FROM '\((\d{1,4}) min\)'))::integer
WHERE kind = 'waiting' AND description ~ '\(\d{1,4} min\)' AND (substring(description FROM '\((\d{1,4}) min\)'))::integer > 0;

-- Down Migration
ALTER TABLE extra_requests DROP CONSTRAINT extra_requests_waiting_minutes_kind;
ALTER TABLE extra_requests DROP COLUMN waiting_minutes;
