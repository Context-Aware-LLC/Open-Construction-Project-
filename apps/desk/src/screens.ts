// The desk's screens, in menu order. Later tasks add their entries here.
import { createElement, type ReactNode } from 'react';
import type { Level } from '@open-construction/client';
import { ActivityPage } from './activity/ActivityPage.tsx';
import { AgentsPage } from './agents/AgentsPage.tsx';
import { CalendarPage } from './calendar/CalendarPage.tsx';
import { CustomerPage } from './customers/CustomerPage.tsx';
import { CustomersPage } from './customers/CustomersPage.tsx';
import { ExpensesPage } from './ledger/ExpensesPage.tsx';
import { TimePage } from './ledger/TimePage.tsx';
import { DocumentsPage } from './billing/DocumentsPage.tsx';
import { JobPage } from './jobs/JobPage.tsx';
import { JobsPage } from './jobs/JobsPage.tsx';
import { ReviewPage } from './review/ReviewPage.tsx';
import { SettingsPage } from './settings/SettingsPage.tsx';

export interface Screen {
  key: string;
  label: string;
  show?: Level; // the lowest level that sees this entry
  component: (p: { id?: string }) => ReactNode;
  also?: string[]; // other hash screens that highlight this entry
}

export const SCREENS: Screen[] = [
  { key: 'review', label: 'Review', component: () => createElement(ReviewPage) },
  { key: 'calendar', label: 'Calendar', component: () => createElement(CalendarPage) },
  { key: 'customers', label: 'Customers', also: ['customer'], component: ({ id }) => (id ? createElement(CustomerPage, { key: id, id }) : createElement(CustomersPage)) },
  { key: 'jobs', label: 'Jobs', also: ['job'], component: ({ id }) => (id ? createElement(JobPage, { key: id, id }) : createElement(JobsPage)) },
  { key: 'time', label: 'Time', component: () => createElement(TimePage) },
  { key: 'expenses', label: 'Expenses', component: () => createElement(ExpensesPage) },
  { key: 'documents', label: 'Invoices and reports', also: ['invoice', 'report'], component: () => createElement(DocumentsPage) },
  { key: 'activity', label: 'Activity', component: () => createElement(ActivityPage) },
  { key: 'agents', label: 'Agents', show: 'money', component: () => createElement(AgentsPage) },
  { key: 'settings', label: 'Settings', show: 'money', component: () => createElement(SettingsPage) },
];
