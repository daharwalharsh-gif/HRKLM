-- Half day by punch time: a punch-in or punch-out inside the shift's window makes the day a half day.
alter table public.shifts add column if not exists half_day_in_from  time;
alter table public.shifts add column if not exists half_day_in_to    time;
alter table public.shifts add column if not exists half_day_out_from time;
alter table public.shifts add column if not exists half_day_out_to   time;
