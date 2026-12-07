-- KREUU core schema: rooms, members, messages, decisions, action items.
-- Apply to a dedicated Supabase project (SQL editor or `supabase db push`).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 60),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- rooms
create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  purpose text not null default '' check (char_length(purpose) <= 500),
  invite_code text not null unique default encode(gen_random_bytes(6), 'hex'),
  -- Rolling AI memory: the latest summary KREUU wrote for this room.
  summary text not null default '',
  summary_updated_at timestamptz,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.room_members (
  room_id uuid not null references public.rooms (id) on delete cascade,
  -- References profiles (which cascade from auth.users) so PostgREST can embed names.
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);
create index room_members_user_idx on public.room_members (user_id);

-- Membership check used by every RLS policy. SECURITY DEFINER avoids
-- recursive policy evaluation on room_members.
create or replace function public.is_room_member(p_room uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.room_members
    where room_id = p_room and user_id = auth.uid()
  );
$$;

-- ---------------------------------------------------------------- messages
create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  -- null author_id + kind 'ai' = a message from KREUU.
  author_id uuid references public.profiles (id) on delete set null,
  kind text not null default 'user' check (kind in ('user', 'ai', 'system')),
  content text not null default '' check (char_length(content) <= 20000),
  -- 'streaming' while KREUU is still writing, 'done' after, 'error' on failure.
  status text not null default 'done' check (status in ('streaming', 'done', 'error')),
  -- For AI messages: which mode produced it (reply, summarize, brainstorm, decisions).
  ai_mode text,
  created_at timestamptz not null default now()
);
create index chat_messages_room_created_idx on public.chat_messages (room_id, created_at desc);

-- ---------------------------------------------------------------- decisions
create table public.decisions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  rationale text not null default '',
  status text not null default 'proposed' check (status in ('proposed', 'agreed', 'rejected', 'superseded')),
  source_message_id uuid references public.chat_messages (id) on delete set null,
  created_by_ai boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index decisions_room_idx on public.decisions (room_id, created_at desc);

create table public.action_items (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  description text not null check (char_length(description) between 1 and 500),
  owner_name text,
  due text,
  done boolean not null default false,
  decision_id uuid references public.decisions (id) on delete set null,
  created_by_ai boolean not null default false,
  created_at timestamptz not null default now()
);
create index action_items_room_idx on public.action_items (room_id, created_at desc);

-- ---------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.chat_messages enable row level security;
alter table public.decisions enable row level security;
alter table public.action_items enable row level security;

-- Profiles: readable by anyone signed in who shares a room; editable by self.
create policy "profiles: read co-members" on public.profiles for select to authenticated
  using (
    id = auth.uid() or exists (
      select 1 from public.room_members a
      join public.room_members b on a.room_id = b.room_id
      where a.user_id = auth.uid() and b.user_id = profiles.id
    )
  );
create policy "profiles: update self" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Rooms
create policy "rooms: members read" on public.rooms for select to authenticated
  using (public.is_room_member(id));
create policy "rooms: owner updates" on public.rooms for update to authenticated
  using (created_by = auth.uid()) with check (created_by = auth.uid());
create policy "rooms: owner deletes" on public.rooms for delete to authenticated
  using (created_by = auth.uid());
-- Inserts go through create_room() so the creator is added as owner atomically.

-- Members
create policy "members: read co-members" on public.room_members for select to authenticated
  using (public.is_room_member(room_id));
create policy "members: leave" on public.room_members for delete to authenticated
  using (user_id = auth.uid());

-- Messages: members read; members post as themselves (user kind only).
create policy "messages: members read" on public.chat_messages for select to authenticated
  using (public.is_room_member(room_id));
create policy "messages: members post" on public.chat_messages for insert to authenticated
  with check (
    public.is_room_member(room_id) and author_id = auth.uid()
    and kind = 'user' and status = 'done' and ai_mode is null
  );
create policy "messages: delete own" on public.chat_messages for delete to authenticated
  using (author_id = auth.uid());

-- Decisions & action items: any member can read and curate them.
create policy "decisions: members all" on public.decisions for all to authenticated
  using (public.is_room_member(room_id)) with check (public.is_room_member(room_id));
create policy "action_items: members all" on public.action_items for all to authenticated
  using (public.is_room_member(room_id)) with check (public.is_room_member(room_id));

-- ---------------------------------------------------------------- RPCs
create or replace function public.create_room(p_name text, p_purpose text default '')
returns public.rooms language plpgsql security definer set search_path = public as $$
declare r public.rooms;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.rooms (name, purpose, created_by)
  values (p_name, coalesce(p_purpose, ''), auth.uid())
  returning * into r;
  insert into public.room_members (room_id, user_id, role) values (r.id, auth.uid(), 'owner');
  insert into public.chat_messages (room_id, kind, content)
  values (r.id, 'system', 'Room created. Mention @kreuu to bring the AI into the conversation.');
  return r;
end $$;

create or replace function public.join_room(p_invite_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_room uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select id into v_room from public.rooms where invite_code = lower(trim(p_invite_code));
  if v_room is null then raise exception 'invalid invite code'; end if;
  insert into public.room_members (room_id, user_id) values (v_room, auth.uid())
  on conflict do nothing;
  return v_room;
end $$;

revoke all on function public.create_room(text, text) from public, anon;
revoke all on function public.join_room(text) from public, anon;
grant execute on function public.create_room(text, text) to authenticated;
grant execute on function public.join_room(text) to authenticated;

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger decisions_touch before update on public.decisions
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- Realtime
alter publication supabase_realtime add table public.chat_messages;
alter publication supabase_realtime add table public.decisions;
alter publication supabase_realtime add table public.action_items;
