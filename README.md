# GPSTR Exam Portal — importer update

This update adds selectable-text PDF extraction for question papers and answer keys, matches answers by printed question number, and reports structural issues (missing questions/options/answers, duplicate question numbers, and unmatched answer-key entries). It deliberately does not guess missing data.

## Important limitations
- Scanned/image-only PDFs need OCR; this build detects low/no text and stops with a clear message.
- Complex equations, columns, Kannada fonts, superscripts and multi-line options may need manual verification against the source PDF.
- This remains a browser-local demonstration: published links do not work across devices. Do not use for real exams. A production release needs authenticated admin access, private answer keys, server-side code verification/scoring, candidate persistence, and secure Supabase policies/Edge Functions.

## Deploy
Replace the repository files with these files, preserving `src/`, then commit. Vercel will rebuild from `main`.
