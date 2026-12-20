The December 9 design establishes a substantial change in direction: Pocket Secretary becomes agent-native business infrastructure, rather than primarily an Android scheduling app.

I agree with the proposed build order. The important distinction is that we're building a new product from proven Pocket Secretary logic, not attempting to replace its existing Firebase backend.

The strongest parts of the design are:
- Bring-your-own-agent: ChatGPT, Claude, Hermes, Omni, or other MCP-compatible agents become the daily interface.
- Self-hosted by default: Supabase Cloud or Docker, with customer data staying under the owner's control.
- Three operating surfaces: Agent during the day, Android companion for passive capture, web desk for evening review.
- Database-enforced protections: Agents cannot bypass tenant permissions or billing locks.
- One shared business-logic package: The agent, app, and web desk calculate hours and money consistently.
Supabase's current documentation supports the proposed OAuth 2.1 architecture, including dynamic client registration and authenticated MCP servers. 
Supabase Docs+1

Four things I'd tighten before building
1. Permissions need connection-level enforcement.

Don't rely exclusively on an OAuth claim that says "Run the money." Store each agent connection's authorized level in the database, check it on sensitive writes, and make revocation effective immediately. This avoids stale tokens retaining elevated privileges.



2. Migration must be transactional from the user's perspective.

Import into a staging state, verify record counts, relationships, financial totals and attachments, then switch the phone only after verification. Failed imports must leave Firebase untouched.



3. Reversible actions need a precise definition.

Record before-and-after values for every agent mutation. Ordinary edits can be reversed, but sending invoices, deleting records and marking payments need compensating actions, not naïve database rollback.



4. Validate both installation targets early.

Supabase Cloud and self-hosted Docker should run the same schema, functions and authorization behavior. In particular, test OAuth discovery, consent and token revocation in both environments before committing to the entire implementation.



Proposed implementation roadmap
Draft v1 · December 9, 2026 · For approval, not yet authorized for implementation
Development sequence
01

Foundation

Repository, schema, RLS, shared logic, export




02

Agent interface

MCP, OAuth, permissions, tools, attention system




03

Android companion

Server connection, offline queue, migration




04

Web desk

Review, editing, audit, invoicing




05

Release validation

Agent install, security tests, documentation




Pocket Secretary Agent-Native
Implementation Plan v1.0
Status: Proposed
Design source: DESIGN_agent-native-selfhosted_20261209.md
License: AGPL
Primary deployment: User-owned Supabase
Secondary deployment: Self-hosted Supabase via Docker
0. Scope and architectural rules
Build a new public, open-source Pocket Secretary backend with an MCP interface, Android companion and web desk.

The existing Play Store app and Firebase backend continue operating. Existing users are not forcibly migrated.

Core architectural requirements:
- Postgres is the source of truth.
- Every business record belongs to a company.
- Postgres enforces tenant isolation, authorization and immutable issued-document boundaries.
- Shared TypeScript implements business calculations.
- All agent actions are authorized, attributed and auditable.
- Self-hosted customer data never traverses Pocket Secretary-operated servers.
- Cloud-hosted and Docker installations use the same versioned data model.
- No paid-feature restrictions apply to self-hosted installations.
1. Foundation and repository
Goal: Produce a secure, deployable backend before introducing agent connectivity.
1.1 Repository and project structure
Create a public repository separate from the existing private application.

Proposed structure:
pocket-secretary-agent/
  apps/
    web/
  packages/
    domain/
    client/
    export/
  supabase/
    migrations/
    functions/
      api/
      mcp/
      attention/
  installer/
  docs/
  tests/
    integration/
    security/
    migration/
Preserve the private repository's history and secrets. Copy only reviewed, reusable source files.

Publish an AGPL license, architecture overview, contributor guide and security-reporting instructions.
1.2 Database schema
Design company-scoped tables for:
- Owners, companies and memberships
- Customers and jobs
- Appointments, tasks and work marks
- Punches, breaks and work segments
- Expenses, receipts and attachments
- Invoices, line items, payments and reports
- Agent connections, permissions and audit events
- Attention items, acknowledgments and devices
- Export/import operations and schema versions
Every tenant-owned record receives company_id, appropriate foreign keys, timestamps and ownership constraints.

Implement row-level security and automated cross-company isolation tests.
1.3 Billing integrity
Port the existing D18 billing-lock rules into Postgres constraints and triggers.

Enforce document status and protected line-item behavior inside database transactions.

Provide explicit, authorized operations for issuing, voiding and recording payment.

Test direct database writes, mobile writes and agent calls against the same rules.
1.4 Shared business logic
Extract and test:
- money.ts
- punchHours
- workSegments.ts
- receiptParser.ts
- Invoice numbering and line-item calculations
- Work-time and break calculations
Publish as one internal TypeScript workspace package compatible with Deno, browser and React Native builds.

Create golden test fixtures from existing Pocket Secretary behavior to detect calculation differences.
1.5 Versioned export bundle
Define a portable bundle containing structured records, metadata, schema version, checksums and attachments.

