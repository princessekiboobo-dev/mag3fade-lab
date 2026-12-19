-- Mag3Lab Realtime Authorization and private backtest report storage.

-- ---------------------------------------------------------------------------
-- Realtime Broadcast: private account-scoped topics only.
-- Topic format: account:<account uuid>. Only the owner may receive messages.
-- Clients never send on these channels; Edge Functions broadcast with the
-- service role.
-- ---------------------------------------------------------------------------

alter table realtime.messages enable row level security;

drop policy if exists mag3lab_receive_account_broadcasts on realtime.messages;
create policy mag3lab_receive_account_broadcasts
  on realtime.messages
  for select
  to authenticated
  using (
    extension = 'broadcast'
    and exists (
      select 1
      from public.accounts a
      where a.owner_id = (select auth.uid())
        and realtime.topic() = 'account:' || a.id::text
    )
  );

-- ---------------------------------------------------------------------------
-- Private Storage bucket for original backtest reports.
-- Objects live at <owner uuid>/<backtest uuid>/original.<ext>.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'backtests', 'backtests', false, 5242880,
  array['text/html', 'text/csv', 'text/plain', 'application/octet-stream']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists mag3lab_backtests_select_own on storage.objects;
create policy mag3lab_backtests_select_own
  on storage.objects for select to authenticated
  using (bucket_id = 'backtests' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists mag3lab_backtests_insert_own on storage.objects;
create policy mag3lab_backtests_insert_own
  on storage.objects for insert to authenticated
  with check (bucket_id = 'backtests' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists mag3lab_backtests_update_own on storage.objects;
create policy mag3lab_backtests_update_own
  on storage.objects for update to authenticated
  using (bucket_id = 'backtests' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'backtests' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists mag3lab_backtests_delete_own on storage.objects;
create policy mag3lab_backtests_delete_own
  on storage.objects for delete to authenticated
  using (bucket_id = 'backtests' and (storage.foldername(name))[1] = (select auth.uid())::text);
