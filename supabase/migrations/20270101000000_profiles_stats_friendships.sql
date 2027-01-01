-- Mahjong Dojo: profiles, stats and friendships (task 1).
--
-- Model
--   profiles     one row per auth user; public fields only (no email)
--   stats        the ten STAT_KEYS, one row per profile
--   friendships  one canonical row per pair (user_a < user_b), with the
--                requester recorded and a status of pending/accepted/declined
--
-- Security
--   RLS on every table. profiles and stats are public read, own-row write.
--   friendships are visible and writable only to the two players involved.
--   player_id is an 8-char code from A-Z/0-9 minus confusables (I, L, O, 0, 1),
--   generated at signup and immutable. emblem_seed is derived from player_id.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- 8-char player ID, 31-symbol alphabet (no I, L, O, 0, 1), unique in profiles.
create or replace function public.generate_player_id()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  candidate text;
begin
  loop
    candidate := '';
    for i in 1..8 loop
      candidate := candidate || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.profiles where player_id = candidate);
  end loop;
  return candidate;
end;
$$;

-- Deterministic seed used to pick the emblem glyph + suit colour.
create or replace function public.emblem_seed_for(code text)
returns integer
language sql
immutable
strict
set search_path = ''
as $$
  select hashtext(code) & 2147483647;
$$;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  player_id text not null unique default public.generate_player_id(),
  name text not null default 'Player'
    constraint profiles_name_length check (char_length(name) between 1 and 24),
  bio text not null default ''
    constraint profiles_bio_length check (char_length(bio) <= 160)
    constraint profiles_bio_lines check ((length(bio) - length(replace(bio, E'\n', ''))) <= 2),
  emblem_seed integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_player_id_format check (player_id ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$')
);

create or replace function public.profiles_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.player_id is null or new.player_id = '' then
      new.player_id := public.generate_player_id();
    end if;
    new.emblem_seed := public.emblem_seed_for(new.player_id);
    new.created_at := now();
    new.updated_at := now();
  elsif tg_op = 'UPDATE' then
    if new.id <> old.id
       or new.player_id <> old.player_id
       or new.emblem_seed <> old.emblem_seed then
      raise exception 'id, player_id and emblem_seed cannot be changed';
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create trigger profiles_guard
  before insert or update on public.profiles
  for each row execute function public.profiles_guard();

-- ---------------------------------------------------------------------------
-- stats (column names match the ten STAT_KEYS in index.html)
-- ---------------------------------------------------------------------------

create table public.stats (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  "handsPlayed" integer not null default 0 constraint stats_hands_played check ("handsPlayed" >= 0),
  "handsWon" integer not null default 0 constraint stats_hands_won check ("handsWon" >= 0),
  "selfDraws" integer not null default 0 constraint stats_self_draws check ("selfDraws" >= 0),
  "bestFan" integer not null default 0 constraint stats_best_fan check ("bestFan" >= 0),
  "drillTotal" integer not null default 0 constraint stats_drill_total check ("drillTotal" >= 0),
  "drillBest" integer not null default 0 constraint stats_drill_best check ("drillBest" >= 0),
  "quizTotal" integer not null default 0 constraint stats_quiz_total check ("quizTotal" >= 0),
  "quizCorrect" integer not null default 0 constraint stats_quiz_correct check ("quizCorrect" >= 0),
  "strategyTotal" integer not null default 0 constraint stats_strategy_total check ("strategyTotal" >= 0),
  "strategyBest" integer not null default 0 constraint stats_strategy_best check ("strategyBest" >= 0),
  updated_at timestamptz not null default now()
);

create or replace function public.stats_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.profile_id <> old.profile_id then
    raise exception 'profile_id cannot be changed';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger stats_guard
  before insert or update on public.stats
  for each row execute function public.stats_guard();

-- ---------------------------------------------------------------------------
-- friendships: mutual request/accept
-- ---------------------------------------------------------------------------

create table public.friendships (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references public.profiles (id) on delete cascade,
  user_b uuid not null references public.profiles (id) on delete cascade,
  requester uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending'
    constraint friendships_status check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint friendships_pair_order check (user_a < user_b),
  constraint friendships_requester_in_pair check (requester = user_a or requester = user_b),
  constraint friendships_pair_unique unique (user_a, user_b)
);

create index friendships_user_b_idx on public.friendships (user_b);