Use stable identifiers or explicit ID mappings. Preserve historical statuses, original dates, document numbers and relationships.

Provide import validation, dry-run, import reports and repeatable recovery procedures.
1.6 Automated installation
Provide a documented agent-executable installation process that:
1. Checks prerequisites and authorization.
2. Creates or configures the user's Supabase project.
3. Applies migrations and deploys functions.
4. Configures authentication and necessary secrets.
5. Creates the owner account.
6. Performs health, authorization and storage tests.
7. Produces the MCP connection URL and phone pairing instructions.
Avoid storing credentials in logs or generated documents.

Where project creation, email verification, browser consent or secret provisioning requires human approval, make that step explicit and minimize it. Do not bypass provider security prompts.

Completion gate: A fresh installation can create a customer, job, punch and invoice draft, export the data, restore it, and pass tenant and billing-lock tests.
2. MCP and agent integration
Goal: A contractor can run core business operations through an external agent without opening Pocket Secretary.
2.1 MCP endpoint
Build a TypeScript MCP server as a Supabase Edge Function.

Support authenticated remote MCP requests, OAuth discovery, authorization and standard MCP tool responses.

Use Supabase Auth OAuth 2.1 with dynamic client registration and authorization-code PKCE where applicable.

Test with at least ChatGPT and Claude, plus a heartbeat-capable agent.
2.2 Permission system
Implement three connection-specific permission levels:

Look only
- Read schedules, jobs, customers, punches, invoices and balances.
Do the paperwork
- Includes reads and authorized creation/editing of operational records and document drafts.
Run the money
- Includes controlled issuance, delivery handoff, payment recording, voiding and permitted deletion.
No level is preselected during connection.

Record grants and revocations in the database. Enforce authorization both in tool execution and database policies.

Restrict sensitive operations through explicit database functions where appropriate.
2.3 Initial MCP tool catalog
Group tools by business domain.

Scheduling: getAgenda, bookAppointment, appointment search and changes.

Customers and jobs: searchCustomers, searchJobs, create/update tools, addJobTask, work-mark tools.

Timekeeping: clockIn, clockOut, startBreak, endBreak, hours and segment queries.

Expenses: logExpense, receipt attachment and expense queries.

Billing: createInvoiceDraft, invoice preview, issue, void, payment recording and report operations.

Attention: getAttentionChanges, listAttentionItems, acknowledgeAttentionItem.

Use consistent response formats, descriptive errors, pagination and idempotency keys for writes.

Support controlled batch operations for importing hundreds of records.

Agent prompts must not be capable of granting their own permissions.
2.4 Proactive attention system
Create a durable server-side attention queue.

Every attention item has:
- Type and subject reference
- Priority
- Created time and optional due time
- Revision number
- Acknowledgment state
- Expiration or resolution state
Use a company change counter so repeated heartbeat checks do not fetch unchanged lists.

Initial high-priority events:
- New bookings
- Automatic clock-outs requiring confirmation
Add other event categories only after their delivery and acknowledgment rules are defined.
2.5 Phone notification safety net
Implement a minimal relay for content-free FCM notifications.

The relay holds device identifiers, tokens and delivery credentials but no customer or business content.

Provide:
- Device enrollment and revocation
- Rate limiting
- Authentication of ping requests
- Acknowledgment deadlines
- Retry and duplicate suppression
- Push delivery monitoring
The phone retrieves the actual event from its own Supabase server.

Document that background agent polling is optional, while urgent phone fallback must function independently.
2.6 Audit and undo
Log every agent mutation with the acting owner, connection identity, record reference and before/after change representation.

Support safe reversal of editable records and explicit compensating actions for financially significant operations.

Preserve historical audit records.

Completion gate: An external agent can authenticate, read the schedule, create a customer and job, record work, prepare an invoice and retrieve attention items. Unauthorized actions are rejected at the database boundary. Revoking a connection blocks subsequent access.
3. Android companion mode
Goal: Pocket Secretary becomes a passive capture device and optional hands-on interface for a user-owned server.
3.1 Server connection
Add a connection mode:

Connect to my own server

Use an owner-authorized, single-use pairing token, preferably conveyed by a QR code.

Validate server identity, token expiration and account ownership before pairing.

Keep the current Firebase mode operational.
3.2 Data access layer
Introduce a storage abstraction supporting the existing Firebase implementation and the new Supabase implementation.

Use the shared business-logic package in both paths after migration.

Avoid duplicating calculation rules.
3.3 Offline operation
Implement a persistent mobile operation queue with:
- Local UUIDs
- Idempotent replay
- Ordered dependent operations
- Retry/backoff
- Auth-expiration handling
- Conflict reporting
- Durable completion acknowledgments
Preserve offline punch and break behavior.

Use last-write-wins only for appropriate editable fields. Financial-document state transitions must use stricter conflict rules.

