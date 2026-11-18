ALTER TABLE markets ADD COLUMN IF NOT EXISTS tag TEXT;
CREATE INDEX IF NOT EXISTS markets_tag ON markets (tag, close_time);
