-- For the merchant's list of payouts, newest first (#48).
create index payouts_account_idx on payouts (account_id, created_at desc, id desc);
