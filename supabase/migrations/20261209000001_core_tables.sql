-- Core tables. Every business record belongs to a company (company_id), and
-- every reference between business records is a composite foreign key on
-- (company_id, id), so a row can never point at another company's data even if
-- someone learns its id. A self-hosted install holds one company; the hosted
-- plan runs the same schema with many.
--
-- Rules that must never break (who can see what, the billing lock) live in the
-- database: RLS and triggers in the following migrations. Hours and money math
-- lives in packages/domain, the one TypeScript copy every client shares.

create schema if not exists private;
revoke all on schema private from public;

-- Columns every company-scoped table carries.
-- created_by defaults to the signed-in user; updated_at is kept by a trigger.

create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  -- IANA zone. "Today", "same day" and appointment dates are read in it.
  time_zone text not null default 'UTC' check (length(time_zone) between 1 and 64),
  default_hourly_rate numeric(12, 2) check (default_hourly_rate >= 0),
  tax_label text check (length(tax_label) <= 40),
  tax_rate numeric(7, 4) check (tax_rate between 0 and 100),
  payment_terms_days int check (payment_terms_days between 0 and 365),
  invoice_notes text check (length(invoice_notes) <= 2000),
  payment_methods text[] not null default '{}' check (cardinality(payment_methods) <= 10),
  phone text check (length(phone) <= 40),
  email text check (length(email) <= 200),
  address text check (length(address) <= 500),
  license_number text check (length(license_number) <= 100),
  -- Last invoice number claimed. Only issuing an invoice claims one.
  invoice_sequence int not null default 0 check (invoice_sequence >= 0),
  -- Bumped whenever the attention list changes, so an agent's heartbeat check
  -- is one tiny read when nothing is new.
  attention_revision bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memberships (
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'employee')),
  display_name text check (length(display_name) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
create index memberships_user_idx on public.memberships (user_id);

-- One row per outside agent the owner has connected, keyed by the OAuth
-- client it signs in through. The level here, not anything in the token, is
-- what the database enforces, so lowering or revoking it takes effect on the
-- agent's very next request. No level is a default: the owner picks one on the
-- connect screen.
create table public.agent_connections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null check (length(client_id) between 1 and 200),
  client_name text check (length(client_name) <= 200),
  level text not null check (level in ('look', 'paperwork', 'money')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_seen_at timestamptz,
  unique (company_id, user_id, client_id),
  unique (company_id, id)
);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  phone text check (length(phone) <= 40),
  email text check (length(email) <= 200),
  address text check (length(address) <= 500),
  notes text check (length(notes) <= 5000),
  language text check (language in ('en', 'es')),
  hourly_rate numeric(12, 2) check (hourly_rate >= 0),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id)
);
create index customers_company_name_idx on public.customers (company_id, lower(name));

create table public.work_categories (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  label text not null check (length(label) between 1 and 100),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id)
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  customer_id uuid,
  name text not null check (length(name) between 1 and 200),
  address text not null default '' check (length(address) <= 500),
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  geofence_radius int not null default 150 check (geofence_radius between 25 and 5000),
  status text not null default 'active' check (status in ('active', 'archived')),
  -- The bucket a clock-in with no job lands in.
  system boolean not null default false,
  auto_clock_in boolean not null default true,
  auto_clock_out boolean not null default true,
  hourly_rate numeric(12, 2) check (hourly_rate >= 0),
  color text check (color ~ '^#[0-9a-fA-F]{6}$'),
  document_language text check (document_language in ('en', 'es')),
  archived_at timestamptz,
  -- Hidden from lists; its punches, expenses and invoices keep pointing at it.
  removed_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, customer_id) references public.customers (company_id, id),
  check ((lat is null) = (lng is null))
);
create index jobs_company_status_idx on public.jobs (company_id, status);
create index jobs_customer_idx on public.jobs (company_id, customer_id);

