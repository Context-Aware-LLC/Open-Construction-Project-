// The export bundle: one documented, versioned format for full exports, moves
// between servers (own server <-> hosted), and restores.
//
//   <bundle>/
//     manifest.json          what this is, what it holds, and checksums
//     data/<table>.jsonl     one JSON row per line, every column as stored
//     files/<storage path>   receipt images, job photos, logos
//
// Record ids are UUIDs and are kept as-is, so every reference inside the
// bundle still resolves after a restore. On restore every row is moved to the
// target company, every person in it becomes the target owner, and file paths
// are re-rooted under the target company's folder.

export const BUNDLE_FORMAT = 'open-construction-export';
export const BUNDLE_FORMAT_VERSION = 1;

// In reference order: a table only points at tables before it.
export const BUNDLE_TABLES = [
  'work_categories',
  'company_settings',
  'customers',
  'jobs',
  'job_tasks',
  'appointments',
  'invoices',
  'work_reports',
  'punches',
  'breaks',
  'work_marks',
  'expenses',
  'invoice_lines',
  'work_report_lines',
  'attachments',
  'attention_items',
] as const;

export type BundleTable = (typeof BUNDLE_TABLES)[number];

// Kept in the bundle as history, never restored: event ids are server-wide and
// would collide on a shared server.
export const HISTORY_TABLES = ['audit_events'] as const;

// Company settings carried over on restore (identity and counters are not).
export const COMPANY_SETTINGS = [
  'name',
  'currency',
  'time_zone',
  'default_hourly_rate',
  'tax_label',
  'tax_rate',
  'payment_terms_days',
  'invoice_notes',
  'payment_methods',
  'phone',
  'email',
  'address',
  'license_number',
  'invoice_sequence',
] as const;

export interface FileEntry {
  // Storage path inside the company-files bucket, starting with the company id.
  path: string;
  bytes: number;
  sha256: string;
}

export interface TableEntry {
  file: string;
  count: number;
  sha256: string;
}

export interface Manifest {
  format: typeof BUNDLE_FORMAT;
  formatVersion: number;
  // The newest database migration on the server that wrote it.
  schemaVersion: string;
  exportedAt: string;
  company: { id: string; settings: Record<string, unknown> };
  tables: Record<string, TableEntry>;
  files: FileEntry[];
  // What a restore must reproduce exactly (see company_summary in the database).
  summary: unknown;
}

// Every foreign reference a bundle row can carry, for checking a bundle is
// whole before anything is written.
export const REFERENCES: { table: BundleTable; column: string; target: BundleTable }[] = [
  { table: 'jobs', column: 'customer_id', target: 'customers' },
  { table: 'job_tasks', column: 'job_id', target: 'jobs' },
  { table: 'job_tasks', column: 'category_id', target: 'work_categories' },
  { table: 'appointments', column: 'customer_id', target: 'customers' },
  { table: 'appointments', column: 'job_id', target: 'jobs' },
  { table: 'invoices', column: 'job_id', target: 'jobs' },
  { table: 'punches', column: 'job_id', target: 'jobs' },
  { table: 'punches', column: 'invoice_id', target: 'invoices' },
  { table: 'punches', column: 'report_id', target: 'work_reports' },
  { table: 'breaks', column: 'punch_id', target: 'punches' },
  { table: 'work_marks', column: 'punch_id', target: 'punches' },
  { table: 'work_marks', column: 'job_id', target: 'jobs' },
  { table: 'work_marks', column: 'task_id', target: 'job_tasks' },
  { table: 'work_marks', column: 'category_id', target: 'work_categories' },
  { table: 'expenses', column: 'job_id', target: 'jobs' },
  { table: 'expenses', column: 'invoice_id', target: 'invoices' },
  { table: 'expenses', column: 'report_id', target: 'work_reports' },
  { table: 'invoice_lines', column: 'invoice_id', target: 'invoices' },
  { table: 'invoice_lines', column: 'punch_id', target: 'punches' },
  { table: 'invoice_lines', column: 'expense_id', target: 'expenses' },
  { table: 'work_report_lines', column: 'report_id', target: 'work_reports' },
  { table: 'work_report_lines', column: 'job_id', target: 'jobs' },
  { table: 'work_report_lines', column: 'punch_id', target: 'punches' },
  { table: 'work_report_lines', column: 'expense_id', target: 'expenses' },
  { table: 'attachments', column: 'job_id', target: 'jobs' },
  { table: 'attachments', column: 'expense_id', target: 'expenses' },
];