Never silently discard failed or prohibited writes.
3.4 Firebase-to-Supabase migration
Build an in-app migration wizard that:
1. Reads the full current user dataset.
2. Prepares and validates the export.
3. Transfers records and attachments.
4. Validates counts, relationships, totals and statuses.
5. Reports unresolved discrepancies.
6. Switches the app's active backend after successful verification.
Retain a recovery path before final cutover.

Prevent simultaneous conflicting writes during migration.

Use a privileged import path only for validated historical restoration, never ordinary agent actions.

Completion gate: A test account with historical invoices, receipts, closed and open punches, appointments and jobs migrates successfully. Offline clock-in/out works across connectivity loss and app restarts.
4. Web desk
Goal: Provide a full-size review and correction interface for evening administration.
4.1 Primary screens
Build responsive pages for:
- Dashboard and agenda
- Customers and jobs
- Time and expenses
- Invoices and reports
- Attention inbox
- Agent activity and undo
- Agent permissions
- Exports, imports and settings
Reuse shared domain calculations and the existing authorization model.
4.2 Review workflow
Prioritize:
1. Work completed today
2. Missing or questionable punches
3. Unbilled work
4. Pending invoice drafts
5. Unresolved attention items
6. Recent agent changes
Allow edits and corrections within the existing billing-lock rules.
4.3 Billing output
Generate stable printable invoice/report documents and downloadable PDFs.

The server creates the artifact. Delivery occurs through the user's authorized agent tools rather than a Pocket Secretary email service.

Represent preparation, issuance and external delivery as separate states.

Completion gate: A contractor can review an agent-created workday, correct records, inspect invoice drafts, issue an invoice and export their business data.
5. Security, release and documentation
Goal: Publish an independently installable, supportable first release.
5.1 Security validation
Test:
- Cross-company access
- Unauthenticated and expired tokens
- Revoked agent connections
- Permission downgrades
- Direct database attempts against billing locks
- Replayed and concurrent requests
- Import privilege escalation
- Pairing-token misuse
- Notification-relay abuse
5.2 Compatibility validation
Run the same contract tests against:
- Supabase Cloud
- Self-hosted Docker
Test OAuth connectivity with the target MCP clients and document any supported-client limitations.
5.3 Reliability validation
Exercise:
- Project restarts
- Connectivity loss
- Duplicate writes
- Partially completed imports
- Attachment failures
- Database migration upgrades
- Offline replay after long interruptions
- Project inactivity and paused-cloud recovery
5.4 Public release
Publish:
- Agent-first installation guide
- Configuration and deployment guide
- MCP tool reference
- Permission and privacy documentation
- Export/restore procedures
- Upgrade and rollback procedures
- Known limits and troubleshooting guide
Tag a versioned release only after a clean installation and restore test.

Release gate: A new user can authorize their agent to install the server, connect the agent and phone, run a representative business workflow, and export/restore their data without developer intervention.
Explicit exclusions from v1
- Built-in voice assistant
- Hosted subscription billing
- Competitor-specific importers
- Public customer booking page
- Multi-user crews (the foundation must still allow them: see "Room to grow" in the design doc)
- iOS application
- Forced migration of existing Firebase users
Implementation principles
- Test database restrictions before adding agent writes.
- Deliver a working thin vertical slice early.
- Treat migrations and external actions as reversible or recoverable, never casually destructive.
- Do not copy secrets or private Git history into the public repository.
- Keep self-hosted installations operational without dependence on Pocket Secretary commercial infrastructure, except the explicitly documented optional phone notification relay.
- Preserve one source of truth for all financial and time calculations.




Milestones and estimated effort
These are planning estimates, not commitments, assuming one experienced developer using AI coding assistance, with regular review and testing.
Milestone	Estimated effort	Dependency
Foundation	2–4 weeks	Existing app audit
MCP integration	2–3 weeks	Schema, RLS, auth
Android companion	3–5 weeks	Stable backend
Web desk	2–4 weeks	Shared APIs
Release hardening	1–2 weeks	All components

Total planning range: approximately 10–18 weeks for a complete first release. OAuth and Android offline/migration behavior are the largest sources of uncertainty.
Recommended first vertical slice
Rather than completing the entire schema before testing MCP, I'd make the first usable demonstration very small:
The first end-to-end workflow
Prototype

User speaks to ChatGPT or Claude

"Create a job for Henderson tomorrow at 9."

Authenticated MCP request

Connection authorization + booking tool

Supabase transaction

Create job + appointment + audit event

Agent confirms booking

Readback reflects the saved appointment



This validates the core product proposition early, without requiring the Android companion or full web desk.
Decisions to settle before implementation
The planning document already resolves the major product choices. I'd retain them and focus the remaining design work on these engineering decisions:
Agent permissions

Use database-stored connection grants with immediate revocation.

Recommended



Migration integrity

Staged import, verification and explicit cutover.

Recommended



Conflicting offline writes

Field-aware conflict handling and strict billing transitions.

Recommended



Self-hosted notification relay

Document whether a relay-independent fallback is necessary.

Needs design



Agent-only installation

Prototype real provider account setup and authorization first.

Needs proof
