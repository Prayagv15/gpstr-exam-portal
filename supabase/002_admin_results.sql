-- GPSTR admin dashboard RPCs
create or replace function public.admin_list_exams()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.exam_admins
    where user_id = auth.uid()
  ) then
    raise exception 'Administrator access required';
  end if;

  select coalesce(
    jsonb_agg(jsonb_build_object(
      'id', e.id,
      'title', e.title,
      'published', e.published,
      'created_at', e.created_at,
      'attempts', (
        select count(*) from public.exam_attempts a
        where a.exam_id = e.id
      )
    ) order by e.created_at desc),
    '[]'::jsonb
  )
  into r
  from public.exams e
  where e.created_by = auth.uid();

  return r;
end;
$$;

create or replace function public.admin_exam_results(p_exam_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare r jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.exam_admins
    where user_id = auth.uid()
  ) then
    raise exception 'Administrator access required';
  end if;

  if not exists (
    select 1 from public.exams
    where id = p_exam_id
    and created_by = auth.uid()
  ) then
    raise exception 'Exam not found';
  end if;

  select coalesce(
    jsonb_agg(jsonb_build_object(
      'candidate_name', a.candidate_name,
      'started_at', a.started_at,
      'submitted_at', a.submitted_at,
      'correct', a.correct_count,
      'incorrect', a.incorrect_count,
      'unanswered', a.unanswered_count,
      'score', a.score,
      'time_taken_seconds', a.time_taken_seconds
    ) order by a.started_at desc),
    '[]'::jsonb
  )
  into r
  from public.exam_attempts a
  where a.exam_id = p_exam_id;

  return r;
end;
$$;

revoke all on function public.admin_list_exams() from public, anon;
revoke all on function public.admin_exam_results(uuid) from public, anon;

grant execute on function public.admin_list_exams() to authenticated;
grant execute on function public.admin_exam_results(uuid) to authenticated;
