# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

M365-PIM-Manager is a new project. The repository has only a README so far. Nobody has picked a language, framework, build tooling or architecture yet. Once the plan is agreed, add the build, lint and test commands (including how to run a single test) and a short architecture overview here.

## Working agreement

### Planning phase
- Ask every clarifying question at the start of the project, all at once, before any code is written.
- When given an idea: read the relevant documentation (for example Microsoft Learn for Entra ID PIM and Microsoft Graph), look into optimizations, and pick the best language and stack for the job.
- Then send the user a summary of what will be built and in which language, and wait for their approval.

### Build phase
- Once the plan is approved, build it without asking for further consent or advice.
- Exception: if you disagree with a recommendation or feedback the user gives, raise it with them before implementing it.

### Git
- Commit and push to `main` after every code change.
- Commit messages are a single clear, concise subject line. No body or description.
- Never add Claude as a contributor or co-author (no `Co-Authored-By` trailers or similar attribution).

### Writing style
- Never use em-dashes or other telltale signs of AI-generated text, anywhere: docs, code, comments, commit messages.
