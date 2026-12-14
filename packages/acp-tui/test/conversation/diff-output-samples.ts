// Real output of git 2.56 and GNU diff, captured from a scratch repository on 12 December 2026, for
// the unified diff recogniser (conversation/tool-text.ts). `GIT_DIFF_STAT` is a near miss.
export const GIT_DIFF = "diff --git i/app.py w/app.py\nindex 1a1e1e7..1d21d3d 100644\n--- i/app.py\n+++ w/app.py\n@@ -1,4 +1,7 @@\n import os\n \n def total(xs):\n-    return sum(xs)\n+    return sum(xs) + 0\n+\n+def mean(xs):\n+    return total(xs) / len(xs)\ndiff --git i/blob.bin w/blob.bin\nindex 88768ef..3e3315e 100644\nBinary files i/blob.bin and w/blob.bin differ\ndiff --git i/notes.txt w/notes.txt\nindex 814f4a4..54d55bf 100644\n--- i/notes.txt\n+++ w/notes.txt\n@@ -1,2 +1,3 @@\n one\n two\n+three\n\\ No newline at end of file\n";
export const GIT_DIFF_CACHED = "diff --git c/app.py i/app.py\nindex 1a1e1e7..1d21d3d 100644\n--- c/app.py\n+++ i/app.py\n@@ -1,4 +1,7 @@\n import os\n \n def total(xs):\n-    return sum(xs)\n+    return sum(xs) + 0\n+\n+def mean(xs):\n+    return total(xs) / len(xs)\ndiff --git c/old.txt i/new.txt\nsimilarity index 100%\nrename from old.txt\nrename to new.txt\n";
export const GIT_SHOW = "commit fa9e4462c7316cbf9610ba5d94628be853248639\nAuthor: A Developer <dev@example.com>\nDate:   Sat Dec 12 10:00:00 2026 +0000\n\n    Add mean and change notes\n\ndiff --git a/app.py b/app.py\nindex 1a1e1e7..1d21d3d 100644\n--- a/app.py\n+++ b/app.py\n@@ -1,4 +1,7 @@\n import os\n \n def total(xs):\n-    return sum(xs)\n+    return sum(xs) + 0\n+\n+def mean(xs):\n+    return total(xs) / len(xs)\ndiff --git a/blob.bin b/blob.bin\nindex 88768ef..3e3315e 100644\nBinary files a/blob.bin and b/blob.bin differ\ndiff --git a/old.txt b/new.txt\nsimilarity index 100%\nrename from old.txt\nrename to new.txt\ndiff --git a/notes.txt b/notes.txt\nindex 814f4a4..54d55bf 100644\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,3 @@\n one\n two\n+three\n\\ No newline at end of file\n";
export const GIT_LOG_P = "commit fa9e4462c7316cbf9610ba5d94628be853248639\nAuthor: A Developer <dev@example.com>\nDate:   Sat Dec 12 10:00:00 2026 +0000\n\n    Add mean and change notes\n\ndiff --git a/app.py b/app.py\nindex 1a1e1e7..1d21d3d 100644\n--- a/app.py\n+++ b/app.py\n@@ -1,4 +1,7 @@\n import os\n \n def total(xs):\n-    return sum(xs)\n+    return sum(xs) + 0\n+\n+def mean(xs):\n+    return total(xs) / len(xs)\ndiff --git a/blob.bin b/blob.bin\nindex 88768ef..3e3315e 100644\nBinary files a/blob.bin and b/blob.bin differ\ndiff --git a/old.txt b/new.txt\nsimilarity index 100%\nrename from old.txt\nrename to new.txt\ndiff --git a/notes.txt b/notes.txt\nindex 814f4a4..54d55bf 100644\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,3 @@\n one\n two\n+three\n\\ No newline at end of file\n\ncommit 751c0a9140f4cc382661160ade1dc8fc40d1b60c\nAuthor: A Developer <dev@example.com>\nDate:   Sat Dec 12 10:00:00 2026 +0000\n\n    First commit\n\ndiff --git a/app.py b/app.py\nnew file mode 100644\nindex 0000000..1a1e1e7\n--- /dev/null\n+++ b/app.py\n@@ -0,0 +1,4 @@\n+import os\n+\n+def total(xs):\n+    return sum(xs)\ndiff --git a/blob.bin b/blob.bin\nnew file mode 100644\nindex 0000000..88768ef\nBinary files /dev/null and b/blob.bin differ\ndiff --git a/notes.txt b/notes.txt\nnew file mode 100644\nindex 0000000..814f4a4\n--- /dev/null\n+++ b/notes.txt\n@@ -0,0 +1,2 @@\n+one\n+two\ndiff --git a/old.txt b/old.txt\nnew file mode 100644\nindex 0000000..0f41472\n--- /dev/null\n+++ b/old.txt\n@@ -0,0 +1 @@\n+old name\n";
export const DIFF_U = "--- a1\t2026-12-12 16:46:35.927534458 +0000\n+++ a2\t2026-12-12 16:46:35.927534458 +0000\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n";
export const GIT_DIFF_STAT = " app.py             |   5 ++++-\n blob.bin           | Bin 5 -> 5 bytes\n old.txt => new.txt |   0\n notes.txt          |   1 +\n 4 files changed, 5 insertions(+), 1 deletion(-)\n";

