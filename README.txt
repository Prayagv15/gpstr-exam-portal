GPSTR Supabase integration patch

CONTENTS
- src/main.jsx: replacement application entry point.

ALREADY COMMITTED IN YOUR REPOSITORY
- src/supabase.js
- package.json with @supabase/supabase-js
- supabase/002_admin_results.sql

INSTALL
1. In GitHub, open src/main.jsx.
2. Choose Edit file.
3. Replace the entire file with the contents of src/main.jsx from this ZIP.
4. Commit to main. Vercel should start a deployment.

IMPORTANT LIMITATIONS / TESTING
- This is an integration draft based on the function definitions supplied in this conversation. It has not been built or tested against your live Supabase project.
- The PDF parser supports selectable text; scanned/image-only PDFs require OCR.
- Candidate answer selections are saved to Supabase, but a refreshed candidate session does not currently reload prior answers into the visual selection state.
- The SQL admin RPC file must be applied in Supabase SQL Editor if it has not already been applied. Do not rerun the older supabase.sql.
- Test with a small private mock exam before sharing broadly.
- Do not put a Supabase service_role key in Vercel VITE_ variables. Only the publishable/anon key belongs in the browser.
