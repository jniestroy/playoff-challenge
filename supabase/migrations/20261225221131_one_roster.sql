-- One eight-player roster from any team, instead of one set per conference.
-- This fails, and changes nothing, if anyone has already made picks.
delete from public.slots where true;
insert into public.slots (slot, position, sort) values
  ('QB', 'QB', 1), ('RB1', 'RB', 2), ('RB2', 'RB', 3), ('WR1', 'WR', 4),
  ('WR2', 'WR', 5), ('TE', 'TE', 6), ('K', 'K', 7), ('DEF', 'DEF', 8);