create table public.job_tasks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  job_id uuid not null,
  text text not null check (length(text) between 1 and 500),
  done boolean not null default false,
  category_id uuid,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete cascade,
  foreign key (company_id, category_id) references public.work_categories (company_id, id)
);
create index job_tasks_job_idx on public.job_tasks (company_id, job_id, position);

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  customer_id uuid not null,
  job_id uuid,
  -- A local calendar date in the company's time zone, never an instant.
  date date not null,
  half text not null check (half in ('morning', 'afternoon')),
  -- Optional exact local start and end; `half` is the half `time` falls in.
  time time,
  end_time time,
  kind text not null default 'work' check (kind in ('walkthrough', 'work', 'other')),
  customer_home boolean,
  notes text check (length(notes) <= 5000),
  -- Tasks planned for this visit: a snapshot of {id, text, done, categoryId}.
  tasks jsonb not null default '[]' check (jsonb_typeof(tasks) = 'array' and jsonb_array_length(tasks) <= 100),
  status text not null default 'booked' check (status in ('booked', 'cancelled')),
  source text not null default 'app' check (source in ('app', 'web', 'agent', 'import')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, customer_id) references public.customers (company_id, id),
  foreign key (company_id, job_id) references public.jobs (company_id, id),
  check (end_time is null or (time is not null and end_time > time))
);
create index appointments_company_date_idx on public.appointments (company_id, date);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  job_id uuid not null,
  -- draft -> sent (issued: numbered, locked) -> paid; sent -> void.
  status text not null default 'draft' check (status in ('draft', 'sent', 'paid', 'void')),
  number int check (number > 0),
  subtotal numeric(14, 2) not null default 0 check (subtotal >= 0),
  tax_label text check (length(tax_label) <= 40),
  tax_rate numeric(7, 4) check (tax_rate between 0 and 100),
  tax_amount numeric(14, 2) not null default 0 check (tax_amount >= 0),
  total numeric(14, 2) not null default 0 check (total >= 0),
  due_date date,
  notes text check (length(notes) <= 2000),
  show_payment_methods boolean not null default false,
  photo_paths text[] not null default '{}' check (cardinality(photo_paths) <= 30),
  issued_at timestamptz,
  paid_at timestamptz,
  voided_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  unique (company_id, number),
  foreign key (company_id, job_id) references public.jobs (company_id, id),
  check ((status = 'draft') = (number is null) or status = 'void'),
  check (status = 'draft' or issued_at is not null)
);
create index invoices_company_status_idx on public.invoices (company_id, status, created_at desc);

-- A work report covers every job in a period: what an employee hands a boss,
-- or a solo trade uses to collate a month of cash work without an invoice each.
create table public.work_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'issued', 'paid', 'void')),
  period_start timestamptz,
  period_end timestamptz,
  subtotal numeric(14, 2) not null default 0 check (subtotal >= 0),
  tax_label text check (length(tax_label) <= 40),
  tax_rate numeric(7, 4) check (tax_rate between 0 and 100),
  tax_amount numeric(14, 2) not null default 0 check (tax_amount >= 0),
  total numeric(14, 2) not null default 0 check (total >= 0),
  total_hours numeric(10, 2) not null default 0 check (total_hours >= 0),
  notes text check (length(notes) <= 2000),
  issued_at timestamptz,
  paid_at timestamptz,
  voided_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  check (status = 'draft' or issued_at is not null)
);

create table public.punches (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  job_id uuid not null,
  -- The worker. Defaults to whoever is signed in.
  user_id uuid not null default auth.uid() references auth.users (id),
  -- Device clock at the tap, never server time: offline clock-ins sync late.
  start_at timestamptz not null,
  end_at timestamptz,
  status text not null default 'clocked-in' check (status in ('clocked-in', 'waiting', 'clocked-out')),
  source text not null default 'manual' check (source in ('auto', 'manual', 'agent', 'import')),
  waiting_reason text check (waiting_reason in ('sub-scheduled-by-client', 'sub-scheduled-by-us', 'materials', 'other')),
  waiting_billable boolean,
  notes text check (length(notes) <= 5000),
  billing_status text not null default 'unbilled' check (billing_status in ('unbilled', 'billed', 'paid')),
  invoice_id uuid,
  report_id uuid,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, job_id) references public.jobs (company_id, id),
  foreign key (company_id, invoice_id) references public.invoices (company_id, id) on delete set null (invoice_id),
  foreign key (company_id, report_id) references public.work_reports (company_id, id) on delete set null (report_id),
  check (end_at is null or end_at >= start_at),
  check (billing_status <> 'unbilled' or (invoice_id is null and report_id is null))
);
create index punches_job_idx on public.punches (company_id, job_id, start_at desc);
create index punches_open_idx on public.punches (company_id, user_id) where end_at is null;
create index punches_unbilled_idx on public.punches (company_id, billing_status);
create index punches_invoice_idx on public.punches (invoice_id) where invoice_id is not null;
create index punches_report_idx on public.punches (report_id) where report_id is not null;

