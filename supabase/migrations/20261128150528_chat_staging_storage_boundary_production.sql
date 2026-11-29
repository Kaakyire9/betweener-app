-- Production-only Chat staging boundary. This intentionally excludes the
-- profile-media trigger bundled with the older staging migration.
begin;

do $$
begin
  if exists (
    select 1
    from storage.buckets bucket
    where bucket.id = 'chat-attachment-staging-v1-2'
      and (
        bucket.name is distinct from 'chat-attachment-staging-v1-2'
        or bucket.public is distinct from false
        or bucket.file_size_limit is distinct from 94371840
      )
  ) then
    raise exception 'chat_attachment_staging_bucket_drift';
  end if;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit)
values (
  'chat-attachment-staging-v1-2',
  'chat-attachment-staging-v1-2',
  false,
  94371840
)
on conflict (id) do nothing;

drop policy if exists "v1.2 members stage own chat attachments" on storage.objects;
create policy "v1.2 members stage own chat attachments"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'chat-attachment-staging-v1-2'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists "v1.2 members read own staged chat attachments" on storage.objects;
create policy "v1.2 members read own staged chat attachments"
on storage.objects for select to authenticated
using (
  bucket_id = 'chat-attachment-staging-v1-2'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists "v1.2 members delete own staged chat attachments" on storage.objects;
create policy "v1.2 members delete own staged chat attachments"
on storage.objects for delete to authenticated
using (
  bucket_id = 'chat-attachment-staging-v1-2'
  and (storage.foldername(name))[1] = auth.uid()::text
);

-- No authenticated UPDATE policy: staged objects are immutable.
commit;
