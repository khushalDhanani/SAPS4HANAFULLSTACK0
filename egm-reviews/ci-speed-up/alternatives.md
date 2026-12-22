# CI performance, second round: evidence and options

> **BLUF:** First measure the split that is already committed (`dd3029b4`); it has never run on GitHub. Then distribute
> the Jest files by their measured duration without a planning job (option B). A planning job costs about as much time
> as it saves.

---

Date: 2026-12-22. Status: closed. The owner chose option B; it was built and measured, brought no
gain in the median run, and was removed again by the owner's decision. Result: [egm_lite_checklist.md](egm_lite_checklist.md).

## Measured on GitHub

All runs use the old workflow with three Jest shards and one browser job.

| Run | Whole run | Machine time | Billed minutes |
| --- | --- | --- | --- |
| `50985397424` | 186 s | 683 s | 15 |
| `50985936309` | 198 s | 663 s | 15 |
| `50985943802` | 186 s | 736 s | 16 |

- A job waits 2 to 3 seconds for a machine. The queue is not a problem.
- The Jest work of one run is 669 to 844 seconds over 448 files. The longest file takes 22 to 27 seconds.
- Browser suites: the three role matrix suites take 66 to 94 seconds each, the other eight 7 to 70 seconds.

## Simulated from three real runs

Time of the slowest shard, tests only, four workers. "By duration" uses the timings of another run, as in real use.

| Shards | By file name hash (today's method) | By duration | Gain |
| --- | --- | --- | --- |
| 3 | 64 to 79 s | 56 to 71 s | 7 to 8 s |
| 5 | 48 to 60 s | 34 to 43 s | 14 to 17 s |
| 8 | 30 to 39 s | 22 to 28 s | 8 to 11 s |

## Installations (`npm ci`)

| Job | Root | UI5 | Finding |
| --- | --- | --- | --- |
| `jest-shard` | needed | needed | the label tests load `jspdf` from the UI5 app |
| `checks` | needed | needed | the server does not start without the UI5 packages; tested |
| `e2e-shard` | needed | needed | the same; tested |
| `ui5-and-mta` | needed | needed | `mbt build` installs and builds the UI5 app again by itself |
| `ci` (coverage merge) | only three small packages used | not installed | 10 to 15 s on the slowest path; the best candidate |
| `docker-image` | inside the image | inside the image | 43 to 46 s in total, not on the slowest path |

## Alternatives Considered

### A: planning job with a dynamic matrix of 3 to 8 shards, as requested

- The job reads the timing history, calculates the number of shards and the file lists, and the shards wait for it.
- Gain: 14 to 17 seconds with five shards (simulated).
- Cost: machine start, checkout, reading the history and passing the result delay every shard, by about 8 to 12 seconds
  (estimate, not measured). The net gain is then only a few seconds.
- The work changes little between runs, so the calculated number of shards would nearly always be the same.
- The history needs a shared cache. Branches do not see each other's caches, and all shards must get the same version.

### B: distribution by duration without a planning job (recommended)

- Jest calls a `shard()` function of its test sequencer. A small sequencer in `tools/ci/` reads a timing file from the
  repository and distributes the files, longest first. Every shard calculates the same result from the same commit.
- A file without a timing gets the median. Without a timing file, Jest's own method is used.
- The number of shards stays one value in `ci.yml`, tested with 3, 5 and 8. The coverage check reads the same value.
- Same gain as A without the delay. No cache, so parallel runs cannot disturb each other.
- Cost: someone refreshes the timing file from time to time with one command. Old timings make it slower, never wrong.
- It does not meet two points of the request: no planning job, and the number of shards does not change by itself.

### C: only measure, no further change

- Keep `dd3029b4`. Smallest change, but the Jest shards stay uneven.

## Same for A and B

- **Coverage job:** remove the full `npm ci`, only if a locked and tested way for the three packages is faster.
- **Browser suites:** no automatic balancing. Eleven suites are too few; the longest one sets the limit. Splitting the role
  matrix into four suites instead of three is decided after the first measurement.
- **UI5/MTA and Docker:** no change. Both end 70 seconds or more before the slowest job.
- **Report:** one local command, `tools/ci/`, reads run and job times from GitHub: duration, queue, installation, shards and
  billed minutes, compared with the runs above. GitHub already stores this history, so no new store, no extra machine and
  no wider token are needed.
- **Unchanged:** all tests, coverage limits, `fail-fast: false`, required check names, branch rules, production approval,
  `sapserver` machine, manual SAP and browser runs.

## Risks and open points

- The real time of `dd3029b4` is measured: median 138 s. The simulated gain by duration did not appear.
- The delay of a planning job was never measured. Option A was not chosen.
- Times differ by up to 25 percent between equal runs. A comparison needs at least three runs of each version.
