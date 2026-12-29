-- People who enter with an invitation and a PIN, and the devices where they work.
alter table members
  alter column email drop not null,
  alter column google_sub drop not null,
  add column pin_hash text check (pin_hash ~ '^[0-9a-f]{64}$'),
  -- Wrong tries since the last right PIN, and the time until which no PIN is checked.
  add column pin_failures integer not null default 0,
  add column pin_locked_until timestamptz,
  -- Goes up when their access changes. An entry checked against an older number is refused.
  add column access_version integer not null default 0,
  -- A removed person keeps the row, so what they did keeps their name.
  add column removed_at timestamptz,
  drop constraint members_role_check,
  add constraint members_role_check check (role in ('owner', 'manager', 'cashier'));

-- The stores of a manager or a cashier. An owner has every store and no rows here.
create table member_stores (
  member_id text not null references members (id) on delete cascade,
  store_id text not null references stores (id),
  primary key (member_id, store_id)
);

-- Deleted once cancelled or replaced.
create table member_invitations (
  id text primary key,
  account_id text not null references accounts (id),
  -- The person it creates, or an existing one who lost their PIN.
  member_id text not null unique,
  role text not null check (role in ('manager', 'cashier')),
  name text not null,
  store_ids jsonb not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  -- It works once. The same PIN can repeat it for a moment, in case the answer never arrived.
  accepted_at timestamptz
);

create index member_invitations_account_id_idx on member_invitations (account_id);

alter table member_sessions
  add column method text not null default 'google' check (method in ('google', 'invitation', 'pin'));

create table devices (
  id text primary key,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp()
);

-- Who has already entered on a device: only they can use their PIN there.
create table device_members (
  device_id text not null references devices (id) on delete cascade,
  member_id text not null references members (id) on delete cascade,
  primary key (device_id, member_id)
);

create index device_members_member_id_idx on device_members (member_id);
