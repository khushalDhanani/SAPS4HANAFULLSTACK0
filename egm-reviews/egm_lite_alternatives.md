# Open scan findings, 2026-12-25: alternatives

> **BLUF:** Treat an unexplained SAP server error on a create as "result open" instead of "refused". The user then has to check SAP before sending again, which is slower but cannot create a second document.

---

## Alternatives Considered

### 1. HTTP 500 from SAP after a create

Today [`transactionAttempt.js`](../srv/common/transactionAttempt.js) records it as REJECTED, so the same form may send again.

| Option | Result | Cost |
| --- | --- | --- |
| **A. Record it as open (recommended)** | No second document if SAP saved before it failed | A user who gets a real 500 with nothing saved must check SAP and open the form again |
| B. Leave it | The user can send again at once | A second document is possible; nobody has verified that SAP never does this |
| C. Look the document up in SAP after a 500 | Best answer for the user | A new search per document type, each one to be proven; much more code |

A applies only to errors that SAP itself answers with 500 and no business message. Known business errors are already mapped to 4xx in [`S4ErrorMapper.js`](../srv/integration/s4hana/S4ErrorMapper.js).

### 2. Forms with the old layout (U7)

| Option | Result | Cost |
| --- | --- | --- |
| A. Convert all 28 now | Matches the UI5 guideline | 21 files, each needs a visual check in three widths; no benefit for users was found |
| **B. Leave until a form is edited (recommended)** | No risk | The guideline stays unmet |

### 3. Buttons marked as the main action (U8)

| Option | Result | Cost |
| --- | --- | --- |
| A. One per page everywhere | Strict reading of the guideline | Removes the emphasis from buttons that never appear together, such as tabs |
| **B. Only where two are visible at the same time (recommended)** | Clear main action | Needs a look at each page |
