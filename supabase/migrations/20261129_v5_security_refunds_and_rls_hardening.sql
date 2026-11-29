-- FerveC Gastronomia — V5 Hardening: Expiração de Sessão Única, Status refund_failed, RLS e Bloqueio de RPC Pública (Idempotente)

-- 1) Expiração explícita na tabela user_active_sessions
alter table if exists public.user_active_sessions
  add column if not exists expires_at timestamptz not null default (now() + interval '24 hours');

create index if not exists idx_user_active_sessions_expires_at
  on public.user_active_sessions (expires_at);

drop function if exists public.claim_active_session(text, text);

create or replace function public.claim_active_session(
  p_session_id text,
  p_device_hint text default null,
  p_expires_at timestamptz default null
)
returns table (user_id uuid, session_id text, updated_at timestamptz, expires_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean text := trim(coalesce(p_session_id, ''));
  v_expires timestamptz := coalesce(p_expires_at, now() + interval '24 hours');
begin
  if v_uid is null or length(v_clean) < 16 or length(v_clean) > 64 then
    raise exception 'Sessão inválida para vínculo.';
  end if;

  if v_expires <= now() then
    v_expires := now() + interval '24 hours';
  end if;

  insert into public.user_active_sessions (user_id, session_id, device_hint, created_at, updated_at, expires_at)
  values (v_uid, v_clean, left(coalesce(p_device_hint, ''), 120), now(), now(), v_expires)
  on conflict (user_id) do update
    set session_id = excluded.session_id,
        device_hint = excluded.device_hint,
        updated_at = now(),
        expires_at = excluded.expires_at;

  return query
    select s.user_id, s.session_id, s.updated_at, s.expires_at
    from public.user_active_sessions s
    where s.user_id = v_uid;
end;
$$;

create or replace function public.verify_active_session(p_session_id text)
returns table (active boolean, expired boolean, reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean text := trim(coalesce(p_session_id, ''));
  v_row public.user_active_sessions%rowtype;
begin
  if v_uid is null or length(v_clean) < 16 then
    return query select false, false, 'SESSION_REQUIRED';
    return;
  end if;

  select * into v_row
  from public.user_active_sessions s
  where s.user_id = v_uid;

  if not found then
    return query select false, false, 'SESSION_REQUIRED';
    return;
  end if;

  if v_row.expires_at <= now() then
    return query select false, true, 'SESSION_EXPIRED';
    return;
  end if;

  if v_row.session_id <> v_clean then
    return query select false, false, 'SESSION_REPLACED_OTHER_DEVICE';
    return;
  end if;

  return query select true, false, 'OK';
end;
$$;

-- 2) withdrawal_requests: suporte ao estado 'refund_failed' e carimbo updated_at
alter table if exists public.withdrawal_requests
  add column if not exists updated_at timestamptz not null default now();

do $$
declare
  v_conname text;
begin
  if to_regclass('public.withdrawal_requests') is not null then
    for v_conname in
      select conname
      from pg_constraint
      where conrelid = 'public.withdrawal_requests'::regclass
        and contype = 'c'
        and pg_get_constraintdef(oid) ilike '%status%'
    loop
      execute format('alter table public.withdrawal_requests drop constraint %I', v_conname);
    end loop;

    alter table public.withdrawal_requests
      add constraint withdrawal_requests_status_check
      check (status in ('requested', 'approved_refund_pending', 'refunded', 'refund_failed', 'rejected_out_of_window'));
  end if;
end $$;

-- 3) Bloqueio de RPC financeira crítica contra chamada direta de anon/authenticated
do $$
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'redeem_coupon_atomic'
  ) then
    revoke all on function public.redeem_coupon_atomic(text, uuid, text, uuid, integer) from public, anon, authenticated;
    grant execute on function public.redeem_coupon_atomic(text, uuid, text, uuid, integer) to service_role;
  end if;
end $$;

-- 4) RLS de certificates: restringe inserção direta por usuário comum apenas quando há prova oficial aprovada ou papel developer_admin
do $$
begin
  if to_regclass('public.certificates') is not null then
    drop policy if exists "certificates_insert_own" on public.certificates;
    create policy "certificates_insert_own"
      on public.certificates
      for insert
      to authenticated
      with check (
        auth.uid() = user_id
        and (
          (auth.jwt() -> 'app_metadata' ->> 'role') = 'developer_admin'
          or exists (
            select 1
            from public.assessment_attempts a
            where a.user_id = auth.uid()
              and a.course_id = course_id
              and a.attempt_type = 'exam'
              and a.passed = true
          )
        )
      );
  end if;
end $$;