create or replace function public.friendships_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  restricted boolean := current_user in ('anon', 'authenticated');
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' then
      raise exception 'new friendships start as pending';
    end if;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;

  if new.id <> old.id
     or new.user_a <> old.user_a
     or new.user_b <> old.user_b
     or new.requester <> old.requester
     or new.created_at <> old.created_at then
    raise exception 'friendship participants and requester cannot be changed';
  end if;

  if new.status <> old.status and restricted then
    if old.status = 'pending' then
      if caller is null or caller = old.requester then
        raise exception 'only the recipient can accept or decline a request';
      end if;
      if new.status not in ('accepted', 'declined') then
        raise exception 'a pending request can only become accepted or declined';
      end if;
    elsif old.status = 'declined' then
      if caller is distinct from old.requester or new.status <> 'pending' then
        raise exception 'only the original requester can re-send a declined request';
      end if;
    elsif old.status = 'accepted' then
      raise exception 'an accepted friendship cannot change status';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create trigger friendships_guard
  before insert or update on public.friendships
  for each row execute function public.friendships_guard();

-- ---------------------------------------------------------------------------
-- New auth user -> profile + empty stats row
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  nm text;
begin
  nm := btrim(coalesce(new.raw_user_meta_data ->> 'name', ''));
  if nm = '' then
    nm := 'Player';
  end if;

  insert into public.profiles (id, name)
  values (new.id, left(nm, 24));

  insert into public.stats (profile_id)
  values (new.id);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Privileges (Supabase's default grants give anon/authenticated everything on
-- new public tables, so start from zero and grant the minimum)
-- ---------------------------------------------------------------------------

revoke all on public.profiles, public.stats, public.friendships from public, anon, authenticated;

grant select on public.profiles to anon, authenticated;
grant insert (id, name, bio) on public.profiles to authenticated;
grant update (name, bio) on public.profiles to authenticated;

grant select on public.stats to anon, authenticated;
grant insert (
  profile_id,
  "handsPlayed", "handsWon", "selfDraws", "bestFan",
  "drillTotal", "drillBest",
  "quizTotal", "quizCorrect",
  "strategyTotal", "strategyBest"
) on public.stats to authenticated;
grant update (
  "handsPlayed", "handsWon", "selfDraws", "bestFan",
  "drillTotal", "drillBest",
  "quizTotal", "quizCorrect",
  "strategyTotal", "strategyBest"
) on public.stats to authenticated;

grant select, delete on public.friendships to authenticated;
grant insert (user_a, user_b, requester, status) on public.friendships to authenticated;
grant update (status) on public.friendships to authenticated;

revoke all on function public.generate_player_id() from public, anon;
revoke all on function public.emblem_seed_for(text) from public, anon;
revoke all on function public.profiles_guard() from public, anon, authenticated;
revoke all on function public.stats_guard() from public, anon, authenticated;
revoke all on function public.friendships_guard() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;

grant execute on function public.generate_player_id() to authenticated;
grant execute on function public.emblem_seed_for(text) to authenticated;
grant execute on function public.handle_new_user() to supabase_auth_admin;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.stats enable row level security;
alter table public.friendships enable row level security;

-- profiles: public read, write your own row
create policy profiles_select_public
  on public.profiles for select
  to anon, authenticated
  using (true);

create policy profiles_insert_own
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

create policy profiles_update_own
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- stats: public read, write your own row
create policy stats_select_public
  on public.stats for select
  to anon, authenticated
  using (true);

create policy stats_insert_own
  on public.stats for insert
  to authenticated
  with check (auth.uid() = profile_id);

create policy stats_update_own
  on public.stats for update
  to authenticated
  using (auth.uid() = profile_id)
  with check (auth.uid() = profile_id);

-- friendships: only the two players see or touch the row
create policy friendships_select_party
  on public.friendships for select
  to authenticated
  using (auth.uid() = user_a or auth.uid() = user_b);

create policy friendships_insert_requester
  on public.friendships for insert
  to authenticated
  with check (
    auth.uid() = requester
    and (auth.uid() = user_a or auth.uid() = user_b)
    and status = 'pending'
  );

create policy friendships_update_party
  on public.friendships for update
  to authenticated
  using (auth.uid() = user_a or auth.uid() = user_b)
  with check (auth.uid() = user_a or auth.uid() = user_b);

create policy friendships_delete_party
  on public.friendships for delete
  to authenticated
  using (auth.uid() = user_a or auth.uid() = user_b);
