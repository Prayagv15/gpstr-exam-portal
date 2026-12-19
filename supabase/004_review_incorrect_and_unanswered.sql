-- Reveal correct answers only after submission, for incorrect AND unanswered items.
-- Apply this migration in Supabase SQL Editor after the core exam schema.
alter table public.exam_attempts
  add column if not exists review_questions jsonb not null default '[]'::jsonb;

create or replace function public.submit_exam(
  p_attempt_id uuid,
  p_candidate_token text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  a public.exam_attempts%rowtype;
  e public.exams%rowtype;
  v_correct integer := 0;
  v_incorrect integer := 0;
  v_unanswered integer := 0;
  v_attempted integer := 0;
  v_score numeric(10,2);
  v_time integer;
  item record;
  v_selected integer;
  v_right integer;
  v_question jsonb;
  v_review_questions jsonb := '[]'::jsonb;
begin
  select * into a
  from public.exam_attempts
  where id = p_attempt_id
    and token_hash = encode(extensions.digest(p_candidate_token, 'sha256'), 'hex')
  for update;

  if not found then
    raise exception 'Invalid exam attempt';
  end if;

  select * into e from public.exams where id = a.exam_id;

  -- Idempotent response: return saved review only after the attempt is submitted.
  if a.submitted_at is not null then
    return jsonb_build_object(
      'submitted', true,
      'attempted', a.correct_count + a.incorrect_count,
      'correct', a.correct_count,
      'incorrect', a.incorrect_count,
      'unanswered', a.unanswered_count,
      'score', a.score,
      'time_taken_seconds', a.time_taken_seconds,
      'review_questions', a.review_questions
    );
  end if;

  for item in
    select value->>'number' as question_number
    from jsonb_array_elements(e.questions)
  loop
    select value into v_question
    from jsonb_array_elements(e.questions)
    where value->>'number' = item.question_number;

    v_right := (e.answer_key->>item.question_number)::integer;

    if a.answers ? item.question_number then
      v_attempted := v_attempted + 1;
      v_selected := (a.answers->>item.question_number)::integer;

      if v_selected = v_right then
        v_correct := v_correct + 1;
      else
        v_incorrect := v_incorrect + 1;
        v_review_questions := v_review_questions || jsonb_build_array(
          jsonb_build_object(
            'number', item.question_number,
            'text', v_question->>'text',
            'options', v_question->'options',
            'status', 'incorrect',
            'selected_option', v_selected,
            'correct_option', v_right
          )
        );
      end if;
    else
      v_unanswered := v_unanswered + 1;
      v_review_questions := v_review_questions || jsonb_build_array(
        jsonb_build_object(
          'number', item.question_number,
          'text', v_question->>'text',
          'options', v_question->'options',
          'status', 'unanswered',
          'selected_option', null,
          'correct_option', v_right
        )
      );
    end if;
  end loop;

  v_score := (v_correct * e.marks_per_question)
             - (v_incorrect * e.negative_marks);

  v_time := greatest(
    0,
    extract(epoch from (least(now(), a.expires_at) - a.started_at))::integer
  );

  update public.exam_attempts
  set submitted_at = now(),
      correct_count = v_correct,
      incorrect_count = v_incorrect,
      unanswered_count = v_unanswered,
      score = v_score,
      time_taken_seconds = v_time,
      review_questions = v_review_questions
  where id = p_attempt_id;

  return jsonb_build_object(
    'submitted', true,
    'attempted', v_attempted,
    'correct', v_correct,
    'incorrect', v_incorrect,
    'unanswered', v_unanswered,
    'score', v_score,
    'time_taken_seconds', v_time,
    'review_questions', v_review_questions
  );
end;
$function$;

revoke all on function public.submit_exam(uuid, text) from public, anon;
grant execute on function public.submit_exam(uuid, text) to anon, authenticated;