// Diffs inside larger outputs, in the shapes Claude Code's command results take (claude-agent-acp
// 0.94.0 `reporters/bash.js`: stdout and stderr joined, then its truncation note when the output
// was clipped), and the Paseo bridge's shell text around them.

/** `git status && git diff`: the status lines, then the diff. */
export const STATUS_THEN_DIFF = `On branch main\nChanges not staged for commit:\n  (use "git add <file>..." to update what will be committed)\n  (use "git restore <file>..." to discard changes in working directory)\n\tmodified:   app.py\n\nno changes added to commit (use "git add" and/or "git commit -a")\n${GIT_DIFF.replace(/\n$/, "")}`;

/** `git add . && git status --short && git diff --cached`. */
export const SHORT_STATUS_THEN_CACHED = ` M app.py\nR  old.txt -> new.txt\n${GIT_DIFF_CACHED.replace(/\n$/, "")}`;

/** A sandboxed shell's warnings before the diff. */
export const SANDBOX_THEN_DIFF = `/usr/bin/bash: /home/dev/.bashrc: Permission denied\n/usr/bin/bash: /home/dev/.bashrc: Permission denied\n${DIFF_U.replace(/\n$/, "")}`;

/** A large diff clipped by Claude Code: two complete hunks, a third cut short (its header counts
 *  six new lines, two are present, the last of them cut mid-line), then the note. */
export const CLIPPED_DIFF = [
  "diff --git a/src/totals.py b/src/totals.py",
  "index 3f2a1b0..9c8d7e6 100644",
  "--- a/src/totals.py",
  "+++ b/src/totals.py",
  "@@ -1,3 +1,3 @@",
  " import os",
  "-TAX = 0.2",
  "+TAX = 0.25",
  " ",
  "@@ -20,2 +20,3 @@ def total(xs):",
  "     return sum(xs)",
  "+",
  " # end",
  "diff --git a/src/report.py b/src/report.py",
  "index 1111111..2222222 100644",
  "--- a/src/report.py",
  "+++ b/src/report.py",
  "@@ -1,4 +1,6 @@",
  " def report(rows):",
  "+    for row in ro",
  "[Output truncated (48213 bytes total): full output saved to /home/dev/.claude/projects/-work-app/0f3e9a1c-5b2d-4e8f-9a7b-1c2d3e4f5a6b/tool-results/toolu_01AbCdEfGhIjKlMnOpQrStUv.txt]",
].join("\n");

/** The Paseo bridge's shell text of `git status && git diff`, clipped. */
export const BRIDGE_STATUS_CLIPPED = `$ git status && git diff\n${STATUS_THEN_DIFF.split("\n").slice(0, 7).join("\n")}\n${CLIPPED_DIFF}\nexit code 0`;
