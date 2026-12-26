export type DiffOpType = 'equal' | 'insert' | 'delete';

export interface DiffOp {
  type: DiffOpType;
  value: string;
}

export interface DiffChangeHunk {
  kind: 'added' | 'removed' | 'changed';
  before: string;
  after: string;
  contextBefore: string;
  contextAfter: string;
  isNumberChange: boolean;
}

export interface PageTextDiff {
  pageIndex: number;
  ops: DiffOp[];
  hunks: DiffChangeHunk[];
  addedCount: number;
  removedCount: number;
  changedCount: number;
  numberChangesCount: number;
  hasChanges: boolean;
}

const NUMBER_TOKEN_RE = /\d/;

/**
 * Split document text into word/number/punctuation tokens (ignoring redundant whitespace).
 * Keeps decimal numbers, currency values, and dates intact as single tokens (e.g. "125,500.00", "26.12.2026").
 */
export function tokenizeForDiff(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const matches = normalized.match(
    /[\p{L}\p{N}]+(?:[.,:/-][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu
  );
  return matches ?? [];
}

/**
 * Compute an exact LCS diff between two token sequences.
 * Uses prefix/suffix trimming and bounded DP (with chunked fallback on very large pages)
 * so diffing stays snappy even on dense legal contracts.
 */
export function computeTokenDiff(tokensA: string[], tokensB: string[]): DiffOp[] {
  let start = 0;
  let endA = tokensA.length;
  let endB = tokensB.length;

  while (start < endA && start < endB && tokensA[start] === tokensB[start]) {
    start++;
  }
  while (endA > start && endB > start && tokensA[endA - 1] === tokensB[endB - 1]) {
    endA--;
    endB--;
  }

  const prefix: DiffOp[] = tokensA
    .slice(0, start)
    .map((value) => ({ type: 'equal', value }));
  const suffix: DiffOp[] = tokensA
    .slice(endA)
    .map((value) => ({ type: 'equal', value }));

  const midA = tokensA.slice(start, endA);
  const midB = tokensB.slice(start, endB);

  let middle: DiffOp[];
  if (midA.length === 0) {
    middle = midB.map((value) => ({ type: 'insert', value }));
  } else if (midB.length === 0) {
    middle = midA.map((value) => ({ type: 'delete', value }));
  } else if (midA.length * midB.length <= 1_800_000) {
    middle = lcsDpDiff(midA, midB);
  } else {
    middle = chunkedLcsDiff(midA, midB, 400);
  }

  return [...prefix, ...middle, ...suffix];
}

function lcsDpDiff(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const stride = m + 1;
  const dp = new Uint32Array((n + 1) * stride);

  for (let i = n - 1; i >= 0; i--) {
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    const ai = a[i];
    for (let j = m - 1; j >= 0; j--) {
      if (ai === b[j]) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'equal', value: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      ops.push({ type: 'delete', value: a[i] });
      i++;
    } else {
      ops.push({ type: 'insert', value: b[j] });
      j++;
    }
  }
  while (i < n) {
    ops.push({ type: 'delete', value: a[i++] });
  }
  while (j < m) {
    ops.push({ type: 'insert', value: b[j++] });
  }
  return ops;
}

function chunkedLcsDiff(a: string[], b: string[], chunkSize: number): DiffOp[] {
  const ops: DiffOp[] = [];
  let ia = 0;
  let ib = 0;
  while (ia < a.length || ib < b.length) {
    const sliceA = a.slice(ia, ia + chunkSize);
    const sliceB = b.slice(ib, ib + chunkSize);
    ops.push(...lcsDpDiff(sliceA, sliceB));
    ia += chunkSize;
    ib += chunkSize;
  }
  return ops;
}

function joinTokens(tokens: string[]): string {
  return tokens.join(' ').replace(/\s+([.,;:!?%)])/g, '$1').replace(/([(])\s+/g, '$1');
}

/**
 * Group contiguous delete/insert runs into human-readable change hunks with surrounding context.
 */
export function buildChangeHunks(ops: DiffOp[], contextTokens = 4): DiffChangeHunk[] {
  const hunks: DiffChangeHunk[] = [];
  let i = 0;

  while (i < ops.length) {
    if (ops[i].type === 'equal') {
      i++;
      continue;
    }

    const startIdx = i;
    const deleted: string[] = [];
    const inserted: string[] = [];

    while (i < ops.length && ops[i].type !== 'equal') {
      if (ops[i].type === 'delete') deleted.push(ops[i].value);
      else if (ops[i].type === 'insert') inserted.push(ops[i].value);
      i++;
    }

    const ctxBeforeTokens: string[] = [];
    for (let k = startIdx - 1; k >= 0 && ctxBeforeTokens.length < contextTokens; k--) {
      if (ops[k].type === 'equal') ctxBeforeTokens.unshift(ops[k].value);
      else break;
    }

    const ctxAfterTokens: string[] = [];
    for (let k = i; k < ops.length && ctxAfterTokens.length < contextTokens; k++) {
      if (ops[k].type === 'equal') ctxAfterTokens.push(ops[k].value);
      else break;
    }

    const before = joinTokens(deleted);
    const after = joinTokens(inserted);
    const kind: DiffChangeHunk['kind'] =
      deleted.length > 0 && inserted.length > 0
        ? 'changed'
        : inserted.length > 0
          ? 'added'
          : 'removed';
    const isNumberChange = NUMBER_TOKEN_RE.test(before) || NUMBER_TOKEN_RE.test(after);

    hunks.push({
      kind,
      before,
      after,
      contextBefore: joinTokens(ctxBeforeTokens),
      contextAfter: joinTokens(ctxAfterTokens),
      isNumberChange,
    });
  }

  return hunks;
}

/**
 * Diff all aligned pages of document A and document B.
 */
export function diffPagesText(pagesA: string[], pagesB: string[]): PageTextDiff[] {
  const totalPages = Math.max(pagesA.length, pagesB.length);
  const results: PageTextDiff[] = [];

  for (let pageIndex = 0; pageIndex < totalPages; pageIndex++) {
    const tokensA = tokenizeForDiff(pagesA[pageIndex] ?? '');
    const tokensB = tokenizeForDiff(pagesB[pageIndex] ?? '');
    const ops = computeTokenDiff(tokensA, tokensB);
    const hunks = buildChangeHunks(ops);

    let addedCount = 0;
    let removedCount = 0;
    let changedCount = 0;
    let numberChangesCount = 0;

    for (const h of hunks) {
      if (h.kind === 'added') addedCount++;
      else if (h.kind === 'removed') removedCount++;
      else changedCount++;
      if (h.isNumberChange) numberChangesCount++;
    }

    results.push({
      pageIndex,
      ops,
      hunks,
      addedCount,
      removedCount,
      changedCount,
      numberChangesCount,
      hasChanges: hunks.length > 0,
    });
  }

  return results;
}
