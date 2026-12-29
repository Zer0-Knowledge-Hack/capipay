-- The people of an account, and where they are signed in.
create table members (
  id text primary key,
  account_id text not null references accounts (id),
  role text not null check (role in ('owner')),
  name text not null,
  email text not null,
  -- Google's own ID of the person. The email can change, or move to somebody else.
  google_sub text not null unique,
  created_at timestamptz not null default clock_timestamp()
);

create index members_account_id_idx on members (account_id);

create table member_sessions (
  -- SHA-256 of the token in the cookie: this table alone lets nobody in.
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  member_id text not null references members (id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null
);

create index member_sessions_member_id_idx on member_sessions (member_id);
