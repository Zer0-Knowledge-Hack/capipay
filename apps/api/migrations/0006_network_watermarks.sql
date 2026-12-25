-- How far each network has been read: every payment settled there at or before `watermark` is already recorded.
-- A session expires only when every network it can be paid on has been read past its expiry.
create table network_watermarks (
  network text primary key,
  watermark timestamptz not null
);
