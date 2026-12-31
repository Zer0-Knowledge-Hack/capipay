-- What the store sells and where it is, in its own words. Its buyers read it in the public shop.
alter table stores add column description text not null default '' check (length(description) <= 200);
