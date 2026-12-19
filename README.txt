GPSTR post-submission review: incorrect + unanswered questions

This update displays only incorrect and unanswered questions after submission.
Each reviewed question shows all options, status, candidate response (or Not attempted),
and the correct option. Correctly answered questions are not shown.

INSTALL IN ORDER
1. Supabase SQL Editor: run the complete file
   supabase/004_review_incorrect_and_unanswered.sql
2. GitHub: replace src/main.jsx with this ZIP's src/main.jsx and commit to main.
3. Wait for Vercel deployment to finish.
4. Create a NEW exam attempt to test. Old submissions do not contain this review payload.

IMPORTANT
- This migration adds a new review_questions column and replaces submit_exam.
- Correct answers are returned only by submit_exam after the candidate submits.
- This package is prepared from the schema/function definitions shared in this conversation.
  It has not been run against your live database or tested in a live build.
- Test with a non-sensitive mock examination before real use.
