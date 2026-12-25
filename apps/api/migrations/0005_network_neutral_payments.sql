-- Sessions and payments stop assuming Stellar. Everything stored so far is on Stellar testnet.

-- What a session is paid with on each network: a memo on Stellar, an address or a reference key elsewhere.
create table session_references (
  session_id text not null references checkout_sessions (id),
  -- CAIP-2 network ID.
  network text not null,
  type text not null,
  value text not null,
  primary key (session_id, network),
  -- Two sessions never share a reference. A collision fails the insert and is retried.
  constraint session_references_value_key unique (network, type, value)
);

insert into session_references (session_id, network, type, value)
select id, 'stellar:testnet', 'memo_id', memo::text from checkout_sessions;

alter table checkout_sessions drop column memo;

alter table payments rename column horizon_operation_id to operation_id;
alter table payments rename column ledger_closed_at to settled_at;
alter table payments rename column memo_type to reference_type;
alter table payments rename column memo to reference_value;
alter table payments add column network text;
-- On-chain identity of the asset: CODE:ISSUER or "native" on Stellar, a contract address or mint elsewhere.
alter table payments add column asset text;

alter table payments drop constraint payments_horizon_operation_id_key;
alter table payments drop constraint payments_memo_type_check;
alter table payments drop constraint payments_unallocated_reason_check;

update payments set
  network = 'stellar:testnet',
  asset = case when asset_code is null then 'native' else asset_code || ':' || asset_issuer end,
  reference_type = 'memo_' || reference_type,
  unallocated_reason = case unallocated_reason when 'unknown_memo' then 'unknown_reference' else unallocated_reason end;

alter table payments alter column network set not null;
alter table payments alter column asset set not null;
alter table payments drop column asset_code;
alter table payments drop column asset_issuer;
-- An operation ID is only unique within its network.
alter table payments add constraint payments_network_operation_id_key unique (network, operation_id);
alter table payments add constraint payments_reference_check check ((reference_type is null) = (reference_value is null));
alter table payments add constraint payments_unallocated_reason_check
  check (unallocated_reason in ('unknown_reference', 'dust', 'wrong_asset'));
