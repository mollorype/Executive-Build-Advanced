-- Keep station names and references available to the movement and profit history.
ALTER TABLE public.pipa_stations
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;
