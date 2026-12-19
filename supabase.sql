-- Run in Supabase SQL Editor. This is a starter schema; restrict admin writes before public launch.
create table if not exists public.exams (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  title text not null,
  duration_minutes integer not null default 120,
  marks_per_question numeric not null default 1,
  negative_marks numeric not null default 0,
  access_code text not null,
  questions jsonb not null default '[]'::jsonb,
  is_published boolean not null default false,
  created_at timestamptz not null default now()
);

-- Candidate read access is limited to published exam data. For a real deployment,
-- move access-code verification and candidate submissions behind server-side functions
-- so the answer key is never sent to the candidate's browser.
alter table public.exams enable row level security;
create policy "published exams readable" on public.exams
  for select using (is_published = true);

-- IMPORTANT SECURITY NOTE:
-- Do not use this starter schema unchanged for a high-stakes or public exam.
-- The current demo sends answer fields to the candidate client for local scoring.
-- Production must separate public question data from private answer keys, add
-- server-side scoring/submission, authenticated admin-only uploads, rate limits,
-- and candidate/session records.
