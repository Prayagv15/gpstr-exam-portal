GPSTR incorrect-answer review update

WHAT THIS ADDS
- After the candidate submits, the result page displays only incorrectly answered questions.
- Each displayed question includes all options, the candidate's selected option, and the correct option.
- Correct and unanswered questions are not listed in the review.
- The server stores the review payload on the attempt and returns it only from submit_exam after the attempt is submitted.

FILES
- src/main.jsx: updated candidate result screen.
- supabase/003_incorrect_answer_review.sql: database migration.

INSTALL ORDER
1. In Supabase SQL Editor, run the complete contents of supabase/003_incorrect_answer_review.sql.
2. In GitHub, replace src/main.jsx with the included file and commit to main.
3. Wait for Vercel deployment to finish.
4. Create a NEW test exam and candidate attempt. Previously submitted attempts will have an empty incorrect_questions array because the review was not stored before this migration.

IMPORTANT
- This package is prepared from the function definition shared in this conversation; it has not been executed against your live database or tested in a live build.
- Run on a test exam first. Do not use for a high-stakes exam until tested.
