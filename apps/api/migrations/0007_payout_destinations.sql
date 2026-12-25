-- Where a merchant is paid out, one destination per network. Everything stored so far is on Stellar testnet.
create table payout_destinations (
  account_id text not null references accounts (id),
  -- CAIP-2 network ID.
  network text not null,
  address text not null,
  -- Only for networks with memos, such as an exchange deposit on Stellar.
  memo_type text check (memo_type in ('id', 'text')),
  memo text,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (account_id, network),
  check ((memo_type is null) = (memo is null))
);

insert into payout_destinations (account_id, network, address, memo_type, memo)
select id, 'stellar:testnet', payout_address, payout_memo_type, payout_memo from accounts where payout_address is not null;

alter table accounts drop column payout_address, drop column payout_memo_type, drop column payout_memo;
