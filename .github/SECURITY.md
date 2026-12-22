# Security policy

## Report a vulnerability

**Do not open a public issue or pull request for a security problem.** This repository is public, so
everyone could read it before it is fixed.

**If you use this application at work,** tell your application administrator directly, even if you have a GitHub
account. Do not post it in a group chat. If you noticed the problem during normal work, stop and do not try it again.
Say which screen it was, when, and what you saw. You need no technical details and no local copy.

**Everyone else** reports it privately on GitHub:

1. Open [Report a vulnerability](https://github.com/khushalDhanani/SAPS4HANAFULLSTACK0/security/advisories/new).
   The same form is on the repository page under **Security** > **Report a vulnerability**. You need a GitHub account.
2. Fill in the form and submit it. Only you and the maintainers can see the report.

## What to include in a GitHub report

- What an attacker could do, and which sign-in or role they would need.
- The affected file, screen or API path, and the branch or commit you looked at.
- Steps to reproduce it, on a local copy with test data.
- A suggested fix, if you have one.

Never include real passwords, tokens, SAP user names, or customer, vendor or employee data. Mask them in logs and
screenshots.

If you find a password, token or key in this repository, report where it is. Do not copy its value into the report,
and do not try it. Report it even if it is only in an old commit or another branch.

## Supported versions

| Version | Security fixes |
| --- | --- |
| Latest commit on `main` | Yes |
| Any older commit, branch or copy | No, update to the latest `main` |

If you found the problem in another version, check whether the latest `main` has it too. If it does, or you cannot
tell, report it.

The SAP BTP setup (`mta.yaml`, `mta/`, `xs-security.json`, `app/router/`) is frozen and kept for reference only. You
can still report a problem in it.

## What to report here

Report problems in the code and configuration of this repository, for example:

- getting past the sign-in, or seeing or changing data outside your role or plant;
- injection, cross-site scripting or request forgery;
- passwords, tokens or business data that appear in logs, answers or files;
- a vulnerable package, when this application really uses the vulnerable part.

Report problems in SAP products to SAP, and problems in other packages to their maintainers.

## Rules for testing

- Test only on your own local copy, with test data.
- Do not test against a running installation of this application or any SAP system that is connected to it. A test
  there can post real business documents.
- Do not run tests that overload a service, and do not open or keep other people's data.

## What happens next

The maintainers answer in the private report. They confirm the problem and fix it, or explain why it is not one. If
you get no answer, add a comment to the report.

Please keep the details private until the fix is on `main`. The report can then be published as a GitHub security
advisory, with credit to you if you want it.
