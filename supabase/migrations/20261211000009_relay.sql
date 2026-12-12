-- The phone relay Pocket Secretary runs (relay/ in this repo). It only ever
-- hears from this server about phones that registered with it, and then only
-- "N items are waiting". To use another relay, or none, update or delete this
-- row; a later install keeps whatever is here.
insert into private.settings (key, value)
values ('relay_url', 'https://us-central1-pocket-secretary-9f37d.cloudfunctions.net/relay')
on conflict (key) do nothing;
