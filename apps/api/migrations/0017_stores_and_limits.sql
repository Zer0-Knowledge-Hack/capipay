-- Every sale belongs to a store, so an account always has one to use when none is named.
alter table stores
  -- ISO 3166-1 alpha-2, checked by the domain.
  add column country text check (country ~ '^[A-Z]{2}$'),
  add column is_default boolean not null default false;

create unique index stores_default_idx on stores (account_id) where is_default;

create function create_default_store() returns trigger language plpgsql as $$
begin
  -- Same shape as the IDs that the API makes: 26 characters of base32.
  insert into stores (id, account_id, name, is_default)
  values ('store_' || left(translate(replace(gen_random_uuid()::text, '-', ''), '0189', 'ghij'), 26), new.id, new.name, true);
  return null;
end $$;

create trigger accounts_default_store after insert on accounts for each row execute function create_default_store();

insert into stores (id, account_id, name, is_default)
select 'store_' || left(translate(replace(gen_random_uuid()::text, '-', ''), '0189', 'ghij'), 26), id, name, true from accounts;

-- In the database, so a sale made by a Worker that does not know about it yet gets its store too.
-- Before the updates below, so no sale made meanwhile is left without one.
create function use_default_store() returns trigger language plpgsql as $$
begin
  if new.store_id is null then
    select id into new.store_id from stores where account_id = new.account_id and is_default;
  end if;
  return new;
end $$;

create trigger payment_links_default_store before insert on payment_links for each row execute function use_default_store();
create trigger checkout_sessions_default_store before insert on checkout_sessions for each row execute function use_default_store();

update payment_links l set store_id = s.id from stores s where l.store_id is null and s.account_id = l.account_id and s.is_default;
update checkout_sessions c set store_id = s.id from stores s where c.store_id is null and s.account_id = c.account_id and s.is_default;

alter table payment_links alter column store_id set not null;
alter table checkout_sessions
  alter column store_id set not null,
  -- The person who made the charge. Null for a payment link or an API key.
  add column created_by text references members (id);

-- What an account can collect in a calendar month (UTC), in 7-decimal units. Null: no limit.
alter table accounts add column monthly_limit bigint default 3000000000 check (monthly_limit >= 0);

create index payouts_account_created_at_idx on payouts (account_id, created_at);
