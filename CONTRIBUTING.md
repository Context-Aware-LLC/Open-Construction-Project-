# Contributing

Thanks for helping. A few rules keep the books safe:

1. **Never-break rules go in the database.** Who can see what, permission
   levels and the billing lock are enforced by RLS and triggers in
   `supabase/migrations/`, never only in client code. Add a test in
   `tests/db/` that proves the database refuses the bad write.
2. **Math goes in `packages/domain`, once.** Hours, money, segments and
   totals have one implementation that every client imports. Don't reimplement
   them in a client.
3. **Migrations are append-only.** Never edit one that has shipped; add a new
   file.
4. **Everything stays editable** except what the billing lock protects.
   Passive capture makes mistakes, and the owner must be able to fix them.
5. **No customer data on our side.** Self-hosted installs must keep working
   without any service we run, except the optional, content-free phone
   notification relay.

Before opening a pull request:

```sh
pnpm typecheck && pnpm test && pnpm test:db
```

By contributing you agree your work is licensed under the AGPL-3.0.