create table public.breaks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  punch_id uuid not null,
  start_at timestamptz not null,
  end_at timestamptz,
  note text check (length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, punch_id) references public.punches (company_id, id) on delete cascade,
  check (end_at is null or end_at >= start_at)
);
create index breaks_punch_idx on public.breaks (company_id, punch_id, start_at);

-- "Working on this task from here" inside a punch. Deliberately outside the
-- billing lock: categories never move money, and fixing which task an invoiced
-- day went to must keep working.
create table public.work_marks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  punch_id uuid not null,
  job_id uuid not null,
  user_id uuid not null default auth.uid() references auth.users (id),
  at timestamptz not null,
  task_id uuid,
  category_id uuid,
  source text not null default 'app' check (source in ('voice', 'app', 'agent', 'import')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, punch_id) references public.punches (company_id, id) on delete cascade,
  foreign key (company_id, job_id) references public.jobs (company_id, id),
  foreign key (company_id, task_id) references public.job_tasks (company_id, id) on delete set null (task_id),
  foreign key (company_id, category_id) references public.work_categories (company_id, id)
);
create index work_marks_punch_idx on public.work_marks (company_id, punch_id, at);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  job_id uuid not null,
  user_id uuid not null default auth.uid() references auth.users (id),
  amount numeric(14, 2) not null check (amount > 0),
  merchant text check (length(merchant) <= 200),
  description text check (length(description) <= 2000),
  spent_at timestamptz not null,
  source text not null default 'manual' check (source in ('manual', 'trip', 'bank', 'receipt', 'agent', 'import')),
  -- Storage path of the receipt image in the company-files bucket.
  receipt_path text check (length(receipt_path) <= 500),
  billing_status text not null default 'unbilled' check (billing_status in ('unbilled', 'billed', 'paid')),
  invoice_id uuid,
  report_id uuid,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, job_id) references public.jobs (company_id, id),
  foreign key (company_id, invoice_id) references public.invoices (company_id, id) on delete set null (invoice_id),
  foreign key (company_id, report_id) references public.work_reports (company_id, id) on delete set null (report_id),
  check (billing_status <> 'unbilled' or (invoice_id is null and report_id is null))
);
create index expenses_job_idx on public.expenses (company_id, job_id, spent_at desc);
create index expenses_unbilled_idx on public.expenses (company_id, billing_status);
create index expenses_invoice_idx on public.expenses (invoice_id) where invoice_id is not null;
create index expenses_report_idx on public.expenses (report_id) where report_id is not null;

-- Line items are snapshots taken when added, so a sent document never changes
-- when the punch or expense behind it is edited later.
create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  invoice_id uuid not null,
  position int not null default 0,
  type text not null check (type in ('punch', 'expense', 'custom')),
  punch_id uuid,
  expense_id uuid,
  description text not null check (length(description) between 1 and 1000),
  service_date timestamptz,
  amount numeric(14, 2) not null,
  hours numeric(10, 2) check (hours >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, invoice_id) references public.invoices (company_id, id) on delete cascade,
  foreign key (company_id, punch_id) references public.punches (company_id, id) on delete set null (punch_id),
  foreign key (company_id, expense_id) references public.expenses (company_id, id) on delete set null (expense_id),
  check (type <> 'custom' or (punch_id is null and expense_id is null)),
  check (type <> 'punch' or expense_id is null),
  check (type <> 'expense' or punch_id is null)
);
create index invoice_lines_invoice_idx on public.invoice_lines (company_id, invoice_id, position);

