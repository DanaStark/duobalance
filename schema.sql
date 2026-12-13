-- First-time setup for an empty Supabase project.
begin;

create schema duobalance_private;
revoke all on schema duobalance_private from public, anon, authenticated;
grant usage on schema duobalance_private to authenticated;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null,
  pair_id uuid,
  invite_code text unique default replace(gen_random_uuid()::text, '-', '')
);

create table public.tasks (
  id uuid primary key,
  author uuid not null references public.profiles,
  pair_id uuid,
  title text not null check (length(btrim(title)) > 0),
  description text,
  space text not null check (space in ('private', 'shared')),
  assignees uuid[] not null,
  due date not null,
  time text not null default '' check (time = '' or time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  priority integer not null check (priority between 1 and 3),
  points integer not null check (points between 1 and 3),
  category text not null,
  count boolean not null default false,
  status text not null default 'Новая'
    check (status in ('Новая', 'К выполнению', 'В процессе', 'Отложена', 'Выполнена')),
  completed uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table public.events (
  id uuid primary key,
  author uuid not null references public.profiles,
  pair_id uuid not null,
  title text not null check (length(btrim(title)) > 0),
  due date not null,
  time text,
  place text,
  description text,
  response text not null default 'Ожидает подтверждения'
    check (response in ('Ожидает подтверждения', 'Подтверждено', 'Отклонено'))
);

create function duobalance_private.new_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name)
  values (new.id, coalesce(nullif(btrim(new.raw_user_meta_data->>'name'), ''), 'Пользователь'));
  return new;
end;
$$;

create trigger new_profile after insert on auth.users
for each row execute function duobalance_private.new_profile();

insert into public.profiles (id, name)
select id, coalesce(nullif(btrim(raw_user_meta_data->>'name'), ''), 'Пользователь')
from auth.users;

create function duobalance_private.my_pair() returns uuid
language sql stable security definer set search_path = '' as $$
  select pair_id from public.profiles where id = (select auth.uid())
$$;

create function duobalance_private.valid_task(
  task_space text, task_pair uuid, task_assignees uuid[], counts_in_balance boolean
) returns boolean
language sql stable set search_path = '' as $$
  select case when task_space = 'private' then
    task_pair is null and task_assignees = array[auth.uid()] and not counts_in_balance
  else
    task_pair is not distinct from (select duobalance_private.my_pair())
    and array_ndims(task_assignees) = 1
    and cardinality(task_assignees) between 1 and 2
    and cardinality(task_assignees) = (select count(distinct person) from unnest(task_assignees) as person)
    and task_assignees <@ array(
      select id from public.profiles where id = auth.uid() or pair_id = task_pair
    )
  end
$$;

create function duobalance_private.update_assignees() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not (old.assignees <@ new.assignees and new.assignees <@ old.assignees) then
    new.completed := array(select person from unnest(old.completed) as person where person = any(new.assignees));
    if cardinality(new.completed) = cardinality(new.assignees) then
      new.status := 'Выполнена';
      new.completed_at := coalesce(old.completed_at, now());
    elsif cardinality(new.completed) > 0 then
      new.status := 'В процессе';
      new.completed_at := null;
    else
      new.status := 'Новая';
      new.completed_at := null;
    end if;
  end if;
  return new;
end;
$$;

create trigger update_task_assignees before update of assignees on public.tasks
for each row execute function duobalance_private.update_assignees();

create function public.join_pair(invite text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  partner uuid;
  new_pair uuid := gen_random_uuid();
begin
  if caller is null then raise exception 'Войдите в аккаунт'; end if;
  perform pg_advisory_xact_lock(123456);
  if not exists (select 1 from public.profiles where id = caller) then
    raise exception 'Профиль не найден';
  end if;
  if duobalance_private.my_pair() is not null then raise exception 'Партнёр уже подключён'; end if;
  select id into partner from public.profiles
  where invite_code = lower(btrim(invite)) and pair_id is null and id <> caller;
  if partner is null then raise exception 'Проверьте код приглашения'; end if;

  update public.profiles set pair_id = new_pair, invite_code = null where id in (partner, caller);
  update public.tasks set pair_id = new_pair where author in (partner, caller) and space = 'shared';
end;
$$;

create function public.rename_profile(display_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if nullif(btrim(display_name), '') is null or length(btrim(display_name)) > 80 then
    raise exception 'Введите имя длиной от 1 до 80 символов';
  end if;
  update public.profiles set name = btrim(display_name) where id = auth.uid();
  if not found then raise exception 'Профиль не найден'; end if;
end;
$$;

create function public.move_task(task_id uuid, next_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  task public.tasks;
  confirmations uuid[];
  next_task_status text := next_status;
begin
  if caller is null or next_status is null or next_status not in
    ('Новая', 'К выполнению', 'В процессе', 'Отложена', 'Выполнена') then
    raise exception 'Недопустимый статус задачи';
  end if;

  select * into task from public.tasks where id = task_id for update;
  if not found or not (caller = any(task.assignees) and
    (task.author = caller or (task.space = 'shared' and coalesce(task.pair_id = duobalance_private.my_pair(), false)))) then
    raise exception 'Нет доступа к задаче';
  end if;

  confirmations := array_remove(task.completed, caller);
  if next_status = 'Выполнена' then
    confirmations := array_append(confirmations, caller);
    if cardinality(confirmations) < cardinality(task.assignees) then
      next_task_status := 'В процессе';
    end if;
  end if;

  update public.tasks
  set completed = confirmations,
      status = next_task_status,
      completed_at = case when next_task_status = 'Выполнена' then coalesce(task.completed_at, now()) end
  where id = task_id;
end;
$$;

create function public.respond_event(event_id uuid, answer text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if answer is null or answer not in ('Подтверждено', 'Отклонено') then
    raise exception 'Недопустимый ответ';
  end if;
  update public.events set response = answer
  where id = event_id and pair_id = duobalance_private.my_pair() and author <> auth.uid();
  if not found then raise exception 'Нет доступа к событию'; end if;
end;
$$;

alter table public.profiles enable row level security;
alter table public.tasks enable row level security;
alter table public.events enable row level security;

revoke all on public.profiles, public.tasks, public.events from public, anon, authenticated;
grant select on public.profiles, public.tasks, public.events to authenticated;
grant insert (id, author, pair_id, title, description, space, assignees, due, time, priority, points, category, count)
  on public.tasks to authenticated;
grant update (pair_id, title, description, space, assignees, due, time, priority, points, category, count)
  on public.tasks to authenticated;
grant delete on public.tasks to authenticated;
grant insert (id, author, pair_id, title, due, time, place, description)
  on public.events to authenticated;

create policy profile_read on public.profiles for select to authenticated
using (id = (select auth.uid()) or pair_id = (select duobalance_private.my_pair()));

create policy task_read on public.tasks for select to authenticated
using (author = (select auth.uid()) or (space = 'shared' and pair_id = (select duobalance_private.my_pair())));

create policy task_insert on public.tasks for insert to authenticated
with check (author = (select auth.uid()) and duobalance_private.valid_task(space, pair_id, assignees, count));

create policy task_update on public.tasks for update to authenticated
using (author = (select auth.uid()))
with check (author = (select auth.uid()) and duobalance_private.valid_task(space, pair_id, assignees, count));

create policy task_delete on public.tasks for delete to authenticated
using (author = (select auth.uid()));

create policy event_read on public.events for select to authenticated
using (pair_id = (select duobalance_private.my_pair()));

create policy event_insert on public.events for insert to authenticated
with check (author = (select auth.uid()) and pair_id = (select duobalance_private.my_pair()));

revoke all on all functions in schema duobalance_private from public, anon, authenticated;
grant execute on function duobalance_private.my_pair(),
  duobalance_private.valid_task(text, uuid, uuid[], boolean) to authenticated;

revoke all on function public.join_pair(text), public.rename_profile(text),
  public.move_task(uuid, text), public.respond_event(uuid, text) from public, anon, authenticated;
grant execute on function public.join_pair(text), public.rename_profile(text),
  public.move_task(uuid, text), public.respond_event(uuid, text) to authenticated;

commit;
