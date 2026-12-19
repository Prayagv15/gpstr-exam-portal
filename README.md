# GPSTR Exam Portal

A responsive React/Vite starter for a reusable exam portal. Includes an admin upload/configuration screen, candidate link flow, iPad-friendly timed exam UI, question palette, answer review, and scoring.

## Run locally

1. Install Node.js 20 or later.
2. In this folder run `npm install`.
3. Copy `.env.example` to `.env` and add your Supabase project URL and anon key.
4. Run the SQL in `supabase.sql` in the Supabase SQL Editor.
5. Run `npm run dev`.

Without Supabase configured, the app runs in local demo mode. Exams created in local demo mode are stored only in that browser and cannot be shared to another device.

## Deploy

Push this folder to a private GitHub repository, import it into Vercel, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as environment variables, then deploy. Use the deployed domain for candidate links.

## Important before real sharing

This is a functional starter/prototype, not yet production-secure. It currently stores the answer key in the exam question JSON and the candidate browser can inspect it. Before using it for an actual assessment, implement server-side access-code verification, separate private answer keys from public question data, authenticated admin-only publishing, candidate response persistence, and server-side scoring. Also verify every extracted question manually. Selectable-text PDFs can be extracted for review; scanned PDFs need OCR/manual transcription. Uploaded PDF source files are not yet persisted to Supabase Storage in this starter.
