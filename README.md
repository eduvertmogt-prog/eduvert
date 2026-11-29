# EduVert

EduVert's applications, in one repository:

| Folder | What | Status |
|---|---|---|
| [`crm/`](crm) | Admissions CRM for the Digital Marketing and Study Abroad teams: enquiries from both websites, contacts and students, cases, team separation, follow-ups, pipeline stages | Foundation built; runs locally with fictional data |
| [`cms/`](cms) | Payload CMS for website content: courses, blog posts, Study Abroad home sections, drafts, preview | Proof of concept |

The two websites (Digital Marketing and Study Abroad) will join this repository later.

Each folder is its own app with its own dependencies; see its README to run it. Secrets never go in the repository: every
app reads them from a local `.env` / `.env.local` file that Git ignores.