create table public.work_report_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  report_id uuid not null,
  -- A report crosses jobs, so each line names its own.
  job_id uuid not null,
  position int not null default 0,
  type text not null check (type in ('punch', 'expense', 'custom')),
  punch_id uuid,
  expense_id uuid,
  description text not null check (length(description) between 1 and 1000),
  service_date timestamptz,
  amount numeric(14, 2) not null,
  hours numeric(10, 2) check (hours >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, report_id) references public.work_reports (company_id, id) on delete cascade,
  foreign key (company_id, job_id) references public.jobs (company_id, id),
  foreign key (company_id, punch_id) references public.punches (company_id, id) on delete set null (punch_id),
  foreign key (company_id, expense_id) references public.expenses (company_id, id) on delete set null (expense_id),
  check (type <> 'custom' or (punch_id is null and expense_id is null)),
  check (type <> 'punch' or expense_id is null),
  check (type <> 'expense' or punch_id is null)
);
create index work_report_lines_report_idx on public.work_report_lines (company_id, report_id, position);

-- Files in the company-files storage bucket: job photos and receipt images.
create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  kind text not null check (kind in ('job_photo', 'receipt', 'logo', 'other')),
  job_id uuid,
  expense_id uuid,
  storage_path text not null check (length(storage_path) between 1 and 500),
  content_type text check (length(content_type) <= 100),
  bytes bigint check (bytes >= 0),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  unique (company_id, storage_path),
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete cascade,
  foreign key (company_id, expense_id) references public.expenses (company_id, id) on delete cascade
);

-- Every change to a business record: who, through which agent connection, and
-- the row before and after. The "by agent" list and undo read this. Written
-- only by triggers; nobody can edit or delete history.
create table public.audit_events (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies (id) on delete cascade,
  at timestamptz not null default now(),
  actor_user_id uuid,
  connection_id uuid,
  client_id text,
  source text not null check (source in ('app', 'agent', 'import', 'system')),
  table_name text not null,
  record_id uuid,
  action text not null check (action in ('insert', 'update', 'delete')),
  before jsonb,
  after jsonb,
  -- Set when this change has been undone, pointing at the event that undid it.
  undone_by bigint references public.audit_events (id)
);
create index audit_events_company_idx on public.audit_events (company_id, at desc);
create index audit_events_connection_idx on public.audit_events (company_id, connection_id, at desc) where connection_id is not null;
create index audit_events_record_idx on public.audit_events (company_id, table_name, record_id);

-- Things Pocket Secretary thinks the owner should hear about. Pocket Secretary
-- decides what matters and when; the agent decides how to say it.
create table public.attention_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  kind text not null check (length(kind) between 1 and 60),
  subject_table text,
  subject_id uuid,
  priority text not null default 'normal' check (priority in ('urgent', 'normal')),
  title text not null check (length(title) between 1 and 300),
  body text check (length(body) <= 2000),
  -- The company's attention_revision when this item last changed.
  revision bigint not null default 0,
  due_at timestamptz,
  expires_at timestamptz,
  acknowledged_at timestamptz,
  acknowledged_by_connection uuid,
  resolved_at timestamptz,
  phone_notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id)
);
create index attention_open_idx on public.attention_items (company_id, revision) where resolved_at is null;

-- Phones that get the content-free "something needs you" push via the relay.
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  platform text not null default 'android' check (platform in ('android', 'ios', 'web')),
  label text check (length(label) <= 100),
  relay_device_id text check (length(relay_device_id) <= 200),
  relay_secret text check (length(relay_secret) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_ping_at timestamptz,
  unique (company_id, id)
);

-- One-time tokens the install's QR code carries so the phone can join.
create table public.pairing_tokens (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid default auth.uid(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid,
  created_at timestamptz not null default now()
);

-- Imports of an export bundle, staged and verified before anything goes live.
create table public.import_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  status text not null default 'staging' check (status in ('staging', 'verified', 'committed', 'failed')),
  format_version int not null,
  source text not null check (length(source) <= 100),
  counts jsonb not null default '{}',
  report jsonb not null default '{}',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
